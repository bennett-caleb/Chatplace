-- Add Advisor+ exclusive presets and secure custom title/effect settings.
-- Run after community-update.sql and equip-shop-items.sql.

begin;

alter table public.shop_items
  add column if not exists required_rank text;
alter table public.shop_items
  drop constraint if exists shop_items_required_rank_check,
  add constraint shop_items_required_rank_check
    check (required_rank is null or required_rank in ('Advisor', 'Co-Founder', 'Founder'));

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value, required_rank)
values
  ('advisor-ember-title', 'Ember Council', 'An exclusive title for the Advisors guiding ChatPlace.', 'Titles', 400, 'gems', '🔥', 'title', 'Ember Council', 'Advisor'),
  ('advisor-void-title', 'Void Regent', 'A rare title reserved for Advisor rank and higher.', 'Titles', 650, 'gems', '🌌', 'title', 'Void Regent', 'Advisor'),
  ('advisor-aura', 'Advisor Aura', 'A luminous violet effect reserved for Advisor rank and higher.', 'Name effects', 500, 'gems', '✨', 'effect', 'advisor-aura', 'Advisor'),
  ('void-flare', 'Void Flare', 'A deep-space glow reserved for Advisor rank and higher.', 'Name effects', 800, 'gems', '🕳️', 'effect', 'void-flare', 'Advisor')
on conflict (id) do update set
  name = excluded.name,
  description = excluded.description,
  category = excluded.category,
  price = excluded.price,
  currency = excluded.currency,
  icon = excluded.icon,
  effect_type = excluded.effect_type,
  effect_value = excluded.effect_value,
  required_rank = excluded.required_rank,
  active = true;

drop policy if exists "Members read shop catalog" on public.shop_items;
create policy "Members read shop catalog" on public.shop_items
  for select to authenticated
  using (
    active
    and public.is_current_user_active()
    and (required_rank is null or public.current_rank_level() >= public.rank_level(required_rank))
  );

create table if not exists public.advisor_custom_cosmetics (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  custom_title text check (
    custom_title is null
    or (char_length(btrim(custom_title)) between 1 and 32 and custom_title !~ '[[:cntrl:]]')
  ),
  title_color text check (title_color is null or title_color ~ '^#[0-9A-Fa-f]{6}$'),
  effect_id text not null default 'none'
    check (effect_id in ('none', 'stardust', 'golden-hour', 'fire', 'glitch', 'neon-pulse', 'ice', 'toxic', 'electric', 'shadow', 'rainbow', 'advisor-aura', 'void-flare')),
  effect_color text not null default '#cdbbff'
    check (effect_color ~ '^#[0-9A-Fa-f]{6}$'),
  updated_at timestamptz not null default now()
);

alter table public.advisor_custom_cosmetics enable row level security;
revoke all on public.advisor_custom_cosmetics from public, anon, authenticated;
grant select on public.advisor_custom_cosmetics to authenticated;
drop policy if exists "Members read active Advisor cosmetics" on public.advisor_custom_cosmetics;
create policy "Members read active Advisor cosmetics" on public.advisor_custom_cosmetics
  for select to authenticated
  using (
    public.is_current_user_active()
    and exists (
      select 1 from public.profiles owner_profile
      where owner_profile.id = user_id
        and owner_profile.status = 'active'
        and public.rank_level(owner_profile.rank) >= public.rank_level('Advisor')
    )
  );

create or replace function public.equip_shop_item(item_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  buyer_id uuid := (select auth.uid());
  item public.shop_items%rowtype;
  equipped_tag_count integer;
  oldest_tag_id text;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  perform 1 from public.profiles where id = buyer_id for update;
  select shop_item.* into item
  from public.inventory owned
  join public.shop_items shop_item on shop_item.id = owned.item_id
  where owned.user_id = buyer_id and owned.item_id = $1;
  if not found then raise exception 'You do not own this item.'; end if;
  if item.required_rank is not null
    and public.current_rank_level() < public.rank_level(item.required_rank) then
    raise exception 'This cosmetic requires Advisor rank or higher.' using errcode = '42501';
  end if;
  if item.category not in ('Tags', 'Titles', 'Name colors', 'Name effects') then
    raise exception 'This item cannot be equipped.';
  end if;
  if item.category = 'Tags' then
    select count(*) into equipped_tag_count
    from public.inventory owned
    join public.shop_items shop_item on shop_item.id = owned.item_id
    where owned.user_id = buyer_id and owned.equipped and shop_item.category = 'Tags';
    if equipped_tag_count >= 3 and not exists (
      select 1 from public.inventory owned
      where owned.user_id = buyer_id and owned.item_id = item.id and owned.equipped
    ) then
      select owned.item_id into oldest_tag_id
      from public.inventory owned
      join public.shop_items shop_item on shop_item.id = owned.item_id
      where owned.user_id = buyer_id and owned.equipped and shop_item.category = 'Tags'
      order by owned.purchased_at, owned.item_id
      limit 1;
      update public.inventory owned set equipped = false
      where owned.user_id = buyer_id and owned.item_id = oldest_tag_id;
    end if;
  else
    update public.inventory owned set equipped = false
    where owned.user_id = buyer_id and owned.equipped
      and owned.item_id in (
        select shop_item.id from public.shop_items shop_item
        where shop_item.category = item.category
      );
  end if;
  update public.inventory owned set equipped = true
  where owned.user_id = buyer_id and owned.item_id = item.id;
end
$$;

create or replace function public.purchase_shop_item(item_id text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  item public.shop_items%rowtype;
  buyer public.profiles%rowtype;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  select * into buyer from public.profiles where id = (select auth.uid()) for update;
  if not found or buyer.status <> 'active' then
    raise exception 'An active account is required.';
  end if;
  select * into item from public.shop_items where id = $1 and active;
  if not found then raise exception 'This shop item is unavailable.'; end if;
  if item.required_rank is not null
    and public.rank_level(buyer.rank) < public.rank_level(item.required_rank) then
    raise exception 'This cosmetic requires Advisor rank or higher.' using errcode = '42501';
  end if;
  if exists (select 1 from public.inventory where user_id = buyer.id and inventory.item_id = item.id) then
    raise exception 'You already own this item.';
  end if;
  if (item.currency = 'coins' and buyer.coins < item.price)
    or (item.currency = 'gems' and buyer.gems < item.price) then
    raise exception 'You do not have enough currency.';
  end if;
  update public.profiles set
    coins = coins - case when item.currency = 'coins' then item.price else 0 end,
    gems = gems - case when item.currency = 'gems' then item.price else 0 end
      + case when item.effect_type = 'gems' then coalesce(item.effect_value::integer, 0) else 0 end
    where id = buyer.id;
  insert into public.inventory (user_id, item_id) values (buyer.id, item.id);
  perform public.equip_shop_item(item.id);
end
$$;

create or replace function public.save_advisor_cosmetics(
  title_text text,
  title_hex text,
  effect_name text,
  effect_hex text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  clean_title text := nullif(btrim(title_text), '');
  clean_effect text := coalesce(effect_name, 'none');
  clean_title_color text := nullif(btrim(title_hex), '');
  clean_effect_color text := nullif(btrim(effect_hex), '');
begin
  select * into actor from public.profiles where id = (select auth.uid()) for update;
  if not found or actor.status <> 'active' or not public.is_current_user_active()
    or public.rank_level(actor.rank) < public.rank_level('Advisor') then
    raise exception 'Only active Advisors and higher can save custom cosmetics.' using errcode = '42501';
  end if;
  if clean_title is not null
    and (char_length(clean_title) > 32 or clean_title ~ '[[:cntrl:]]') then
    raise exception 'Custom titles must be 32 characters or fewer and contain no control characters.';
  end if;
  if clean_title_color is not null and clean_title_color !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception 'Choose a valid six-digit title color.';
  end if;
  if clean_effect not in ('none', 'stardust', 'golden-hour', 'fire', 'glitch', 'neon-pulse', 'ice', 'toxic', 'electric', 'shadow', 'rainbow', 'advisor-aura', 'void-flare') then
    raise exception 'Choose an available name effect.';
  end if;
  if clean_effect_color is null or clean_effect_color !~ '^#[0-9A-Fa-f]{6}$' then
    raise exception 'Choose a valid six-digit effect color.';
  end if;
  insert into public.advisor_custom_cosmetics
    (user_id, custom_title, title_color, effect_id, effect_color, updated_at)
  values (
    actor.id, clean_title, case when clean_title is null then null else coalesce(clean_title_color, '#f5f3ff') end,
    clean_effect, clean_effect_color, now()
  )
  on conflict (user_id) do update set
    custom_title = excluded.custom_title,
    title_color = excluded.title_color,
    effect_id = excluded.effect_id,
    effect_color = excluded.effect_color,
    updated_at = excluded.updated_at;
end
$$;

revoke all on function public.equip_shop_item(text) from public, anon;
revoke all on function public.purchase_shop_item(text) from public, anon;
revoke all on function public.save_advisor_cosmetics(text, text, text, text) from public, anon;
grant execute on function public.equip_shop_item(text) to authenticated;
grant execute on function public.purchase_shop_item(text) to authenticated;
grant execute on function public.save_advisor_cosmetics(text, text, text, text) to authenticated;

commit;
