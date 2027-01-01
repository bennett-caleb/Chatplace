-- Add prestige, pets, VIP daily rewards, 24-hour offline income, and more upgrades.
-- Run after community-update.sql and community-interactions.sql.

begin;

create table if not exists public.tycoon_pet_catalog (
  id text primary key,
  name text not null,
  description text not null,
  price integer not null check (price > 0),
  income_multiplier numeric(5, 2) not null check (income_multiplier > 1)
);

insert into public.tycoon_pet_catalog (id, name, description, price, income_multiplier)
values
  ('lucky-fox', 'Lucky Fox', 'A clever companion that boosts Tycoon income by 10%.', 10000, 1.10),
  ('coin-dragon', 'Coin Dragon', 'A tiny dragon that boosts Tycoon income by 25%.', 75000, 1.25),
  ('star-griffin', 'Star Griffin', 'A rare companion that boosts Tycoon income by 50%.', 350000, 1.50)
on conflict (id) do update set
  name = excluded.name, description = excluded.description,
  price = excluded.price, income_multiplier = excluded.income_multiplier;

create table if not exists public.tycoon_pet_inventory (
  user_id uuid not null references public.profiles(id) on delete cascade,
  pet_id text not null references public.tycoon_pet_catalog(id),
  purchased_at timestamptz not null default now(),
  primary key (user_id, pet_id)
);

alter table public.tycoon_pet_catalog enable row level security;
alter table public.tycoon_pet_inventory enable row level security;
revoke all on public.tycoon_pet_catalog, public.tycoon_pet_inventory from public, anon, authenticated;

alter table public.tycoon_states
  add column if not exists prestige_level integer not null default 0,
  add column if not exists equipped_pet_id text,
  add column if not exists last_vip_daily_at timestamptz;
alter table public.tycoon_states
  drop constraint if exists tycoon_states_prestige_level_check,
  add constraint tycoon_states_prestige_level_check check (prestige_level between 0 and 1000);

create or replace function public.tycoon_income_multiplier(player_id uuid)
returns numeric
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce((
    select (1 + state.prestige_level * 0.25) * coalesce(pet.income_multiplier, 1.0)
    from public.tycoon_states state
    left join public.tycoon_pet_catalog pet on pet.id = state.equipped_pet_id
    where state.user_id = player_id
  ), 1.0)
$$;

create or replace function public.buy_tycoon_pet(pet_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  pet public.tycoon_pet_catalog%rowtype;
  current_coins integer;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income(member_id);
  select * into pet from public.tycoon_pet_catalog where id = pet_key;
  if not found then raise exception 'This pet is unavailable.'; end if;
  if exists (select 1 from public.tycoon_pet_inventory where user_id = member_id and pet_id = pet.id) then
    raise exception 'You already own this pet.';
  end if;
  select coins into current_coins from public.profiles
    where id = member_id and status = 'active' for update;
  if not found or current_coins < pet.price then raise exception 'You do not have enough coins for this pet.'; end if;
  update public.profiles set coins = coins - pet.price where id = member_id;
  insert into public.tycoon_pet_inventory (user_id, pet_id) values (member_id, pet.id);
  update public.tycoon_states set equipped_pet_id = pet.id where user_id = member_id;
end
$$;

create or replace function public.equip_tycoon_pet(pet_key text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income(member_id);
  if pet_key is null then
    update public.tycoon_states set equipped_pet_id = null where user_id = member_id;
    if not found then raise exception 'Tycoon account not found.'; end if;
    return;
  end if;
  if not exists (select 1 from public.tycoon_pet_inventory where user_id = member_id and pet_id = pet_key) then
    raise exception 'You do not own this pet.';
  end if;
  update public.tycoon_states set equipped_pet_id = pet_key where user_id = member_id;
  if not found then raise exception 'Tycoon account not found.'; end if;
end
$$;

create or replace function public.get_tycoon_extras()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  state public.tycoon_states%rowtype;
  current_rank text;
  pet_list jsonb;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = member_id;
  select rank into current_rank from public.profiles where id = member_id;
  select coalesce(jsonb_agg(jsonb_build_object(
    'id', pet.id, 'name', pet.name, 'description', pet.description,
    'price', pet.price, 'income_multiplier', pet.income_multiplier,
    'owned', inventory.pet_id is not null,
    'equipped', coalesce(state.equipped_pet_id = pet.id, false)
  ) order by pet.price), '[]'::jsonb)
  into pet_list from public.tycoon_pet_catalog pet
  left join public.tycoon_pet_inventory inventory
    on inventory.user_id = member_id and inventory.pet_id = pet.id;
  return jsonb_build_object(
    'prestige_level', state.prestige_level,
    'income_multiplier', public.tycoon_income_multiplier(member_id),
    'upgrade_cap', 170,
    'pets', pet_list,
    'vip_daily_eligible', public.rank_level(current_rank) >= public.rank_level('VIP'),
    'vip_daily_available', public.rank_level(current_rank) >= public.rank_level('VIP')
      and (state.last_vip_daily_at is null or state.last_vip_daily_at <= now() - interval '24 hours'),
    'vip_daily_ready_at', case when state.last_vip_daily_at is null then null
      else state.last_vip_daily_at + interval '24 hours' end
  );
end
$$;

create or replace function public.claim_vip_daily_reward()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  state public.tycoon_states%rowtype;
  member_profile public.profiles%rowtype;
  coins_awarded integer;
  gems_awarded integer;
begin
  if not public.is_current_user_active() or public.current_rank_level() < public.rank_level('VIP') then
    raise exception 'VIP rank or higher is required for the daily reward.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  select * into state from public.tycoon_states where user_id = member_id for update;
  if state.last_vip_daily_at is not null and state.last_vip_daily_at > now() - interval '24 hours' then
    raise exception 'Your next VIP reward is not ready yet.';
  end if;
  select * into member_profile from public.profiles where id = member_id for update;
  coins_awarded := least(1000, 2147483647 - member_profile.coins);
  gems_awarded := least(25, 2147483647 - member_profile.gems);
  if coins_awarded = 0 and gems_awarded = 0 then raise exception 'Both currency balances are at their current limits.'; end if;
  update public.profiles set coins = coins + coins_awarded, gems = gems + gems_awarded where id = member_id;
  update public.tycoon_states set last_vip_daily_at = now() where user_id = member_id;
  return jsonb_build_object('coins', coins_awarded, 'gems', gems_awarded);
end
$$;

create or replace function public.prestige_tycoon()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  state public.tycoon_states%rowtype;
begin
  if not public.is_current_user_active() then raise exception 'An active account is required.' using errcode = '42501'; end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income(member_id);
  select * into state from public.tycoon_states where user_id = member_id for update;
  if state.level < 100 then raise exception 'Reach level 100 before prestiging.'; end if;
  if state.prestige_level >= 1000 then raise exception 'Prestige is fully upgraded.'; end if;
  update public.tycoon_states
    set prestige_level = prestige_level + 1, level = 1, experience = 0,
        upgrade_level = 0, damage_level = 0, luck_level = 0, reward_level = 0
    where user_id = member_id;
  return jsonb_build_object(
    'prestige_level', state.prestige_level + 1,
    'income_multiplier', (1 + (state.prestige_level + 1) * 0.25)
      * coalesce((select income_multiplier from public.tycoon_pet_catalog where id = state.equipped_pet_id), 1.0)
  );
end
$$;

create or replace function public.buy_tycoon_business(business_key text)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  business public.tycoon_businesses%rowtype;
  owned_quantity integer;
  price bigint;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.tycoon_states (user_id) values (member_id) on conflict (user_id) do nothing;
  perform public.settle_tycoon_income(member_id);
  select * into business from public.tycoon_businesses
    where id = business_key and active;
  if not found then raise exception 'This business is not available.'; end if;

  insert into public.tycoon_businesses_owned (user_id, business_id, quantity)
    values (member_id, business.id, 0)
    on conflict (user_id, business_id) do nothing;
  select quantity into owned_quantity from public.tycoon_businesses_owned
    where user_id = member_id and business_id = business.id for update;
  if owned_quantity >= 100 then raise exception 'You already own the maximum number of this business.'; end if;
  price := business.base_cost::bigint * (owned_quantity + 1) * (owned_quantity + 1);
  update public.profiles set coins = coins - price
    where id = member_id and status = 'active' and coins >= price;
  if not found then raise exception 'You do not have enough coins.'; end if;
  update public.tycoon_businesses_owned
    set quantity = owned_quantity + 1
    where user_id = member_id and business_id = business.id;
  perform public.add_tycoon_experience(member_id, greatest(1, (price / 100)::integer));
  return owned_quantity + 1;
end
$$;

-- These current procedures are stable in the ChatPlace migration chain; fail atomically if expected SQL changes.
do $$
declare
  target record;
  definition text;
  settle_base_expr text := '1 + state.upgrade_level * 100 + coalesce(sum(b.income_per_second::bigint * o.quantity), 0)';
  status_base_expr text := '1 + state.upgrade_level * 100 + business_income';
  settle_scaled_expr text := 'floor((' || settle_base_expr || ') * public.tycoon_income_multiplier(player_id))::bigint';
  status_scaled_expr text := 'floor((' || status_base_expr || ') * public.tycoon_income_multiplier((select auth.uid())))::bigint';
  updated_count integer := 0;
begin
  for target in
    select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('settle_tycoon_income', 'get_tycoon_status')
  loop
    definition := pg_get_functiondef(target.oid);
    if position('18000' in definition) > 0 then
      definition := replace(definition, '18000', '86400');
    elsif position('86400' in definition) = 0 then
      raise exception 'Could not set the Tycoon offline cap to 24 hours.';
    end if;
    if position('100000::bigint' in definition) > 0 then
      definition := replace(definition, '100000::bigint', '1000000::bigint');
    elsif position('1000000::bigint' in definition) = 0 then
      raise exception 'Could not raise the Tycoon income rate cap.';
    end if;
    if target.proname = 'settle_tycoon_income' then
      if position('state.upgrade_level * 100' in definition) = 0 then
        definition := replace(definition,
          'state.upgrade_level + coalesce(sum(b.income_per_second::bigint * o.quantity), 0)',
          'state.upgrade_level * 100 + coalesce(sum(b.income_per_second::bigint * o.quantity), 0)');
      end if;
      if position('public.tycoon_income_multiplier(player_id)' in definition) = 0 then
        definition := replace(definition, settle_base_expr, settle_scaled_expr);
      end if;
    else
      if position('state.upgrade_level * 100' in definition) = 0 then
        definition := replace(definition, 'state.upgrade_level + business_income',
          'state.upgrade_level * 100 + business_income');
      end if;
      if position('public.tycoon_income_multiplier((select auth.uid()))' in definition) = 0 then
        definition := replace(definition, status_base_expr, status_scaled_expr);
      end if;
    end if;
    if (target.proname = 'settle_tycoon_income'
        and (position('state.upgrade_level * 100' in definition) = 0
          or position('public.tycoon_income_multiplier(player_id)' in definition) = 0))
      or (target.proname = 'get_tycoon_status'
        and (position('state.upgrade_level * 100' in definition) = 0
          or position('public.tycoon_income_multiplier((select auth.uid()))' in definition) = 0)) then
      raise exception 'Could not apply the Tycoon income upgrade and multipliers.';
    end if;
    execute definition;
    updated_count := updated_count + 1;
  end loop;
  if updated_count <> 2 then raise exception 'Expected the server-managed Tycoon income functions.'; end if;
end
$$;

alter table public.tycoon_states
  drop constraint if exists tycoon_states_upgrade_level_check,
  drop constraint if exists tycoon_states_damage_level_check,
  drop constraint if exists tycoon_states_luck_level_check,
  drop constraint if exists tycoon_states_reward_level_check;
alter table public.tycoon_states
  add constraint tycoon_states_upgrade_level_check check (upgrade_level between 0 and 170),
  add constraint tycoon_states_damage_level_check check (damage_level between 0 and 170),
  add constraint tycoon_states_luck_level_check check (luck_level between 0 and 170),
  add constraint tycoon_states_reward_level_check check (reward_level between 0 and 170);

do $$
declare
  target record;
  definition text;
  updated_count integer := 0;
begin
  for target in
    select p.oid from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('buy_tycoon_upgrade', 'buy_tycoon_damage_upgrade', 'buy_tycoon_luck_upgrade', 'buy_tycoon_reward_upgrade')
  loop
    definition := pg_get_functiondef(target.oid);
    if position('>= 70' in definition) > 0 then
      definition := replace(definition, '>= 70', '>= 170');
      execute definition;
    elsif position('>= 170' in definition) = 0 then
      raise exception 'Could not extend all Tycoon upgrades to 170 levels.';
    end if;
    updated_count := updated_count + 1;
  end loop;
  if updated_count <> 4 then raise exception 'Expected all four Tycoon upgrade functions.'; end if;
end
$$;

do $$
declare
  target record;
  definition text;
  updated_count integer := 0;
begin
  for target in
    select p.oid, p.proname from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and p.proname in ('get_tycoon_status', 'fight_tycoon_boss')
  loop
    definition := pg_get_functiondef(target.oid);
    if position('''30 minutes''' in definition) > 0 then
      definition := replace(definition, '''30 minutes''', '''5 minutes''');
      execute definition;
    elsif position('''5 minutes''' in definition) = 0 then
      raise exception 'Could not shorten the Tycoon boss cooldown.';
    end if;
    updated_count := updated_count + 1;
  end loop;
  if updated_count <> 2 then raise exception 'Expected the server-managed boss cooldown functions.'; end if;
end
$$;

revoke all on function public.tycoon_income_multiplier(uuid) from public, anon, authenticated;
revoke all on function public.buy_tycoon_pet(text) from public, anon;
revoke all on function public.equip_tycoon_pet(text) from public, anon;
revoke all on function public.get_tycoon_extras() from public, anon;
revoke all on function public.claim_vip_daily_reward() from public, anon;
revoke all on function public.prestige_tycoon() from public, anon;
grant execute on function public.buy_tycoon_pet(text) to authenticated;
grant execute on function public.equip_tycoon_pet(text) to authenticated;
grant execute on function public.get_tycoon_extras() to authenticated;
grant execute on function public.claim_vip_daily_reward() to authenticated;
grant execute on function public.prestige_tycoon() to authenticated;

commit;
