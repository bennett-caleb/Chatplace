-- Run this once in the Supabase SQL Editor for a new project.
-- All rank changes, chat writes, purchases, and moderation are checked here,
-- not trusted to the browser.

create table if not exists public.profiles (
  id uuid primary key references auth.users(id) on delete cascade,
  username text not null unique check (
    username ~ '^[A-Za-z0-9_ ]{3,24}$'
    and username = btrim(username)
    and username !~ '  +'
  ),
  avatar_url text,
  bio text not null default '' check (char_length(bio) <= 280),
  rank text not null default 'Member'
    check (rank in ('Member', 'Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Manager', 'Co-Founder', 'Founder')),
  status text not null default 'active'
    check (status in ('active', 'banned', 'terminated')),
  coins integer not null default 125 check (coins >= 0),
  gems integer not null default 18 check (gems >= 0),
  chatpoints integer not null default 0 check (chatpoints >= 0),
  created_at timestamptz not null default now()
);
create unique index if not exists profiles_username_case_insensitive_idx
  on public.profiles (lower(username));

create table if not exists public.channels (
  slug text primary key check (slug ~ '^[a-z0-9][a-z0-9-]{0,23}$'),
  created_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);

create table if not exists public.messages (
  id bigint generated always as identity primary key,
  channel text not null references public.channels(slug) on delete cascade,
  author_id uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  content text not null check (char_length(content) between 1 and 1000),
  created_at timestamptz not null default now()
);
create index if not exists messages_channel_created_at_idx
  on public.messages (channel, created_at desc);

create table if not exists public.rank_applications (
  id uuid primary key default gen_random_uuid(),
  applicant_id uuid not null references public.profiles(id) on delete cascade,
  desired_rank text not null check (desired_rank in ('Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Manager', 'Co-Founder')),
  answer text not null check (char_length(answer) between 10 and 600),
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Declined')),
  reviewer_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index if not exists one_pending_application_per_user
  on public.rank_applications (applicant_id) where status = 'Pending';

create table if not exists public.suggestions (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id),
  title text not null check (char_length(title) between 3 and 80),
  body text not null check (char_length(body) between 10 and 1200),
  status text not null default 'New'
    check (status in ('New', 'Reviewing', 'Planned', 'Completed', 'Declined')),
  created_at timestamptz not null default now()
);
create index if not exists suggestions_created_at_idx
  on public.suggestions (created_at desc);

create table if not exists public.site_updates (
  id uuid primary key default gen_random_uuid(),
  author_id uuid not null references public.profiles(id),
  title text not null check (char_length(title) between 3 and 100),
  body text not null check (char_length(body) between 10 and 2000),
  created_at timestamptz not null default now()
);
create index if not exists site_updates_created_at_idx
  on public.site_updates (created_at desc);

create table if not exists public.moderation_actions (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles(id),
  target_id uuid not null references public.profiles(id),
  action text not null check (action in ('warn', 'mute', 'ban', 'terminate', 'unmute', 'unban', 'rank')),
  reason text not null check (char_length(reason) between 1 and 300),
  created_at timestamptz not null default now(),
  expires_at timestamptz
);
create index if not exists moderation_target_created_idx
  on public.moderation_actions (target_id, created_at desc);

create table if not exists public.shop_items (
  id text primary key,
  name text not null,
  description text not null,
  category text not null,
  price integer not null check (price > 0),
  currency text not null check (currency in ('coins', 'gems')),
  icon text not null,
  effect_type text,
  effect_value text,
  active boolean not null default true
);

create table if not exists public.inventory (
  user_id uuid not null references public.profiles(id) on delete cascade,
  item_id text not null references public.shop_items(id),
  purchased_at timestamptz not null default now(),
  equipped boolean not null default false,
  primary key (user_id, item_id)
);

create table if not exists public.tycoon_states (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  upgrade_level integer not null default 0 check (upgrade_level between 0 and 20),
  damage_level integer not null default 0 check (damage_level between 0 and 20),
  level integer not null default 1 check (level between 1 and 100),
  experience integer not null default 0 check (experience >= 0),
  boss_wins integer not null default 0 check (boss_wins >= 0),
  last_claim_at timestamptz not null default now(),
  last_boss_at timestamptz
);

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

create or replace function public.current_rank_level()
returns integer
language sql
stable
security definer
set search_path = ''
as $$
  select coalesce(public.rank_level(p.rank), 0)
  from public.profiles p where p.id = (select auth.uid())
$$;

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
    '@example.com';
  select u.email into current_login
    from auth.users u where u.id = (select auth.uid());
  if lower(current_login) is distinct from lower(expected_login) then
    raise exception 'The sign-in username change was not completed.';
  end if;

  update public.profiles set username = normalized_username
    where id = (select auth.uid()) and status = 'active';
  if not found then
    raise exception 'Could not update the profile username.';
  end if;
end
$$;

create or replace function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requested_name text;
begin
  requested_name := btrim(regexp_replace(regexp_replace(
    coalesce(new.raw_user_meta_data ->> 'username', ''),
    '[^A-Za-z0-9_ ]', '', 'g'
  ), '  +', ' ', 'g'));
  if char_length(requested_name) not between 3 and 24
    or requested_name !~ '^[A-Za-z0-9_ ]+$' then
    raise exception 'Choose a username with 3-24 letters, numbers, spaces, or underscores.';
  end if;
  insert into public.profiles (id, username)
  values (new.id, requested_name);
  return new;
end
$$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

create or replace function public.can_send_message()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_current_user_active()
    and not exists (
      select 1 from public.moderation_actions m
      where m.target_id = (select auth.uid())
        and m.action = 'mute'
        and (m.expires_at is null or m.expires_at > now())
    )
$$;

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
    raise exception 'Please wait a moment before sending another message.'
      using errcode = 'P0001';
  end if;
  return new;
end
$$;

drop trigger if exists messages_rate_limit on public.messages;
create trigger messages_rate_limit
  before insert on public.messages
  for each row execute function public.enforce_message_rate_limit();
drop trigger if exists messages_add_points on public.messages;
create trigger messages_add_points
  after insert on public.messages
  for each row execute function public.add_message_points();

create or replace function public.approve_rank_application(application_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  application public.rank_applications%rowtype;
  applicant public.profiles%rowtype;
begin
  if not public.can_review_applications() then
    raise exception 'Only Managers and above can approve rank applications.' using errcode = '42501';
  end if;
  select * into application from public.rank_applications
    where id = application_id and status = 'Pending' for update;
  if not found then raise exception 'This application is no longer pending.'; end if;
  if application.applicant_id = (select auth.uid()) then
    raise exception 'You cannot approve your own application.' using errcode = '42501';
  end if;
  select * into applicant from public.profiles where id = application.applicant_id for update;
  if not found or applicant.status <> 'active' then
    raise exception 'The applicant is not an active member.';
  end if;
  if public.rank_level(application.desired_rank) <= public.rank_level(applicant.rank) then
    raise exception 'The requested rank is not above the applicant current rank.';
  end if;
  update public.profiles set rank = application.desired_rank
    where id = application.applicant_id;
  update public.rank_applications
    set status = 'Approved', reviewer_id = (select auth.uid())
    where id = application.id;
end
$$;

create or replace function public.review_rank_application(application_id uuid, decision text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  application public.rank_applications%rowtype;
begin
  if not public.can_review_applications() then
    raise exception 'Only Managers and above can review rank applications.' using errcode = '42501';
  end if;
  if decision <> 'Declined' then raise exception 'Invalid application decision.'; end if;
  select * into application from public.rank_applications
    where id = application_id and status = 'Pending' for update;
  if not found then raise exception 'This application is no longer pending.'; end if;
  if application.applicant_id = (select auth.uid()) then
    raise exception 'You cannot review your own application.' using errcode = '42501';
  end if;
  update public.rank_applications
    set status = 'Declined', reviewer_id = (select auth.uid())
    where id = application.id;
end
$$;

create or replace function public.assign_member_rank(target_user_id uuid, new_rank text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  target public.profiles%rowtype;
begin
  select * into actor from public.profiles where id = (select auth.uid()) for update;
  if not found or not public.is_current_user_active() or actor.rank <> 'Founder' then
    raise exception 'Only an active Founder can assign ranks.' using errcode = '42501';
  end if;
  if new_rank is null or public.rank_level(new_rank) not between 1 and 9 then
    raise exception 'Choose a valid ChatPlace rank.';
  end if;
  select * into target from public.profiles where id = target_user_id for update;
  if not found or target.status <> 'active' then
    raise exception 'Only active members can have their rank changed.';
  end if;
  if target.id = actor.id then
    raise exception 'You cannot change your own rank.';
  end if;
  if target.rank = new_rank then
    raise exception 'This member already has that rank.';
  end if;
  update public.profiles set rank = new_rank where id = target.id;
  update public.rank_applications
    set status = 'Declined', reviewer_id = actor.id
    where applicant_id = target.id and status = 'Pending';
  insert into public.moderation_actions (actor_id, target_id, action, reason)
    values (actor.id, target.id, 'rank', 'Rank changed from ' || target.rank || ' to ' || new_rank || '.');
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
  if not found or target.status <> 'active' then
    raise exception 'This member is not active.';
  end if;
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
  perform public.equip_shop_item(item.id);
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
  select * into state from public.tycoon_states where user_id = (select auth.uid());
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

create or replace function public.submit_suggestion(suggestion_title text, suggestion_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_id uuid;
  clean_title text := btrim(suggestion_title);
  clean_body text := btrim(suggestion_body);
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  if char_length(clean_title) not between 3 and 80
    or char_length(clean_body) not between 10 and 1200 then
    raise exception 'Use a 3-80 character title and 10-1200 characters of detail.';
  end if;
  perform pg_advisory_xact_lock(hashtext((select auth.uid())::text), hashtext('suggestions'));
  if exists (
    select 1 from public.suggestions
    where author_id = (select auth.uid()) and created_at > now() - interval '5 minutes'
  ) then
    raise exception 'Please wait 5 minutes before sending another suggestion.';
  end if;
  insert into public.suggestions (author_id, title, body)
    values ((select auth.uid()), clean_title, clean_body)
    returning id into created_id;
  return created_id;
end
$$;

create or replace function public.review_suggestion(suggestion_id uuid, next_status text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  suggestion public.suggestions%rowtype;
begin
  if not public.can_review_applications() then
    raise exception 'Only Managers and above can review suggestions.' using errcode = '42501';
  end if;
  if next_status not in ('Reviewing', 'Planned', 'Completed', 'Declined') then
    raise exception 'Choose a valid suggestion status.';
  end if;
  select * into suggestion from public.suggestions where id = suggestion_id for update;
  if not found then raise exception 'This suggestion no longer exists.'; end if;
  if suggestion.author_id = (select auth.uid()) then
    raise exception 'You cannot review your own suggestion.' using errcode = '42501';
  end if;
  update public.suggestions set status = next_status where id = suggestion.id;
end
$$;

create or replace function public.publish_site_update(update_title text, update_body text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  created_id uuid;
  clean_title text := btrim(update_title);
  clean_body text := btrim(update_body);
begin
  if not public.can_review_applications() then
    raise exception 'Only Managers and above can publish updates.' using errcode = '42501';
  end if;
  if char_length(clean_title) not between 3 and 100
    or char_length(clean_body) not between 10 and 2000 then
    raise exception 'Use a 3-100 character title and 10-2000 characters of detail.';
  end if;
  insert into public.site_updates (author_id, title, body)
    values ((select auth.uid()), clean_title, clean_body)
    returning id into created_id;
  return created_id;
end
$$;

alter table public.profiles enable row level security;
alter table public.channels enable row level security;
alter table public.messages enable row level security;
alter table public.rank_applications enable row level security;
alter table public.moderation_actions enable row level security;
alter table public.shop_items enable row level security;
alter table public.inventory enable row level security;
alter table public.tycoon_states enable row level security;
alter table public.suggestions enable row level security;
alter table public.site_updates enable row level security;

drop policy if exists "Profiles visible to community" on public.profiles;
create policy "Profiles visible to community" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or status = 'active' or public.current_rank_level() >= 6);
drop policy if exists "Members update own public profile" on public.profiles;
create policy "Members update own public profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()))
  with check (id = (select auth.uid()));

drop policy if exists "Active members read channels" on public.channels;
create policy "Active members read channels" on public.channels
  for select to authenticated using (public.is_current_user_active());

drop policy if exists "Active members read messages" on public.messages;
create policy "Active members read messages" on public.messages
  for select to authenticated using (public.is_current_user_active());
drop policy if exists "Members send allowed messages" on public.messages;
create policy "Members send allowed messages" on public.messages
  for insert to authenticated
  with check (author_id = (select auth.uid()) and public.can_send_message());

drop policy if exists "Members see own applications and reviewers see all" on public.rank_applications;
create policy "Members see own applications and reviewers see all" on public.rank_applications
  for select to authenticated
  using (applicant_id = (select auth.uid()) or public.can_review_applications());
drop policy if exists "Members apply for a higher rank" on public.rank_applications;
create policy "Members apply for a higher rank" on public.rank_applications
  for insert to authenticated
  with check (
    applicant_id = (select auth.uid())
    and status = 'Pending'
    and public.is_current_user_active()
    and public.rank_level(desired_rank) > public.current_rank_level()
  );

drop policy if exists "Staff read moderation records" on public.moderation_actions;
create policy "Staff read moderation records" on public.moderation_actions
  for select to authenticated using (public.is_current_user_active() and public.current_rank_level() >= 6);

drop policy if exists "Active members read suggestions" on public.suggestions;
create policy "Active members read suggestions" on public.suggestions
  for select to authenticated using (public.is_current_user_active());
drop policy if exists "Active members read site updates" on public.site_updates;
create policy "Active members read site updates" on public.site_updates
  for select to authenticated using (public.is_current_user_active());

drop policy if exists "Members read shop catalog" on public.shop_items;
create policy "Members read shop catalog" on public.shop_items
  for select to authenticated using (active);
drop policy if exists "Members read own inventory" on public.inventory;
drop policy if exists "Members read visible inventory" on public.inventory;
create policy "Members read visible inventory" on public.inventory
  for select to authenticated
  using (
    user_id = (select auth.uid())
    or exists (
      select 1 from public.profiles p
      where p.id = inventory.user_id and p.status = 'active'
    )
  );

revoke all on public.profiles, public.channels, public.messages, public.rank_applications,
  public.moderation_actions, public.shop_items, public.inventory, public.suggestions, public.site_updates from anon, authenticated;
revoke all on public.tycoon_states from public, anon, authenticated;
grant select on public.profiles, public.channels, public.messages, public.rank_applications,
  public.moderation_actions, public.shop_items, public.inventory, public.suggestions, public.site_updates to authenticated;
revoke update (username, avatar_url) on public.profiles from authenticated;
grant update (avatar_url, bio) on public.profiles to authenticated;
grant insert (channel, author_id, content) on public.messages to authenticated;
grant insert (applicant_id, desired_rank, answer) on public.rank_applications to authenticated;

revoke all on function public.current_rank_level() from public, anon;
revoke all on function public.is_current_user_active() from public, anon;
revoke all on function public.can_review_applications() from public, anon;
revoke all on function public.change_username(text) from public, anon;
revoke all on function public.can_send_message() from public, anon;
revoke all on function public.approve_rank_application(uuid) from public, anon;
revoke all on function public.review_rank_application(uuid, text) from public, anon;
revoke all on function public.assign_member_rank(uuid, text) from public, anon;
revoke all on function public.moderate_member(uuid, text, text) from public, anon;
revoke all on function public.moderate_member_for_duration(uuid, text, text, integer) from public, anon;
revoke all on function public.lift_moderation(uuid, text, text) from public, anon;
revoke all on function public.create_channel(text) from public, anon;
revoke all on function public.equip_shop_item(text) from public, anon;
revoke all on function public.purchase_shop_item(text) from public, anon;
revoke all on function public.pay_currency(uuid, text, integer) from public, anon;
revoke all on function public.add_tycoon_experience(uuid, integer) from public, anon, authenticated;
revoke all on function public.settle_tycoon_income(uuid) from public, anon, authenticated;
revoke all on function public.get_tycoon_status() from public, anon;
revoke all on function public.collect_tycoon_income() from public, anon;
revoke all on function public.buy_tycoon_upgrade() from public, anon;
revoke all on function public.buy_tycoon_damage_upgrade() from public, anon;
revoke all on function public.fight_tycoon_boss() from public, anon;
revoke all on function public.submit_suggestion(text, text) from public, anon;
revoke all on function public.review_suggestion(uuid, text) from public, anon;
revoke all on function public.publish_site_update(text, text) from public, anon;
grant execute on function public.current_rank_level() to authenticated;
grant execute on function public.is_current_user_active() to authenticated;
grant execute on function public.can_review_applications() to authenticated;
grant execute on function public.change_username(text) to authenticated;
grant execute on function public.can_send_message() to authenticated;
grant execute on function public.approve_rank_application(uuid) to authenticated;
grant execute on function public.review_rank_application(uuid, text) to authenticated;
grant execute on function public.assign_member_rank(uuid, text) to authenticated;
grant execute on function public.moderate_member(uuid, text, text) to authenticated;
grant execute on function public.moderate_member_for_duration(uuid, text, text, integer) to authenticated;
grant execute on function public.lift_moderation(uuid, text, text) to authenticated;
grant execute on function public.create_channel(text) to authenticated;
grant execute on function public.equip_shop_item(text) to authenticated;
grant execute on function public.purchase_shop_item(text) to authenticated;
grant execute on function public.pay_currency(uuid, text, integer) to authenticated;
grant execute on function public.get_tycoon_status() to authenticated;
grant execute on function public.collect_tycoon_income() to authenticated;
grant execute on function public.buy_tycoon_upgrade() to authenticated;
grant execute on function public.buy_tycoon_damage_upgrade() to authenticated;
grant execute on function public.fight_tycoon_boss() to authenticated;
grant execute on function public.submit_suggestion(text, text) to authenticated;
grant execute on function public.review_suggestion(uuid, text) to authenticated;
grant execute on function public.publish_site_update(text, text) to authenticated;

insert into public.channels (slug) values
  ('general'), ('introductions'), ('gaming'), ('creative')
on conflict (slug) do nothing;

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('sunshine-tag', 'Sunshine soul', 'A little ray of sunshine beside your name.', 'Tags', 85, 'coins', '☼', 'tag', 'Sunshine soul'),
  ('night-owl-tag', 'Night owl', 'For those late-night conversations.', 'Tags', 70, 'coins', '☾', 'tag', 'Night owl'),
  ('good-vibes-tag', 'Good vibes', 'Here to make every day a little brighter.', 'Tags', 120, 'gems', '✿', 'tag', 'Good vibes'),
  ('damage-dealer-title', 'Damage Dealer', 'A title for Tycoons who know how to hit back.', 'Titles', 220, 'coins', '⚔', 'tag', 'Damage Dealer'),
  ('cash-captain-title', 'Cash Captain', 'A sharp title for your growing fortune.', 'Titles', 300, 'coins', '●', 'tag', 'Cash Captain'),
  ('boss-breaker-title', 'Boss Breaker', 'Show everyone you take on the toughest bosses.', 'Titles', 350, 'gems', '🐉', 'tag', 'Boss Breaker'),
  ('level-legend-title', 'Level Legend', 'A title for dedicated Tycoon players.', 'Titles', 15, 'gems', '✦', 'tag', 'Level Legend'),
  ('tycoon-tag', 'Tycoon', 'A badge for your growing ChatPlace business.', 'Tags', 180, 'coins', '🏪', 'tag', 'Tycoon'),
  ('boss-slayer-tag', 'Boss Slayer', 'Show off your victories in the Tycoon boss fights.', 'Tags', 250, 'coins', '🐉', 'tag', 'Boss Slayer'),
  ('upgrade-pro-tag', 'Upgrade Pro', 'For members who keep investing in their shop.', 'Tags', 160, 'gems', '⚙', 'tag', 'Upgrade Pro'),
  ('coin-collector-tag', 'Coin Collector', 'A little shine for your hard-earned coins.', 'Tags', 140, 'coins', '●', 'tag', 'Coin Collector'),
  ('mini-mogul-tag', 'Mini Mogul', 'Small business, big plans.', 'Tags', 300, 'coins', '✦', 'tag', 'Mini Mogul'),
  ('boss-hunter-tag', 'Boss Hunter', 'A fearless challenger of the Tycoon bosses.', 'Tags', 200, 'gems', '⚔', 'tag', 'Boss Hunter'),
  ('violet-name', 'Violet glow', 'Give your name a soft purple shine.', 'Name colors', 8, 'gems', 'Aa', 'color', '#b99aff'),
  ('mint-name', 'Fresh mint', 'A fresh mint-green name color.', 'Name colors', 100, 'coins', 'Aa', 'color', '#7ce2bb'),
  ('rose-name', 'Rose petal', 'A warm rose tint for your name.', 'Name colors', 8, 'gems', 'Aa', 'color', '#f29bb2'),
  ('stardust', 'Stardust', 'A subtle shimmer for your messages.', 'Name effects', 12, 'gems', '✧', 'effect', 'Stardust'),
  ('golden-hour', 'Golden hour', 'Let your name catch the light.', 'Name effects', 170, 'coins', '☀', 'effect', 'Golden hour'),
  ('bonus-points', 'Gem boost', 'Add 100 gems to your balance.', 'Extras', 65, 'coins', '◆', 'gems', '100'),
  ('kind-heart-tag', 'Kind heart', 'Make every chat a little kinder.', 'Tags', 90, 'coins', '💗', 'tag', 'Kind heart'),
  ('bookworm-tag', 'Bookworm', 'Always carrying another story.', 'Tags', 110, 'coins', '📚', 'tag', 'Bookworm'),
  ('gamer-tag', 'Gamer', 'Here for one more round.', 'Tags', 125, 'coins', '🎮', 'tag', 'Gamer'),
  ('artist-tag', 'Artist', 'Making the world more colorful.', 'Tags', 125, 'coins', '🎨', 'tag', 'Artist'),
  ('music-lover-tag', 'Music lover', 'Every moment needs a soundtrack.', 'Tags', 140, 'gems', '🎵', 'tag', 'Music lover'),
  ('pet-pal-tag', 'Pet pal', 'Best friends have paws.', 'Tags', 115, 'coins', '🐾', 'tag', 'Pet pal'),
  ('space-fan-tag', 'Space fan', 'Head in the stars.', 'Tags', 160, 'coins', '🪐', 'tag', 'Space fan'),
  ('meme-lord-tag', 'Meme lord', 'Keeping the group chat laughing.', 'Tags', 180, 'gems', '😎', 'tag', 'Meme lord'),
  ('helper-tag', 'Helpful', 'A friendly hand when you need one.', 'Tags', 180, 'coins', '🤝', 'tag', 'Helpful'),
  ('chill-vibes-tag', 'Chill vibes', 'Relax and enjoy the conversation.', 'Tags', 100, 'coins', '🌿', 'tag', 'Chill vibes'),
  ('team-player-tag', 'Team player', 'Better together.', 'Tags', 155, 'gems', '🧩', 'tag', 'Team player'),
  ('chat-champion-title', 'Chat Champion', 'A champion of good conversation.', 'Titles', 275, 'coins', '🏆', 'title', 'Chat Champion'),
  ('kindness-keeper-title', 'Kindness Keeper', 'Always making room for others.', 'Titles', 240, 'coins', '💛', 'title', 'Kindness Keeper'),
  ('veteran-title', 'Chat Veteran', 'A familiar face around the community.', 'Titles', 12, 'gems', '🎖️', 'title', 'Chat Veteran'),
  ('conversation-pro-title', 'Conversation Pro', 'You always know what to say.', 'Titles', 310, 'coins', '💬', 'title', 'Conversation Pro'),
  ('cosmic-explorer-title', 'Cosmic Explorer', 'Exploring every corner of the galaxy.', 'Titles', 16, 'gems', '🚀', 'title', 'Cosmic Explorer'),
  ('brainy-bunch-title', 'Big Brain', 'Ideas for days.', 'Titles', 220, 'coins', '🧠', 'title', 'Big Brain'),
  ('speed-typer-title', 'Speed Typer', 'Fast fingers, friendly messages.', 'Titles', 260, 'coins', '⌨️', 'title', 'Speed Typer'),
  ('creative-soul-title', 'Creative Soul', 'Always making something wonderful.', 'Titles', 280, 'gems', '✨', 'title', 'Creative Soul'),
  ('good-friend-title', 'Good Friend', 'Someone everyone is glad to see.', 'Titles', 300, 'coins', '🫶', 'title', 'Good Friend'),
  ('comet-chaser-title', 'Comet Chaser', 'A little sparkle goes a long way.', 'Titles', 18, 'gems', '☄️', 'title', 'Comet Chaser'),
  ('social-butterfly-title', 'Social Butterfly', 'Making friends in every channel.', 'Titles', 325, 'coins', '🦋', 'title', 'Social Butterfly'),
  ('red-name', 'Crimson', 'A bold, bright red name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ff6b6b'),
  ('orange-name', 'Ember orange', 'A warm orange name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ff9f43'),
  ('sunset-name', 'Sunset gold', 'A golden sunset for your name.', 'Name colors', 7, 'gems', 'Aa', 'color', '#ffd166'),
  ('sky-name', 'Clear sky', 'A bright blue name color.', 'Name colors', 7, 'gems', 'Aa', 'color', '#70a1ff'),
  ('cyan-name', 'Electric cyan', 'A crisp cyan name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#4ddde0'),
  ('teal-name', 'Deep teal', 'A cool teal name color.', 'Name colors', 130, 'coins', 'Aa', 'color', '#2ec4b6'),
  ('pink-name', 'Bubblegum', 'A playful pink name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#ff70a6'),
  ('magenta-name', 'Magenta pop', 'A bright pop of magenta.', 'Name colors', 8, 'gems', 'Aa', 'color', '#d980fa'),
  ('lime-name', 'Lime spark', 'A lively lime-green name color.', 'Name colors', 140, 'coins', 'Aa', 'color', '#a8e063'),
  ('ice-name-color', 'Glacier blue', 'A cool, frosty blue name color.', 'Name colors', 150, 'coins', 'Aa', 'color', '#9bf6ff'),
  ('coral-name', 'Coral reef', 'A warm coral name color.', 'Name colors', 8, 'gems', 'Aa', 'color', '#ff8066'),
  ('fire', 'Fire', 'A fiery glow for your display name.', 'Name effects', 15, 'gems', '🔥', 'effect', 'Fire'),
  ('glitch', 'Glitch', 'A digital glitch effect for your name.', 'Name effects', 18, 'gems', '⚡', 'effect', 'Glitch'),
  ('neon-pulse', 'Neon pulse', 'A bright, pulsing neon glow.', 'Name effects', 200, 'coins', '💡', 'effect', 'Neon pulse'),
  ('ice', 'Ice', 'A crisp icy glow for your name.', 'Name effects', 180, 'coins', '❄️', 'effect', 'Ice'),
  ('toxic', 'Toxic', 'A vivid green radioactive glow.', 'Name effects', 18, 'gems', '☢️', 'effect', 'Toxic'),
  ('electric', 'Electric', 'A crackling electric glow.', 'Name effects', 18, 'gems', '⚡', 'effect', 'Electric'),
  ('shadow', 'Shadow', 'A mysterious dark aura.', 'Name effects', 220, 'coins', '🌑', 'effect', 'Shadow'),
  ('rainbow', 'Rainbow', 'A colorful shifting glow.', 'Name effects', 22, 'gems', '🌈', 'effect', 'Rainbow')
on conflict (id) do nothing;

-- Public reads are intentional for profile pictures; uploads are restricted to
-- the authenticated user's own folder.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('avatars', 'avatars', true, 2097152, array['image/jpeg', 'image/png', 'image/webp', 'image/gif'])
on conflict (id) do update set
  public = true,
  file_size_limit = 2097152,
  allowed_mime_types = array['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

drop policy if exists "Public avatar reads" on storage.objects;
create policy "Public avatar reads" on storage.objects
  for select using (bucket_id = 'avatars');
drop policy if exists "Members upload own avatar" on storage.objects;
create policy "Members upload own avatar" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Members update own avatar" on storage.objects;
create policy "Members update own avatar" on storage.objects
  for update to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text)
  with check (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);
drop policy if exists "Members delete own avatar" on storage.objects;
create policy "Members delete own avatar" on storage.objects
  for delete to authenticated
  using (bucket_id = 'avatars' and (storage.foldername(name))[1] = (select auth.uid())::text);

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
end
$$;
do $$
begin
  alter publication supabase_realtime add table public.profiles;
exception when duplicate_object then null;
end
$$;
