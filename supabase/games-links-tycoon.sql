-- Add community link sharing and expand Tycoon to 40 boss tiers.
-- Existing accounts and Tycoon progress are preserved. Safe to run again.

begin;

alter table public.tycoon_states
  add column if not exists luck_level integer not null default 0
    check (luck_level between 0 and 20);
alter table public.tycoon_states
  add column if not exists reward_level integer not null default 0
    check (reward_level between 0 and 20);

create table if not exists public.community_links (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id) on delete cascade,
  title text not null check (char_length(title) between 3 and 60),
  url text not null check (char_length(url) between 12 and 500 and url ~* '^https://[^[:space:]]+$'),
  description text not null check (char_length(description) between 10 and 300),
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Declined')),
  created_at timestamptz not null default now(),
  reviewed_by uuid references public.profiles(id),
  reviewed_at timestamptz
);
create index if not exists community_links_status_created_idx
  on public.community_links (status, created_at desc);
alter table public.community_links enable row level security;
revoke all on public.community_links from anon, authenticated;
grant select on public.community_links to authenticated;

drop policy if exists "Members read reviewed community links" on public.community_links;
create policy "Members read reviewed community links" on public.community_links
  for select to authenticated
  using (
    public.is_current_user_active()
    and (status = 'Approved' or author_id = (select auth.uid()) or public.can_review_applications())
  );

create or replace function public.submit_community_link(link_title text, link_url text, link_description text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_id uuid;
  clean_title text := btrim(link_title);
  clean_url text := btrim(link_url);
  clean_description text := btrim(link_description);
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  if char_length(clean_title) not between 3 and 60
    or char_length(clean_description) not between 10 and 300 then
    raise exception 'Use a 3-60 character name and 10-300 character description.';
  end if;
  if char_length(clean_url) not between 12 and 500
    or clean_url !~* '^https://[^[:space:]]+$'
    or clean_url ~* '^https://[^/]*@' then
    raise exception 'Enter a public HTTPS website link.';
  end if;
  if exists (
    select 1 from public.community_links
    where author_id = (select auth.uid()) and created_at > now() - interval '5 minutes'
  ) then
    raise exception 'Please wait 5 minutes between link submissions.';
  end if;
  insert into public.community_links (author_id, title, url, description)
    values ((select auth.uid()), clean_title, clean_url, clean_description)
    returning id into created_id;
  return created_id;
end
$$;

create or replace function public.review_community_link(link_id uuid, decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  link_record public.community_links%rowtype;
begin
  if not public.can_review_applications() then
    raise exception 'Only Managers and above can review community links.' using errcode = '42501';
  end if;
  if decision not in ('Approved', 'Declined') then
    raise exception 'Choose Approved or Declined.';
  end if;
  select * into link_record from public.community_links
    where id = link_id and status = 'Pending' for update;
  if not found then raise exception 'This link is no longer pending.'; end if;
  if link_record.author_id = (select auth.uid()) then
    raise exception 'You cannot review your own link.' using errcode = '42501';
  end if;
  update public.community_links
    set status = decision, reviewed_by = (select auth.uid()), reviewed_at = now()
    where id = link_record.id;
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
  boss_names text[] := array[
    'Slime King', 'Clockwork Ogre', 'Tax Dragon', 'Void Titan', 'Crystal Hydra',
    'Cinder Golem', 'Frost Wyrm', 'Storm Colossus', 'Iron Monarch', 'Dread Kraken',
    'Ember Phoenix', 'Bone Emperor', 'Sand Devourer', 'Thorn Behemoth', 'Thunder Roc',
    'Plague Alchemist', 'Shadow Stag', 'Magma Tyrant', 'Abyss Watcher', 'Rune Devourer',
    'Star Eater', 'Glacier Queen', 'Rift Stalker', 'Ancient Machine', 'Blood Moon Beast',
    'Tempest Sovereign', 'Hollow King', 'Infernal Judge', 'World Serpent', 'Astral Devourer',
    'Chrono Warden', 'Nightmare Architect', 'Celestial Dragon', 'Dusk Leviathan', 'Titan of Ruin',
    'Eternal Phoenix', 'Crownless God', 'The Last Colossus', 'Worldbreaker', 'The Final Boss'
  ];
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id)
    values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = (select auth.uid());
  elapsed_seconds := least(18000, greatest(0, floor(extract(epoch from (now() - state.last_claim_at)))::integer));
  boss_level := least(40, state.boss_wins / 3 + 1);
  boss_title := boss_names[boss_level];
  title_text := case
    when state.level >= 50 then 'Coin Legend'
    when state.level >= 25 then 'Boss Breaker'
    when state.level >= 10 then 'Tycoon'
    when state.level >= 5 then 'Shop Owner'
    else 'Shop Rookie'
  end;
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 150 + boss_level * 75;
  return jsonb_build_object(
    'upgrade_level', state.upgrade_level,
    'damage_level', state.damage_level,
    'luck_level', state.luck_level,
    'reward_level', state.reward_level,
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
    'luck_upgrade_cost', 100 * (state.luck_level + 1) * (state.luck_level + 1),
    'reward_upgrade_cost', 120 * (state.reward_level + 1) * (state.reward_level + 1),
    'luck_bonus', round(state.luck_level * 1.5, 1),
    'reward_bonus', state.reward_level * 10,
    'damage', damage,
    'boss_level', boss_level,
    'boss_name', boss_title,
    'boss_health', boss_health,
    'boss_reward', round(least(10000, 100 + boss_level * 85) * (1 + state.reward_level * 0.1)),
    'boss_ready_at', state.last_boss_at + interval '30 minutes'
  );
end
$$;

create or replace function public.buy_tycoon_luck_upgrade()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  price integer;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values ((select auth.uid())) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income((select auth.uid()));
  select * into state from public.tycoon_states where user_id = (select auth.uid()) for update;
  if state.luck_level >= 20 then raise exception 'Luck is fully upgraded.'; end if;
  price := 100 * (state.luck_level + 1) * (state.luck_level + 1);
  update public.profiles set coins = coins - price
    where id = (select auth.uid()) and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  update public.tycoon_states set luck_level = luck_level + 1 where user_id = (select auth.uid());
  perform public.add_tycoon_experience((select auth.uid()), 30);
  return state.luck_level + 1;
end
$$;

create or replace function public.buy_tycoon_reward_upgrade()
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  state public.tycoon_states%rowtype;
  price integer;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values ((select auth.uid())) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income((select auth.uid()));
  select * into state from public.tycoon_states where user_id = (select auth.uid()) for update;
  if state.reward_level >= 20 then raise exception 'Bounty rewards are fully upgraded.'; end if;
  price := 120 * (state.reward_level + 1) * (state.reward_level + 1);
  update public.profiles set coins = coins - price
    where id = (select auth.uid()) and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  update public.tycoon_states set reward_level = reward_level + 1 where user_id = (select auth.uid());
  perform public.add_tycoon_experience((select auth.uid()), 30);
  return state.reward_level + 1;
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
  boss_names text[] := array[
    'Slime King', 'Clockwork Ogre', 'Tax Dragon', 'Void Titan', 'Crystal Hydra',
    'Cinder Golem', 'Frost Wyrm', 'Storm Colossus', 'Iron Monarch', 'Dread Kraken',
    'Ember Phoenix', 'Bone Emperor', 'Sand Devourer', 'Thorn Behemoth', 'Thunder Roc',
    'Plague Alchemist', 'Shadow Stag', 'Magma Tyrant', 'Abyss Watcher', 'Rune Devourer',
    'Star Eater', 'Glacier Queen', 'Rift Stalker', 'Ancient Machine', 'Blood Moon Beast',
    'Tempest Sovereign', 'Hollow King', 'Infernal Judge', 'World Serpent', 'Astral Devourer',
    'Chrono Warden', 'Nightmare Architect', 'Celestial Dragon', 'Dusk Leviathan', 'Titan of Ruin',
    'Eternal Phoenix', 'Crownless God', 'The Last Colossus', 'Worldbreaker', 'The Final Boss'
  ];
  damage integer;
  boss_health integer;
  win_chance numeric;
  reward integer;
  defeated boolean;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values ((select auth.uid())) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = (select auth.uid()) for update;
  if state.last_boss_at is not null and state.last_boss_at > now() - interval '30 minutes' then
    raise exception 'Your next boss fight is not ready yet.';
  end if;
  boss_level := least(40, state.boss_wins / 3 + 1);
  boss_title := boss_names[boss_level];
  damage := 50 + state.damage_level * 25 + (state.level - 1) * 5;
  boss_health := 150 + boss_level * 75;
  win_chance := greatest(0.1, least(0.9, damage::numeric / boss_health + state.luck_level * 0.015));
  reward := round(least(10000, 100 + boss_level * 85) * (1 + state.reward_level * 0.1));
  defeated := random() < win_chance;
  update public.tycoon_states set
    boss_wins = boss_wins + case when defeated then 1 else 0 end,
    last_boss_at = now()
    where user_id = (select auth.uid());
  if defeated then
    update public.profiles set coins = coins + reward where id = (select auth.uid()) and status = 'active';
    if not found then raise exception 'An active account is required.' using errcode = '42501'; end if;
  end if;
  perform public.add_tycoon_experience((select auth.uid()), case when defeated then 40 + boss_level * 25 else 8 + boss_level * 3 end);
  return jsonb_build_object(
    'won', defeated, 'reward', case when defeated then reward else 0 end,
    'damage', damage, 'boss_health', boss_health, 'boss_name', boss_title,
    'boss_level', boss_level, 'next_boss_at', now() + interval '30 minutes'
  );
end
$$;

revoke all on function public.submit_community_link(text, text, text) from public, anon;
revoke all on function public.review_community_link(uuid, text) from public, anon;
revoke all on function public.buy_tycoon_luck_upgrade() from public, anon;
revoke all on function public.buy_tycoon_reward_upgrade() from public, anon;
grant execute on function public.submit_community_link(text, text, text) to authenticated;
grant execute on function public.review_community_link(uuid, text) to authenticated;
grant execute on function public.buy_tycoon_luck_upgrade() to authenticated;
grant execute on function public.buy_tycoon_reward_upgrade() to authenticated;

commit;
