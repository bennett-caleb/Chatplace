-- Add Tycoon progression and timed staff commands without deleting existing data.
-- Safe to run more than once.

begin;

alter table public.tycoon_states
  add column if not exists damage_level integer not null default 0
    check (damage_level between 0 and 20);
alter table public.tycoon_states
  add column if not exists level integer not null default 1
    check (level between 1 and 100);
alter table public.tycoon_states
  add column if not exists experience integer not null default 0
    check (experience >= 0);

alter table public.moderation_actions
  drop constraint if exists moderation_actions_action_check;
alter table public.moderation_actions
  add constraint moderation_actions_action_check
  check (action in ('warn', 'mute', 'ban', 'terminate', 'unmute', 'unban'));

create or replace function public.is_current_user_active()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.profiles p
    where p.id = (select auth.uid()) and p.status = 'active'
  ) and not exists (
    select 1 from public.moderation_actions m
    where m.target_id = (select auth.uid())
      and m.action = 'ban'
      and (m.expires_at is null or m.expires_at > now())
  )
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
  if not found or not public.is_current_user_active() or public.rank_level(actor.rank) < 6 then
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

create or replace function public.add_tycoon_experience(player_id uuid, xp_amount integer)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  remaining_xp integer := greatest(xp_amount, 0);
  xp_needed integer;
begin
  select * into state from public.tycoon_states where user_id = player_id for update;
  if not found then raise exception 'Tycoon account not found.'; end if;
  while remaining_xp > 0 and state.level < 100 loop
    xp_needed := state.level * 100 - state.experience;
    if remaining_xp >= xp_needed then
      remaining_xp := remaining_xp - xp_needed;
      state.level := state.level + 1;
      state.experience := 0;
    else
      state.experience := state.experience + remaining_xp;
      remaining_xp := 0;
    end if;
  end loop;
  if state.level >= 100 then state.experience := 0; end if;
  update public.tycoon_states
    set level = state.level, experience = state.experience
    where user_id = player_id;
end
$$;

create or replace function public.settle_tycoon_income(player_id uuid)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  elapsed_seconds integer;
  reward integer;
begin
  select * into state from public.tycoon_states where user_id = player_id for update;
  if not found then raise exception 'Tycoon account not found.'; end if;
  elapsed_seconds := least(18000, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)))::integer));
  if elapsed_seconds < 1 then return 0; end if;
  reward := elapsed_seconds * (1 + state.upgrade_level);
  update public.tycoon_states set last_claim_at = now() where user_id = player_id;
  update public.profiles set coins = coins + reward
    where id = player_id and status = 'active';
  if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  perform public.add_tycoon_experience(player_id, greatest(1, reward / 10));
  return reward;
end
$$;

create or replace function public.get_tycoon_status()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  elapsed_seconds integer;
  boss_level integer;
  boss_title text;
  title_text text;
  damage integer;
  boss_health integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states
    where user_id = (select auth.uid());
  elapsed_seconds := least(18000, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)))::integer));
  boss_level := least(25, state.boss_wins / 3 + 1);
  boss_title := case boss_level
    when 1 then 'Slime King' when 2 then 'Clockwork Ogre' when 3 then 'Tax Dragon'
    when 4 then 'Void Titan' when 5 then 'Crystal Hydra'
    else 'Boss ' || boss_level::text
  end;
  title_text := case
    when state.level >= 50 then 'Coin Legend'
    when state.level >= 25 then 'Boss Breaker'
    when state.level >= 10 then 'Tycoon'
    when state.level >= 5 then 'Shop Owner'
    else 'Shop Rookie'
  end;
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 100 + boss_level * 30;
  return jsonb_build_object(
    'upgrade_level', state.upgrade_level,
    'damage_level', state.damage_level,
    'level', state.level,
    'experience', state.experience,
    'xp_to_next_level', case when state.level >= 100 then 0 else state.level * 100 end,
    'title', title_text,
    'boss_wins', state.boss_wins,
    'last_claim_at', state.last_claim_at,
    'claim_amount', elapsed_seconds * (1 + state.upgrade_level),
    'income_per_second', 1 + state.upgrade_level,
    'upgrade_cost', 50 * (state.upgrade_level + 1) * (state.upgrade_level + 1),
    'damage_upgrade_cost', 80 * (state.damage_level + 1) * (state.damage_level + 1),
    'damage', damage,
    'boss_level', boss_level,
    'boss_name', boss_title,
    'boss_health', boss_health,
    'boss_reward', least(2000, 60 + boss_level * 35),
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
  reward integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  reward := public.settle_tycoon_income((select auth.uid()));
  if reward < 10 then raise exception 'Wait until at least 10 coins are ready to collect.'; end if;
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
  price integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income((select auth.uid()));
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  if state.upgrade_level >= 20 then raise exception 'Income is fully upgraded.'; end if;
  price := 50 * (state.upgrade_level + 1) * (state.upgrade_level + 1);
  update public.profiles set coins = coins - price
    where id = (select auth.uid()) and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  update public.tycoon_states set upgrade_level = upgrade_level + 1
    where user_id = (select auth.uid());
  perform public.add_tycoon_experience((select auth.uid()), 20);
  return state.upgrade_level + 1;
end
$$;

create or replace function public.buy_tycoon_damage_upgrade()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  price integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income((select auth.uid()));
  select * into state from public.tycoon_states
    where user_id = (select auth.uid()) for update;
  if state.damage_level >= 20 then raise exception 'Damage is fully upgraded.'; end if;
  price := 80 * (state.damage_level + 1) * (state.damage_level + 1);
  update public.profiles set coins = coins - price
    where id = (select auth.uid()) and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  update public.tycoon_states set damage_level = damage_level + 1
    where user_id = (select auth.uid());
  perform public.add_tycoon_experience((select auth.uid()), 25);
  return state.damage_level + 1;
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
  damage integer;
  boss_health integer;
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
    when 4 then 'Void Titan' when 5 then 'Crystal Hydra'
    else 'Boss ' || boss_level::text
  end;
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 100 + boss_level * 30;
  win_chance := greatest(0.15, least(0.9, damage::numeric / boss_health));
  reward := least(2000, 60 + boss_level * 35);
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
  perform public.add_tycoon_experience((select auth.uid()), case when defeated then 30 + boss_level * 20 else 5 + boss_level * 2 end);
  return jsonb_build_object(
    'won', defeated,
    'reward', case when defeated then reward else 0 end,
    'damage', damage,
    'boss_health', boss_health,
    'boss_name', boss_title,
    'boss_level', boss_level,
    'next_boss_at', now() + interval '30 minutes'
  );
end
$$;

create or replace function public.moderate_member_for_duration(
  target_user_id uuid,
  action_name text,
  action_reason text,
  duration_minutes integer
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  target public.profiles%rowtype;
  maximum_minutes integer;
begin
  select * into actor from public.profiles where id = (select auth.uid());
  if not found or not public.is_current_user_active() or public.rank_level(actor.rank) < 6 then
    raise exception 'Only active staff can use moderation tools.' using errcode = '42501';
  end if;
  if action_name not in ('mute', 'ban') then raise exception 'Choose mute or ban.'; end if;
  maximum_minutes := case when action_name = 'mute' then 10080 else 43200 end;
  if duration_minutes is null or duration_minutes not between 1 and maximum_minutes then
    raise exception 'Mute duration must be 1 minute to 7 days; ban duration must be 1 minute to 30 days.';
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
  values (actor.id, target.id, action_name, trim(action_reason), now() + make_interval(mins => duration_minutes));
end
$$;

create or replace function public.lift_moderation(target_user_id uuid, action_name text, action_reason text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  target public.profiles%rowtype;
  affected integer;
begin
  select * into actor from public.profiles where id = (select auth.uid());
  if not found or not public.is_current_user_active() or public.rank_level(actor.rank) < 6 then
    raise exception 'Only active staff can use moderation tools.' using errcode = '42501';
  end if;
  if action_name not in ('mute', 'ban') then raise exception 'Choose mute or ban.'; end if;
  if char_length(trim(action_reason)) not between 1 and 300 then
    raise exception 'A reason between 1 and 300 characters is required.';
  end if;
  select * into target from public.profiles where id = target_user_id for update;
  if not found or target.status = 'terminated' then raise exception 'This member cannot be unblocked.'; end if;
  if target.id = actor.id or public.rank_level(actor.rank) <= public.rank_level(target.rank) then
    raise exception 'Staff can only moderate members below their own rank.' using errcode = '42501';
  end if;
  update public.moderation_actions set expires_at = now()
    where target_id = target.id and action = action_name
      and (expires_at is null or expires_at > now());
  get diagnostics affected = row_count;
  if affected = 0 then raise exception 'There is no active % to remove.', action_name; end if;
  if action_name = 'ban' and target.status = 'banned' then
    update public.profiles set status = 'active' where id = target.id;
  end if;
  insert into public.moderation_actions (actor_id, target_id, action, reason)
    values (actor.id, target.id, case when action_name = 'mute' then 'unmute' else 'unban' end, trim(action_reason));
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
  if not found or not public.is_current_user_active() or public.rank_level(actor.rank) < 6 then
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

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('damage-dealer-title', 'Damage Dealer', 'A title for Tycoons who know how to hit back.', 'Titles', 220, 'coins', '⚔', 'tag', 'Damage Dealer'),
  ('cash-captain-title', 'Cash Captain', 'A sharp title for your growing fortune.', 'Titles', 300, 'coins', '●', 'tag', 'Cash Captain'),
  ('boss-breaker-title', 'Boss Breaker', 'Show everyone you take on the toughest bosses.', 'Titles', 350, 'chatpoints', '🐉', 'tag', 'Boss Breaker'),
  ('level-legend-title', 'Level Legend', 'A title for dedicated Tycoon players.', 'Titles', 15, 'gems', '✦', 'tag', 'Level Legend')
on conflict (id) do nothing;

revoke all on function public.add_tycoon_experience(uuid, integer) from public, anon, authenticated;
revoke all on function public.settle_tycoon_income(uuid) from public, anon, authenticated;
revoke all on function public.get_tycoon_status() from public, anon;
revoke all on function public.collect_tycoon_income() from public, anon;
revoke all on function public.buy_tycoon_upgrade() from public, anon;
revoke all on function public.buy_tycoon_damage_upgrade() from public, anon;
revoke all on function public.fight_tycoon_boss() from public, anon;
revoke all on function public.moderate_member_for_duration(uuid, text, text, integer) from public, anon;
revoke all on function public.lift_moderation(uuid, text, text) from public, anon;
revoke all on function public.moderate_member(uuid, text, text) from public, anon;
grant execute on function public.get_tycoon_status() to authenticated;
grant execute on function public.collect_tycoon_income() to authenticated;
grant execute on function public.buy_tycoon_upgrade() to authenticated;
grant execute on function public.buy_tycoon_damage_upgrade() to authenticated;
grant execute on function public.fight_tycoon_boss() to authenticated;
grant execute on function public.moderate_member_for_duration(uuid, text, text, integer) to authenticated;
grant execute on function public.lift_moderation(uuid, text, text) to authenticated;
grant execute on function public.moderate_member(uuid, text, text) to authenticated;

commit;
