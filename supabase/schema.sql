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
  rank text not null default 'Member'
    check (rank in ('Member', 'VIP', 'Moderator', 'Manager', 'Co-Founder', 'Founder')),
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
  desired_rank text not null check (desired_rank in ('VIP', 'Moderator', 'Manager', 'Co-Founder')),
  answer text not null check (char_length(answer) between 10 and 600),
  status text not null default 'Pending' check (status in ('Pending', 'Approved', 'Declined')),
  reviewer_id uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
create unique index if not exists one_pending_application_per_user
  on public.rank_applications (applicant_id) where status = 'Pending';

create table if not exists public.moderation_actions (
  id bigint generated always as identity primary key,
  actor_id uuid not null references public.profiles(id),
  target_id uuid not null references public.profiles(id),
  action text not null check (action in ('warn', 'mute', 'ban', 'terminate')),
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
  currency text not null check (currency in ('coins', 'gems', 'chatpoints')),
  icon text not null,
  effect_type text,
  effect_value text,
  active boolean not null default true
);

create table if not exists public.inventory (
  user_id uuid not null references public.profiles(id) on delete cascade,
  item_id text not null references public.shop_items(id),
  purchased_at timestamptz not null default now(),
  primary key (user_id, item_id)
);

create or replace function public.rank_level(value text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case value
    when 'Member' then 1 when 'VIP' then 2 when 'Moderator' then 3
    when 'Manager' then 4 when 'Co-Founder' then 5 when 'Founder' then 6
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
  )
$$;

create or replace function public.can_review_applications()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_current_user_active() and public.current_rank_level() >= 4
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
  select u.email into current_login
    from auth.users u where u.id = (select auth.uid());
  if current_login is distinct from expected_login then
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
  update public.profiles set chatpoints = chatpoints + 2 where id = new.author_id;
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
    and public.current_rank_level() < 4 then
    raise exception 'Only Managers and above can post announcements.' using errcode = '42501';
  end if;
  if left(new.content, char_length('🛡 Staff notice — ')) = '🛡 Staff notice — '
    and public.current_rank_level() < 3 then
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
  if not found or actor.status <> 'active' or public.rank_level(actor.rank) < 3 then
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

create or replace function public.create_channel(channel_slug text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() or public.current_rank_level() < 3 then
    raise exception 'Only active staff can create channels.' using errcode = '42501';
  end if;
  if channel_slug !~ '^[a-z0-9][a-z0-9-]{0,23}$' then
    raise exception 'Use 1-24 lowercase letters, numbers, or hyphens.';
  end if;
  insert into public.channels (slug, created_by) values (channel_slug, (select auth.uid()));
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
  select * into buyer from public.profiles where id = (select auth.uid()) for update;
  if not found or buyer.status <> 'active' then raise exception 'An active account is required.'; end if;
  select * into item from public.shop_items where id = item_id and active;
  if not found then raise exception 'This shop item is unavailable.'; end if;
  if exists (select 1 from public.inventory where user_id = buyer.id and inventory.item_id = item.id) then
    raise exception 'You already own this item.';
  end if;
  if (item.currency = 'coins' and buyer.coins < item.price)
    or (item.currency = 'gems' and buyer.gems < item.price)
    or (item.currency = 'chatpoints' and buyer.chatpoints < item.price) then
    raise exception 'You do not have enough currency.';
  end if;
  update public.profiles set
    coins = coins - case when item.currency = 'coins' then item.price else 0 end,
    gems = gems - case when item.currency = 'gems' then item.price else 0 end,
    chatpoints = chatpoints
      - case when item.currency = 'chatpoints' then item.price else 0 end
      + case when item.effect_type = 'points' then coalesce(item.effect_value::integer, 0) else 0 end
    where id = buyer.id;
  insert into public.inventory (user_id, item_id) values (buyer.id, item.id);
end
$$;

alter table public.profiles enable row level security;
alter table public.channels enable row level security;
alter table public.messages enable row level security;
alter table public.rank_applications enable row level security;
alter table public.moderation_actions enable row level security;
alter table public.shop_items enable row level security;
alter table public.inventory enable row level security;

drop policy if exists "Profiles visible to community" on public.profiles;
create policy "Profiles visible to community" on public.profiles
  for select to authenticated
  using (id = (select auth.uid()) or status = 'active' or public.current_rank_level() >= 3);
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
  for select to authenticated using (public.is_current_user_active() and public.current_rank_level() >= 3);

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
  public.moderation_actions, public.shop_items, public.inventory from anon, authenticated;
grant select on public.profiles, public.channels, public.messages, public.rank_applications,
  public.moderation_actions, public.shop_items, public.inventory to authenticated;
revoke update (username, avatar_url) on public.profiles from authenticated;
grant update (avatar_url) on public.profiles to authenticated;
grant insert (channel, author_id, content) on public.messages to authenticated;
grant insert (applicant_id, desired_rank, answer) on public.rank_applications to authenticated;

revoke all on function public.current_rank_level() from public, anon;
revoke all on function public.is_current_user_active() from public, anon;
revoke all on function public.can_review_applications() from public, anon;
revoke all on function public.change_username(text) from public, anon;
revoke all on function public.can_send_message() from public, anon;
revoke all on function public.approve_rank_application(uuid) from public, anon;
revoke all on function public.review_rank_application(uuid, text) from public, anon;
revoke all on function public.moderate_member(uuid, text, text) from public, anon;
revoke all on function public.create_channel(text) from public, anon;
revoke all on function public.purchase_shop_item(text) from public, anon;
grant execute on function public.current_rank_level() to authenticated;
grant execute on function public.is_current_user_active() to authenticated;
grant execute on function public.can_review_applications() to authenticated;
grant execute on function public.change_username(text) to authenticated;
grant execute on function public.can_send_message() to authenticated;
grant execute on function public.approve_rank_application(uuid) to authenticated;
grant execute on function public.review_rank_application(uuid, text) to authenticated;
grant execute on function public.moderate_member(uuid, text, text) to authenticated;
grant execute on function public.create_channel(text) to authenticated;
grant execute on function public.purchase_shop_item(text) to authenticated;

insert into public.channels (slug) values
  ('general'), ('introductions'), ('gaming'), ('creative')
on conflict (slug) do nothing;

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('sunshine-tag', 'Sunshine soul', 'A little ray of sunshine beside your name.', 'Tags', 85, 'coins', '☼', 'tag', 'Sunshine soul'),
  ('night-owl-tag', 'Night owl', 'For those late-night conversations.', 'Tags', 70, 'coins', '☾', 'tag', 'Night owl'),
  ('good-vibes-tag', 'Good vibes', 'Here to make every day a little brighter.', 'Tags', 120, 'chatpoints', '✿', 'tag', 'Good vibes'),
  ('violet-name', 'Violet glow', 'Give your name a soft purple shine.', 'Name colors', 8, 'gems', 'Aa', 'color', '#b99aff'),
  ('mint-name', 'Fresh mint', 'A fresh mint-green name color.', 'Name colors', 100, 'coins', 'Aa', 'color', '#7ce2bb'),
  ('rose-name', 'Rose petal', 'A warm rose tint for your name.', 'Name colors', 8, 'gems', 'Aa', 'color', '#f29bb2'),
  ('stardust', 'Stardust', 'A subtle shimmer for your messages.', 'Name effects', 12, 'gems', '✧', 'effect', 'Stardust'),
  ('golden-hour', 'Golden hour', 'Let your name catch the light.', 'Name effects', 170, 'coins', '☀', 'effect', 'Golden hour'),
  ('bonus-points', 'Point boost', 'Add 100 chatpoints to your balance.', 'Extras', 65, 'coins', '✦', 'points', '100')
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
