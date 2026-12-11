-- Additive expansion for existing ChatPlace projects.
-- Safe to run more than once; this migration preserves existing account data.

begin;

alter table public.profiles
  drop constraint if exists profiles_rank_check;
alter table public.profiles
  add constraint profiles_rank_check
  check (rank in ('Member', 'Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Manager', 'Co-Founder', 'Founder'));

alter table public.rank_applications
  drop constraint if exists rank_applications_desired_rank_check;
alter table public.rank_applications
  add constraint rank_applications_desired_rank_check
  check (desired_rank in ('Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Manager', 'Co-Founder'));

create table if not exists public.tycoon_states (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  upgrade_level integer not null default 0 check (upgrade_level between 0 and 20),
  boss_wins integer not null default 0 check (boss_wins >= 0),
  last_claim_at timestamptz not null default now(),
  last_boss_at timestamptz
);
alter table public.tycoon_states enable row level security;
revoke all on public.tycoon_states from public, anon, authenticated;

create or replace function public.rank_level(value text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case value
    when 'Member' then 1 when 'Homie' then 2 when 'Right Hand Man' then 3
    when 'GF' then 4 when 'VIP' then 5 when 'Moderator' then 6
    when 'Manager' then 7 when 'Co-Founder' then 8 when 'Founder' then 9
    else 0
  end
$$;

create or replace function public.can_review_applications()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_current_user_active() and public.current_rank_level() >= 7
$$;

create or replace function public.change_username(new_username text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  normalized_username text := btrim(new_username);
  expected_login text;
  current_login text;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  if char_length(normalized_username) not between 3 and 24
    or normalized_username !~ '^[A-Za-z0-9_ ]+$'
    or normalized_username ~ '  +' then
    raise exception 'Use 3-24 letters, numbers, spaces, or underscores.';
  end if;
  expected_login := 'user-' ||
    rtrim(translate(encode(convert_to(lower(normalized_username), 'UTF8'), 'base64'), '+/', '-_'), '=') ||
    '@users.chatplace.invalid';
  select u.email into current_login from auth.users u where u.id = (select auth.uid());
  if lower(current_login) is distinct from lower(expected_login) then
    raise exception 'The sign-in username change was not completed.';
  end if;
  update public.profiles set username = normalized_username
    where id = (select auth.uid()) and status = 'active';
  if not found then raise exception 'Could not update the profile username.'; end if;
end
$$;

create or replace function public.enforce_message_rate_limit()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform pg_advisory_xact_lock(hashtext(new.author_id::text));
  if left(new.content, char_length('📣 Announcement — ')) = '📣 Announcement — '
    and public.current_rank_level() < 7 then
    raise exception 'Only Managers and above can post announcements.' using errcode = '42501';
  end if;
  if left(new.content, char_length('🛡 Staff notice — ')) = '🛡 Staff notice — '
    and public.current_rank_level() < 6 then
    raise exception 'Only Moderators and above can post staff notices.' using errcode = '42501';
  end if;
  if exists (
    select 1 from public.messages
    where author_id = new.author_id and created_at > now() - interval '1 second'
  ) then
    raise exception 'Please wait a moment before sending another message.' using errcode = 'P0001';
  end if;
  return new;
end
$$;

create or replace function public.moderate_member(target_user_id uuid, action_name text, action_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  target public.profiles%rowtype;
begin
  select * into actor from public.profiles where id = (select auth.uid());
  if not found or actor.status <> 'active' or public.rank_level(actor.rank) < 6 then
    raise exception 'Only active staff can use moderation tools.' using errcode = '42501';
  end if;
  if action_name not in ('warn', 'mute', 'ban', 'terminate') then
    raise exception 'Invalid moderation action.';
  end if;
  if char_length(trim(action_reason)) not between 1 and 300 then
    raise exception 'A reason between 1 and 300 characters is required.';
  end if;
  select * into target from public.profiles where id = target_user_id for update;
  if not found or target.status <> 'active' then raise exception 'This member is not active.'; end if;
  if target.id = actor.id or public.rank_level(actor.rank) <= public.rank_level(target.rank) then
    raise exception 'Staff can only moderate members below their own rank.' using errcode = '42501';
  end if;
  insert into public.moderation_actions (actor_id, target_id, action, reason, expires_at)
  values (
    actor.id, target.id, action_name, trim(action_reason),
    case when action_name = 'mute' then now() + interval '24 hours' else null end
  );
  if action_name = 'ban' then
    update public.profiles set status = 'banned' where id = target.id;
  elsif action_name = 'terminate' then
    update public.profiles set status = 'terminated' where id = target.id;
  end if;
end
$$;

create or replace function public.create_channel(channel_slug text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() or public.current_rank_level() < 6 then
    raise exception 'Only active staff can create channels.' using errcode = '42501';
  end if;
  if channel_slug !~ '^[a-z0-9][a-z0-9-]{0,23}$' then
    raise exception 'Use 1-24 lowercase letters, numbers, or hyphens.';
  end if;
  insert into public.channels (slug, created_by) values (channel_slug, (select auth.uid()));
end
$$;

drop policy if exists "Profiles visible to community" on public.profiles;
create policy "Profiles visible to community" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or status = 'active' or public.current_rank_level() >= 6);

drop policy if exists "Staff read moderation records" on public.moderation_actions;
create policy "Staff read moderation records" on public.moderation_actions
  for select to authenticated using (public.is_current_user_active() and public.current_rank_level() >= 6);

create or replace function public.get_tycoon_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  tick_count integer;
  boss_level integer;
  boss_title text;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = (select auth.uid());
  tick_count := least(60, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)) / 300)::integer));
  boss_level := least(25, state.boss_wins / 3 + 1);
  boss_title := case boss_level
    when 1 then 'Slime King' when 2 then 'Clockwork Ogre' when 3 then 'Tax Dragon'
    when 4 then 'Void Titan' when 5 then 'Crystal Hydra' else 'Boss ' || boss_level::text
  end;
  return jsonb_build_object(
    'upgrade_level', state.upgrade_level,
    'boss_wins', state.boss_wins,
    'last_claim_at', state.last_claim_at,
    'claim_amount', tick_count * (2 + state.upgrade_level * 2),
    'income_per_tick', 2 + state.upgrade_level * 2,
    'upgrade_cost', 50 * (state.upgrade_level + 1) * (state.upgrade_level + 1),
    'boss_level', boss_level,
    'boss_name', boss_title,
    'boss_reward', least(500, 40 + boss_level * 20),
    'boss_ready_at', state.last_boss_at + interval '30 minutes'
  );
end
$$;

create or replace function public.collect_tycoon_income()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  tick_count integer;
  reward integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  tick_count := least(60, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)) / 300)::integer));
  if tick_count < 1 then raise exception 'No income is ready to collect yet.'; end if;
  reward := tick_count * (2 + state.upgrade_level * 2);
  update public.tycoon_states set last_claim_at = now() where user_id = (select auth.uid());
  update public.profiles set coins = coins + reward
    where id = (select auth.uid()) and status = 'active';
  if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  return reward;
end
$$;

create or replace function public.buy_tycoon_upgrade()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  player public.profiles%rowtype;
  price integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  if state.upgrade_level >= 20 then raise exception 'Your shop is fully upgraded.'; end if;
  price := 50 * (state.upgrade_level + 1) * (state.upgrade_level + 1);
  select * into player from public.profiles
    where id = (select auth.uid()) and status = 'active' for update;
  if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  if player.coins < price then raise exception 'You do not have enough coins.'; end if;
  update public.profiles set coins = coins - price where id = player.id;
  update public.tycoon_states set upgrade_level = upgrade_level + 1 where user_id = player.id;
  return state.upgrade_level + 1;
end
$$;

create or replace function public.fight_tycoon_boss()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  boss_level integer;
  boss_title text;
  win_chance numeric;
  reward integer;
  defeated boolean;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  if state.last_boss_at is not null and state.last_boss_at > now() - interval '30 minutes' then
    raise exception 'Your next boss fight is not ready yet.';
  end if;
  boss_level := least(25, state.boss_wins / 3 + 1);
  boss_title := case boss_level
    when 1 then 'Slime King' when 2 then 'Clockwork Ogre' when 3 then 'Tax Dragon'
    when 4 then 'Void Titan' when 5 then 'Crystal Hydra' else 'Boss ' || boss_level::text
  end;
  win_chance := greatest(0.20, least(0.85, 0.65 + state.upgrade_level * 0.02 - (boss_level - 1) * 0.03));
  reward := least(500, 40 + boss_level * 20);
  defeated := random() < win_chance;
  update public.tycoon_states set
    boss_wins = boss_wins + case when defeated then 1 else 0 end,
    last_boss_at = now()
    where user_id = (select auth.uid());
  if defeated then
    update public.profiles set coins = coins + reward
      where id = (select auth.uid()) and status = 'active';
    if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  end if;
  return jsonb_build_object(
    'won', defeated,
    'reward', case when defeated then reward else 0 end,
    'boss_name', boss_title,
    'boss_level', boss_level,
    'next_boss_at', now() + interval '30 minutes'
  );
end
$$;

revoke all on function public.change_username(text) from public, anon;
revoke all on function public.get_tycoon_status() from public, anon;
revoke all on function public.collect_tycoon_income() from public, anon;
revoke all on function public.buy_tycoon_upgrade() from public, anon;
revoke all on function public.fight_tycoon_boss() from public, anon;
grant execute on function public.change_username(text) to authenticated;
grant execute on function public.get_tycoon_status() to authenticated;
grant execute on function public.collect_tycoon_income() to authenticated;
grant execute on function public.buy_tycoon_upgrade() to authenticated;
grant execute on function public.fight_tycoon_boss() to authenticated;

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('tycoon-tag', 'Tycoon', 'A badge for your growing ChatPlace business.', 'Tags', 180, 'coins', '🏪', 'tag', 'Tycoon'),
  ('boss-slayer-tag', 'Boss Slayer', 'Show off your victories in the Tycoon boss fights.', 'Tags', 250, 'coins', '🐉', 'tag', 'Boss Slayer'),
  ('upgrade-pro-tag', 'Upgrade Pro', 'For members who keep investing in their shop.', 'Tags', 160, 'chatpoints', '⚙', 'tag', 'Upgrade Pro'),
  ('coin-collector-tag', 'Coin Collector', 'A little shine for your hard-earned coins.', 'Tags', 140, 'coins', '●', 'tag', 'Coin Collector'),
  ('mini-mogul-tag', 'Mini Mogul', 'Small business, big plans.', 'Tags', 300, 'coins', '✦', 'tag', 'Mini Mogul'),
  ('boss-hunter-tag', 'Boss Hunter', 'A fearless challenger of the Tycoon bosses.', 'Tags', 200, 'chatpoints', '⚔', 'tag', 'Boss Hunter')
on conflict (id) do nothing;

commit;
