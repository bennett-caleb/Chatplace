-- Save cosmetic choices in inventory. Run after pay-gems-update.sql.
-- Existing equipped looks are preserved on the first run; safe to rerun.

begin;

do $$
declare
  needs_backfill boolean;
begin
  select not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'inventory' and column_name = 'equipped'
  ) into needs_backfill;
  alter table public.inventory
    add column if not exists equipped boolean not null default false;
  if needs_backfill or not exists (
    select 1 from public.inventory where equipped
  ) then
    with ranked_items as (
      select owned.user_id, owned.item_id, shop_item.category,
        row_number() over (
          partition by owned.user_id, shop_item.category
          order by owned.purchased_at desc, owned.item_id
        ) as slot_rank
      from public.inventory owned
      join public.shop_items shop_item on shop_item.id = owned.item_id
      where shop_item.category in ('Tags', 'Titles', 'Name colors', 'Name effects')
    )
    update public.inventory owned
    set equipped = (ranked.category = 'Tags' and ranked.slot_rank <= 3)
      or (ranked.category <> 'Tags' and ranked.slot_rank = 1)
    from ranked_items ranked
    where owned.user_id = ranked.user_id and owned.item_id = ranked.item_id;
  end if;
end
$$;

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
  if not found or buyer.status <> 'active' then raise exception 'An active account is required.'; end if;
  select * into item from public.shop_items where id = $1 and active;
  if not found then raise exception 'This shop item is unavailable.'; end if;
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

revoke all on function public.equip_shop_item(text) from public, anon;
grant execute on function public.equip_shop_item(text) to authenticated;

commit;
