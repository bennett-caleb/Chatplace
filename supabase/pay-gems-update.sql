-- Replace chatpoints with gems and add secure member-to-member payments.
-- Run after all existing ChatPlace migrations. Safe to rerun.

begin;

do $$
begin
  if exists (
    select 1 from public.profiles
    where gems::bigint + chatpoints::bigint > 2147483647
  ) then
    raise exception 'Some gem and chatpoint balances exceed the integer gem limit. Resolve those balances before rerunning this migration.';
  end if;
end
$$;

update public.profiles
set gems = gems + chatpoints,
    chatpoints = 0
where chatpoints > 0;

alter table public.shop_items
  drop constraint if exists shop_items_currency_check;
update public.shop_items
set currency = 'gems'
where currency = 'chatpoints';
update public.shop_items
set name = 'Gem boost',
    description = 'Add 100 gems to your balance.',
    icon = '◆',
    effect_type = 'gems',
    effect_value = '100'
where id = 'bonus-points' and effect_type = 'points';
alter table public.shop_items
  add constraint shop_items_currency_check
  check (currency in ('coins', 'gems'));

create or replace function public.add_message_points()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.profiles set gems = gems + 2 where id = new.author_id;
  return new;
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
  select * into item from public.shop_items where id = item_id and active;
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
end
$$;

create or replace function public.pay_currency(target_user_id uuid, currency text, amount integer)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor_id uuid := (select auth.uid());
  actor public.profiles%rowtype;
  recipient public.profiles%rowtype;
begin
  if currency is null or currency not in ('coins', 'gems')
    or amount is null or amount not between 1 and 1000000 then
    raise exception 'Choose coins or gems and an amount from 1 to 1,000,000.';
  end if;
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  perform p.id from public.profiles p
    where p.id in (actor_id, target_user_id)
    order by p.id
    for update;
  select * into actor from public.profiles where id = actor_id;
  select * into recipient from public.profiles where id = target_user_id;
  if not found or recipient.status <> 'active'
    or exists (
      select 1 from public.moderation_actions m
      where m.target_id = recipient.id and m.action = 'ban'
        and (m.expires_at is null or m.expires_at > now())
    ) then
    raise exception 'That member is unavailable.';
  end if;
  if recipient.id = actor.id then
    if currency <> 'gems' or public.current_rank_level() < public.rank_level('Co-Founder') then
      raise exception 'Only Co-Founders and Founders can grant themselves gems.' using errcode = '42501';
    end if;
    if recipient.gems::bigint + amount > 2147483647 then
      raise exception 'That grant would exceed the maximum gem balance.';
    end if;
    update public.profiles set gems = gems + amount where id = actor.id;
    return jsonb_build_object(
      'self_grant', true, 'currency', currency, 'amount', amount,
      'actor_id', actor.id, 'actor_coins', actor.coins, 'actor_gems', actor.gems + amount,
      'recipient_id', recipient.id, 'recipient_username', recipient.username
    );
  end if;
  if currency = 'coins' then
    if actor.coins < amount then raise exception 'You do not have enough coins.'; end if;
    if recipient.coins::bigint + amount > 2147483647 then raise exception 'That payment would exceed the member coin limit.'; end if;
    update public.profiles set coins = coins - amount where id = actor.id;
    update public.profiles set coins = coins + amount where id = recipient.id;
    actor.coins := actor.coins - amount;
    recipient.coins := recipient.coins + amount;
  else
    if actor.gems < amount then raise exception 'You do not have enough gems.'; end if;
    if recipient.gems::bigint + amount > 2147483647 then raise exception 'That payment would exceed the member gem limit.'; end if;
    update public.profiles set gems = gems - amount where id = actor.id;
    update public.profiles set gems = gems + amount where id = recipient.id;
    actor.gems := actor.gems - amount;
    recipient.gems := recipient.gems + amount;
  end if;
  return jsonb_build_object(
    'self_grant', false, 'currency', currency, 'amount', amount,
    'actor_id', actor.id, 'actor_coins', actor.coins, 'actor_gems', actor.gems,
    'recipient_id', recipient.id, 'recipient_username', recipient.username,
    'recipient_coins', recipient.coins, 'recipient_gems', recipient.gems
  );
end
$$;

revoke all on function public.pay_currency(uuid, text, integer) from public, anon;
grant execute on function public.pay_currency(uuid, text, integer) to authenticated;

commit;
