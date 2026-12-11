-- ChatPlace community update. Run after the existing migrations.
-- Safe to rerun; preserves accounts, messages, and Tycoon progress.

begin;

alter table public.profiles
  drop constraint if exists profiles_rank_check;
alter table public.profiles
  add constraint profiles_rank_check
  check (rank in ('Member', 'Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Admin', 'Manager', 'Advisor', 'Co-Founder', 'Founder'));
alter table public.rank_applications
  drop constraint if exists rank_applications_desired_rank_check;
alter table public.rank_applications
  add constraint rank_applications_desired_rank_check
  check (desired_rank in ('Homie', 'Right Hand Man', 'GF', 'VIP', 'Moderator', 'Admin', 'Manager', 'Advisor', 'Co-Founder'));

create or replace function public.rank_level(value text)
returns integer
language sql
immutable
set search_path = ''
as $$
  select case value
    when 'Member' then 1 when 'Homie' then 2 when 'Right Hand Man' then 3
    when 'GF' then 4 when 'VIP' then 5 when 'Moderator' then 6
    when 'Admin' then 7 when 'Manager' then 8 when 'Advisor' then 9
    when 'Co-Founder' then 10 when 'Founder' then 11 else 0
  end
$$;

create or replace function public.can_review_applications()
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.is_current_user_active()
    and public.current_rank_level() >= public.rank_level('Manager')
$$;

do $$
declare
  function_definition text;
begin
  select pg_get_functiondef('public.assign_member_rank(uuid, text)'::regprocedure)
    into function_definition;
  if position('not between 1 and 9' in function_definition) > 0 then
    function_definition := replace(function_definition, 'not between 1 and 9', 'not between 1 and 11');
    execute function_definition;
  elsif position('not between 1 and 10' in function_definition) > 0 then
    function_definition := replace(function_definition, 'not between 1 and 10', 'not between 1 and 11');
    execute function_definition;
  elsif position('not between 1 and 11' in function_definition) = 0 then
    raise exception 'Could not update the rank-assignment guard for Advisor.';
  end if;
end
$$;

do $$
declare
  function_definition text;
begin
  select pg_get_functiondef('public.enforce_message_rate_limit()'::regprocedure)
    into function_definition;
  if position('current_rank_level() < 7' in function_definition) > 0 then
    function_definition := replace(function_definition, 'current_rank_level() < 7', 'current_rank_level() < 8');
    execute function_definition;
  elsif position('current_rank_level() < 8' in function_definition) = 0 then
    raise exception 'Could not update the Manager announcement permission.';
  end if;
end
$$;

alter table public.profiles
  add column if not exists chat_background text not null default 'default'
    check (chat_background in ('default', 'aurora', 'sunset', 'ocean', 'forest'));
revoke update (chat_background) on public.profiles from anon, authenticated;
grant update (chat_background) on public.profiles to authenticated;

alter table public.messages
  add column if not exists reply_to_id bigint references public.messages(id) on delete set null,
  add column if not exists image_url text;
create or replace function public.retain_recent_channel_messages()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.messages
  where channel = new.channel
    and id not in (
      select id
      from public.messages
      where channel = new.channel
      order by created_at desc, id desc
      limit 60
    );
  return null;
end
$$;
drop trigger if exists retain_recent_channel_messages on public.messages;
create trigger retain_recent_channel_messages
  after insert on public.messages
  for each row execute function public.retain_recent_channel_messages();
with ranked_messages as (
  select id, row_number() over (
    partition by channel
    order by created_at desc, id desc
  ) as message_number
  from public.messages
)
delete from public.messages old_message
using ranked_messages
where old_message.id = ranked_messages.id
  and ranked_messages.message_number > 60;
alter table public.messages
  drop constraint if exists messages_image_url_check;
alter table public.messages
  add constraint messages_image_url_check
  check (image_url is null or (char_length(image_url) <= 200 and image_url ~ '^[0-9a-f-]{36}/[^/]+$'));
alter table public.messages
  drop constraint if exists messages_content_check;
alter table public.messages
  add constraint messages_content_check
  check (char_length(content) between 0 and 1000 and (char_length(content) > 0 or image_url is not null));
drop policy if exists "Members send allowed messages" on public.messages;
create policy "Members send allowed messages" on public.messages
  for insert to authenticated
  with check (
    author_id = (select auth.uid())
    and public.can_send_message()
    and (reply_to_id is null or exists (
      select 1 from public.messages original
      where original.id = messages.reply_to_id and original.channel = messages.channel
    ))
    and (image_url is null or image_url like (select auth.uid())::text || '/%')
  );
grant insert (channel, author_id, content, reply_to_id, image_url) on public.messages to authenticated;

create table if not exists public.hi_announcements (
  id bigint generated always as identity primary key,
  author_id uuid not null references public.profiles(id) on delete cascade,
  username text not null,
  rank text not null,
  created_at timestamptz not null default now()
);
create index if not exists hi_announcements_created_idx
  on public.hi_announcements (created_at desc);
alter table public.hi_announcements enable row level security;
revoke all on public.hi_announcements from public, anon, authenticated;
grant select on public.hi_announcements to authenticated;
drop policy if exists "Active members view Hi announcements" on public.hi_announcements;
create policy "Active members view Hi announcements" on public.hi_announcements
  for select to authenticated using (public.is_current_user_active());

create or replace function public.send_hi()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member public.profiles%rowtype;
  announcement public.hi_announcements%rowtype;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext((select auth.uid())::text), hashtext('hi-announcement'));
  select * into member from public.profiles where id = (select auth.uid()) for update;
  if exists (
    select 1 from public.hi_announcements
    where author_id = member.id and created_at > now() - interval '24 hours'
  ) then
    raise exception 'You can use /hi once every 24 hours.';
  end if;
  insert into public.hi_announcements (author_id, username, rank)
    values (member.id, member.username, member.rank)
    returning * into announcement;
  return to_jsonb(announcement);
end
$$;
revoke all on function public.send_hi() from public, anon;
grant execute on function public.send_hi() to authenticated;

create table if not exists public.community_rules (
  id boolean primary key default true check (id),
  rules text not null default E'Be kind.\nKeep private information private.\nNo spam or harassment.',
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now(),
  check (char_length(rules) between 1 and 4000)
);
insert into public.community_rules (id) values (true) on conflict (id) do nothing;
alter table public.community_rules enable row level security;
revoke all on public.community_rules from public, anon, authenticated;
grant select on public.community_rules to authenticated;
drop policy if exists "Active members read community rules" on public.community_rules;
create policy "Active members read community rules" on public.community_rules
  for select to authenticated using (public.is_current_user_active());

create or replace function public.update_community_rules(new_rules text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() or public.current_rank_level() < public.rank_level('Manager') then
    raise exception 'Only Managers and above can update community rules.' using errcode = '42501';
  end if;
  if char_length(btrim(new_rules)) not between 1 and 4000 then
    raise exception 'Rules must be between 1 and 4000 characters.';
  end if;
  update public.community_rules
    set rules = btrim(new_rules), updated_by = (select auth.uid()), updated_at = now()
    where id = true;
end
$$;
revoke all on function public.update_community_rules(text) from public, anon;
grant execute on function public.update_community_rules(text) to authenticated;

create or replace function public.delete_channel(channel_slug text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() or public.current_rank_level() < public.rank_level('Admin') then
    raise exception 'Only Admins and above can delete channels.' using errcode = '42501';
  end if;
  if channel_slug in ('general', 'staffchat') then
    raise exception 'The general and staffchat channels cannot be deleted.';
  end if;
  delete from public.channels where slug = channel_slug;
  if not found then raise exception 'Channel not found.'; end if;
end
$$;
revoke all on function public.delete_channel(text) from public, anon;
grant execute on function public.delete_channel(text) to authenticated;

create table if not exists public.chat_control (
  id boolean primary key default true check (id),
  is_locked boolean not null default false,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);
insert into public.chat_control (id) values (true) on conflict (id) do nothing;
alter table public.chat_control enable row level security;
revoke all on public.chat_control from public, anon, authenticated;
grant select on public.chat_control to authenticated;
drop policy if exists "Active members read chat control" on public.chat_control;
create policy "Active members read chat control" on public.chat_control
  for select to authenticated using (public.is_current_user_active());

insert into public.channels (slug)
  values ('staffchat')
  on conflict (slug) do nothing;
drop policy if exists "Active members read channels" on public.channels;
create policy "Active members read channels" on public.channels
  for select to authenticated using (
    public.is_current_user_active()
    and (slug <> 'staffchat' or public.current_rank_level() >= 6)
  );
drop policy if exists "Active members read messages" on public.messages;
create policy "Active members read messages" on public.messages
  for select to authenticated using (
    public.is_current_user_active()
    and (channel <> 'staffchat' or public.current_rank_level() >= 6)
  );

create or replace function public.can_send_channel_message(target_channel text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select public.can_send_message()
    and exists (
      select 1 from public.chat_control settings
      where settings.id = true
        and (
          (target_channel = 'staffchat' and public.current_rank_level() >= public.rank_level('Moderator'))
          or (target_channel <> 'staffchat' and not settings.is_locked)
        )
    )
$$;
revoke all on function public.can_send_channel_message(text) from public, anon;
grant execute on function public.can_send_channel_message(text) to authenticated;

create or replace function public.toggle_chat_lock()
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  current_lock boolean;
begin
  if not public.is_current_user_active()
    or public.current_rank_level() < public.rank_level('Advisor') then
    raise exception 'Only active Advisors and above can lock or unlock chat.' using errcode = '42501';
  end if;
  select is_locked into current_lock
    from public.chat_control where id = true for update;
  if not found then raise exception 'Chat control is not configured.'; end if;
  current_lock := not current_lock;
  update public.chat_control
    set is_locked = current_lock, updated_by = (select auth.uid()), updated_at = now()
    where id = true;
  return current_lock;
end
$$;
revoke all on function public.toggle_chat_lock() from public, anon;
grant execute on function public.toggle_chat_lock() to authenticated;

drop policy if exists "Members send allowed messages" on public.messages;
create policy "Members send allowed messages" on public.messages
  for insert to authenticated with check (
    author_id = (select auth.uid())
    and public.can_send_channel_message(channel)
    and (reply_to_id is null or exists (
      select 1 from public.messages original
      where original.id = messages.reply_to_id and original.channel = messages.channel
    ))
    and (image_url is null or image_url like (select auth.uid())::text || '/%')
  );

create table if not exists public.fishing_state (
  user_id uuid primary key references public.profiles(id) on delete cascade,
  last_catch_at timestamptz
);
alter table public.fishing_state enable row level security;
revoke all on public.fishing_state from public, anon, authenticated;

create or replace function public.fish_for_coins()
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  member_id uuid := (select auth.uid());
  last_catch timestamptz;
  fish_name text;
  reward integer;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  insert into public.fishing_state (user_id) values (member_id) on conflict (user_id) do nothing;
  select last_catch_at into last_catch from public.fishing_state where user_id = member_id for update;
  if last_catch is not null and last_catch > now() - interval '10 seconds' then
    raise exception 'Your next cast is ready in a few seconds.';
  end if;
  fish_name := (array['Minnow', 'Bluegill', 'Trout', 'Salmon', 'Golden Koi', 'Moonfish'])[1 + floor(random() * 6)::integer];
  reward := case fish_name
    when 'Minnow' then 3 when 'Bluegill' then 6 when 'Trout' then 10
    when 'Salmon' then 16 when 'Golden Koi' then 35 else 60
  end;
  update public.fishing_state set last_catch_at = now() where user_id = member_id;
  update public.profiles set coins = coins + reward where id = member_id;
  perform public.add_tycoon_experience(member_id, reward);
  return jsonb_build_object('fish', fish_name, 'coins', reward);
end
$$;
revoke all on function public.fish_for_coins() from public, anon;
grant execute on function public.fish_for_coins() to authenticated;

create table if not exists public.friendships (
  id bigint generated always as identity primary key,
  requester_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  status text not null default 'pending' check (status in ('pending', 'accepted')),
  created_at timestamptz not null default now(),
  check (requester_id <> recipient_id),
  unique (requester_id, recipient_id)
);
create index if not exists friendships_recipient_status_idx
  on public.friendships (recipient_id, status, created_at desc);
create index if not exists friendships_requester_status_idx
  on public.friendships (requester_id, status, created_at desc);
create index if not exists friendships_requester_created_idx
  on public.friendships (requester_id, created_at desc);
alter table public.friendships enable row level security;
revoke all on public.friendships from public, anon, authenticated;
grant select on public.friendships to authenticated;
drop policy if exists "Members read their friendships" on public.friendships;
create policy "Members read their friendships" on public.friendships
  for select to authenticated using (
    public.is_current_user_active()
    and (requester_id = (select auth.uid()) or recipient_id = (select auth.uid()))
  );

create or replace function public.send_friend_request(target_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(
    hashtext(least((select auth.uid())::text, target_id::text)),
    hashtext(greatest((select auth.uid())::text, target_id::text))
  );
  if target_id = (select auth.uid()) or not exists (
    select 1 from public.profiles where id = target_id and status = 'active'
  ) then raise exception 'Choose another active member.'; end if;
  if (
    select count(*) from public.friendships
    where requester_id = (select auth.uid()) and created_at > now() - interval '1 minute'
  ) >= 10 then
    raise exception 'Please wait before sending more friend requests.';
  end if;
  if exists (
    select 1 from public.friendships
    where status = 'accepted'
      and ((requester_id = (select auth.uid()) and recipient_id = target_id)
        or (requester_id = target_id and recipient_id = (select auth.uid())))
  ) then raise exception 'You are already friends.'; end if;
  insert into public.friendships (requester_id, recipient_id)
    values ((select auth.uid()), target_id)
    on conflict (requester_id, recipient_id) do nothing;
end
$$;

create or replace function public.respond_friend_request(request_id bigint, accept_request boolean)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester uuid;
  request_updated boolean := false;
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  if accept_request then
    update public.friendships set status = 'accepted'
      where id = request_id and recipient_id = (select auth.uid()) and status = 'pending'
      returning requester_id into requester;
    request_updated := found;
    if request_updated then
      delete from public.friendships
        where status = 'pending'
          and requester_id = (select auth.uid())
          and recipient_id = requester;
    end if;
  else
    delete from public.friendships
      where id = request_id and recipient_id = (select auth.uid()) and status = 'pending';
    request_updated := found;
  end if;
  if not request_updated then raise exception 'Friend request not found.'; end if;
end
$$;

create or replace function public.remove_friend(target_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.is_current_user_active() then
    raise exception 'An active account is required.' using errcode = '42501';
  end if;
  delete from public.friendships
    where status = 'accepted'
      and ((requester_id = (select auth.uid()) and recipient_id = target_id)
        or (requester_id = target_id and recipient_id = (select auth.uid())));
  if not found then raise exception 'Friendship not found.'; end if;
end
$$;
revoke all on function public.send_friend_request(uuid), public.respond_friend_request(bigint, boolean), public.remove_friend(uuid) from public, anon;
grant execute on function public.send_friend_request(uuid), public.respond_friend_request(bigint, boolean), public.remove_friend(uuid) to authenticated;

create or replace function public.notify_friend_request()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  requester_name text;
begin
  select username into requester_name from public.profiles where id = new.requester_id;
  insert into public.notifications (recipient_id, event_type, message)
    values (new.recipient_id, 'friend_request', requester_name || ' sent you a friend request.');
  return new;
end
$$;
drop trigger if exists friendship_request_notification on public.friendships;
create trigger friendship_request_notification
  after insert on public.friendships
  for each row execute function public.notify_friend_request();
create or replace function public.notify_friend_request_response()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  recipient_name text;
begin
  if old.status = 'pending' and new.status = 'accepted' then
    select username into recipient_name from public.profiles where id = new.recipient_id;
    insert into public.notifications (recipient_id, event_type, message)
      values (new.requester_id, 'friend_request', recipient_name || ' accepted your friend request.');
  end if;
  return new;
end
$$;
drop trigger if exists friendship_response_notification on public.friendships;
create trigger friendship_response_notification
  after update of status on public.friendships
  for each row execute function public.notify_friend_request_response();

create table if not exists public.direct_messages (
  id bigint generated always as identity primary key,
  sender_id uuid not null references public.profiles(id) on delete cascade,
  recipient_id uuid not null references public.profiles(id) on delete cascade,
  content text not null default '' check (char_length(content) <= 1000),
  image_url text,
  created_at timestamptz not null default now(),
  check (sender_id <> recipient_id),
  check (char_length(content) > 0 or image_url is not null),
  check (image_url is null or (char_length(image_url) <= 200 and image_url ~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$'))
);
create index if not exists direct_messages_pair_created_idx
  on public.direct_messages (sender_id, recipient_id, created_at desc);
create index if not exists direct_messages_recipient_pair_created_idx
  on public.direct_messages (recipient_id, sender_id, created_at desc);
alter table public.direct_messages enable row level security;
revoke all on public.direct_messages from public, anon, authenticated;
grant select on public.direct_messages to authenticated;
drop policy if exists "Members read their direct messages" on public.direct_messages;
create policy "Members read their direct messages" on public.direct_messages
  for select to authenticated using (
    public.is_current_user_active()
    and (sender_id = (select auth.uid()) or recipient_id = (select auth.uid()))
  );

create or replace function public.send_direct_message(target_id uuid, message_text text, attachment_url text default null)
returns bigint
language plpgsql
security definer
set search_path = ''
as $$
declare
  new_id bigint;
  clean_text text := btrim(coalesce(message_text, ''));
begin
  if not public.can_send_message() then
    raise exception 'An active, unmuted account is required.' using errcode = '42501';
  end if;
  perform pg_advisory_xact_lock(hashtext((select auth.uid())::text), hashtext('direct-message-rate'));
  if exists (
    select 1 from public.direct_messages
    where sender_id = (select auth.uid()) and created_at > now() - interval '1 second'
  ) then raise exception 'Please wait a moment before sending another message.'; end if;
  if target_id = (select auth.uid()) or not exists (
    select 1 from public.profiles where id = target_id and status = 'active'
  ) then raise exception 'Choose another active member.'; end if;
  if char_length(clean_text) > 1000
    or (char_length(clean_text) = 0 and attachment_url is null)
    or (attachment_url is not null and (
      char_length(attachment_url) > 200
      or attachment_url !~ '^[0-9a-f-]{36}/[0-9a-f-]{36}/[^/]+$'
      or attachment_url not like (select auth.uid())::text || '/' || target_id::text || '/%'
    )) then
    raise exception 'Write a message or attach a valid image.';
  end if;
  insert into public.direct_messages (sender_id, recipient_id, content, image_url)
    values ((select auth.uid()), target_id, clean_text, attachment_url)
    returning id into new_id;
  return new_id;
end
$$;
revoke all on function public.send_direct_message(uuid, text, text) from public, anon;
grant execute on function public.send_direct_message(uuid, text, text) to authenticated;

create or replace function public.notify_direct_message()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  sender_name text;
begin
  select username into sender_name from public.profiles where id = new.sender_id;
  insert into public.notifications (recipient_id, event_type, message)
    values (new.recipient_id, 'direct_message', 'New private message from ' || sender_name || '.');
  return new;
end
$$;
drop trigger if exists direct_message_notification on public.direct_messages;
create trigger direct_message_notification
  after insert on public.direct_messages
  for each row execute function public.notify_direct_message();

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('chat-media', 'chat-media', false, 5242880, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('dm-media', 'dm-media', false, 5242880, array['image/jpeg','image/png','image/webp','image/gif'])
on conflict (id) do update set
  public = excluded.public,
  file_size_limit = excluded.file_size_limit,
  allowed_mime_types = excluded.allowed_mime_types;
drop policy if exists "Public reads ChatPlace media" on storage.objects;
drop policy if exists "Members read referenced ChatPlace media" on storage.objects;
create policy "Members read referenced ChatPlace media" on storage.objects
  for select to authenticated using (
    bucket_id = 'chat-media'
    and public.is_current_user_active()
    and exists (
      select 1 from public.messages m where m.image_url = name
    )
  );
drop policy if exists "Members upload own ChatPlace media" on storage.objects;
create policy "Members upload own ChatPlace media" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (
      public.can_send_channel_message('general')
      or public.can_send_channel_message('staffchat')
    )
  );
drop policy if exists "Members delete own ChatPlace media" on storage.objects;
create policy "Members delete own ChatPlace media" on storage.objects
  for delete to authenticated using (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );
drop policy if exists "Members upload private DM media" on storage.objects;
create policy "Members upload private DM media" on storage.objects
  for insert to authenticated with check (
    bucket_id = 'dm-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and (storage.foldername(name))[2] is not null
    and public.is_current_user_active()
  );
drop policy if exists "Participants read private DM media" on storage.objects;
create policy "Participants read private DM media" on storage.objects
  for select to authenticated using (
    bucket_id = 'dm-media'
    and public.is_current_user_active()
    and (
      (storage.foldername(name))[1] = (select auth.uid())::text
      or (storage.foldername(name))[2] = (select auth.uid())::text
    )
  );
drop policy if exists "Senders delete private DM media" on storage.objects;
create policy "Senders delete private DM media" on storage.objects
  for delete to authenticated using (
    bucket_id = 'dm-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
  );

insert into public.shop_items
  (id, name, description, category, price, currency, icon, effect_type, effect_value)
values
  ('starlight-title', 'Starlight', 'A little light in every conversation.', 'Titles', 22, 'gems', '🌟', 'title', 'Starlight'),
  ('deep-sea-title', 'Deep Sea Diver', 'Brave enough to explore the deep.', 'Titles', 340, 'coins', '🤿', 'title', 'Deep Sea Diver'),
  ('fish-finder-title', 'Fish Finder', 'You always know what is biting.', 'Titles', 320, 'coins', '🐟', 'title', 'Fish Finder'),
  ('memory-master-title', 'Memory Master', 'Nothing gets past that memory.', 'Titles', 15, 'gems', '🧠', 'title', 'Memory Master'),
  ('starforged-title', 'Starforged', 'Forged under a sky full of stars.', 'Titles', 24, 'gems', '⚒️', 'title', 'Starforged'),
  ('wave-rider-title', 'Wave Rider', 'Going wherever the current takes you.', 'Titles', 360, 'coins', '🏄', 'title', 'Wave Rider'),
  ('community-builder-title', 'Community Builder', 'Helping this place grow, one day at a time.', 'Titles', 400, 'coins', '🏗️', 'title', 'Community Builder'),
  ('night-owl-title', 'Night Owl', 'The chat is better after dark.', 'Titles', 280, 'coins', '🦉', 'title', 'Night Owl'),
  ('sun-chaser-title', 'Sun Chaser', 'Always looking on the bright side.', 'Titles', 290, 'coins', '🌅', 'title', 'Sun Chaser'),
  ('good-energy-title', 'Good Energy', 'Bringing the good vibes wherever you go.', 'Titles', 320, 'chatpoints', '✨', 'title', 'Good Energy'),
  ('ocean-heart-tag', 'Ocean heart', 'A calm tide and a kind heart.', 'Tags', 170, 'coins', '🌊', 'tag', 'Ocean heart'),
  ('cozy-corner-tag', 'Cozy corner', 'The comfiest corner of the internet.', 'Tags', 190, 'coins', '🧸', 'tag', 'Cozy corner'),
  ('boss-breaker-tag', 'Boss breaker', 'Ready for the next big challenge.', 'Tags', 250, 'chatpoints', '🐲', 'tag', 'Boss breaker'),
  ('star-catcher-tag', 'Star catcher', 'Collecting little moments of wonder.', 'Tags', 18, 'gems', '🌠', 'tag', 'Star catcher'),
  ('kind-vibes-tag', 'Kind vibes', 'Good energy is always in style.', 'Tags', 210, 'coins', '🫧', 'tag', 'Kind vibes')
on conflict (id) do nothing;

insert into public.tycoon_businesses (id, name, description, icon, base_cost, income_per_second) values
  ('corner-shop-market', 'Neighborhood Market', 'A bigger corner shop with fresh local goods.', '🏪', 1510000000, 77000),
  ('corner-shop-bakery', 'Corner Bakery', 'Warm bread brings the whole neighborhood in.', '🥖', 1530000000, 78000),
  ('corner-shop-pharmacy', 'Neighborhood Pharmacy', 'Everyday essentials, always close by.', '💊', 1550000000, 79000),
  ('corner-shop-cafe', 'Corner Cafe', 'A friendly place for a quick coffee.', '🥐', 1570000000, 80000),
  ('corner-shop-florist', 'Corner Florist', 'Fresh flowers for every doorstep.', '💐', 1590000000, 81000),
  ('corner-shop-pet-store', 'Pet Supply Shop', 'Treats and toys for every local pet.', '🐾', 1610000000, 82000),
  ('corner-shop-hardware', 'Hardware Shop', 'Tools and supplies for home projects.', '🔨', 1630000000, 83000),
  ('corner-shop-bookshop', 'Corner Bookshop', 'A cozy shelf for every kind of reader.', '📚', 1650000000, 84000),
  ('corner-shop-grocery', 'Fresh Grocery', 'Local produce keeps the shelves moving.', '🥬', 1670000000, 85000),
  ('corner-shop-ice-cream', 'Ice Cream Counter', 'Cool treats for sunny afternoons.', '🍦', 1690000000, 86000),
  ('corner-shop-toy-store', 'Toy Shop', 'Small surprises make big smiles.', '🧸', 1710000000, 87000),
  ('corner-shop-computer', 'Computer Shop', 'Repairs and upgrades for the whole block.', '🖥️', 1730000000, 88000),
  ('corner-shop-tailor', 'Neighborhood Tailor', 'A perfect fit for every customer.', '🧵', 1750000000, 89000),
  ('corner-shop-laundry', 'Laundry and Cleaners', 'Fresh clothes, dependable service.', '🧺', 1770000000, 90000),
  ('corner-shop-bike', 'Bike Shop', 'Keep the neighborhood rolling on two wheels.', '🚲', 1790000000, 91000),
  ('corner-shop-deli', 'Corner Deli', 'Sandwiches made fresh throughout the day.', '🥪', 1810000000, 92000),
  ('corner-shop-market-hall', 'Market Hall', 'A lively collection of neighborhood stalls.', '🛍️', 1830000000, 93000),
  ('corner-shop-mini-mall', 'Mini Mall', 'A whole row of favorite local stores.', '🏬', 1850000000, 94000),
  ('corner-shop-superstore', 'Community Superstore', 'Everything the neighborhood needs in one stop.', '🛒', 1870000000, 95000),
  ('corner-shop-emporium', 'Corner Shop Emporium', 'Your original shop grows into a local landmark.', '✨', 1890000000, 96000)
on conflict (id) do nothing;

alter table public.tycoon_states
  drop constraint if exists tycoon_states_upgrade_level_check,
  drop constraint if exists tycoon_states_damage_level_check,
  drop constraint if exists tycoon_states_luck_level_check,
  drop constraint if exists tycoon_states_reward_level_check;
alter table public.tycoon_states
  add constraint tycoon_states_upgrade_level_check check (upgrade_level between 0 and 70),
  add constraint tycoon_states_damage_level_check check (damage_level between 0 and 70),
  add constraint tycoon_states_luck_level_check check (luck_level between 0 and 70),
  add constraint tycoon_states_reward_level_check check (reward_level between 0 and 70);

do $$
declare
  upgrade_function record;
  function_definition text;
  updated_functions integer := 0;
begin
  -- Keep the existing server-validated game logic and change only its level/tier caps.
  for upgrade_function in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('buy_tycoon_upgrade', 'buy_tycoon_damage_upgrade', 'buy_tycoon_luck_upgrade', 'buy_tycoon_reward_upgrade')
  loop
    function_definition := pg_get_functiondef(upgrade_function.oid);
    if position('>= 20' in function_definition) > 0 then
      function_definition := replace(function_definition, '>= 20', '>= 70');
      execute function_definition;
    elsif position('>= 70' in function_definition) = 0 then
      raise exception 'Could not extend Tycoon upgrade level cap.';
    end if;
    updated_functions := updated_functions + 1;
  end loop;
  if updated_functions <> 4 then raise exception 'Expected all four Tycoon upgrade functions.'; end if;
  updated_functions := 0;
  for upgrade_function in
    select p.oid
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public'
      and p.proname in ('get_tycoon_status', 'fight_tycoon_boss')
  loop
    function_definition := pg_get_functiondef(upgrade_function.oid);
    if position('''The Final Boss''' in function_definition) = 0 then
      raise exception 'Could not extend the Tycoon boss list.';
    end if;
    if position('least(40, state.boss_wins' in function_definition) > 0 then
      function_definition := replace(function_definition, '''The Final Boss''', '''The Final Boss'', ''The Starforged Colossus'', ''Queen of the Deep'', ''The Infinite Wyrm'', ''The Clockwork Sun'', ''Abyssal Crown'', ''The Dream Eater'', ''Worldsoul Titan'', ''The Last Supernova'', ''Emperor of Nothing'', ''ChatPlace Overlord''');
      function_definition := replace(function_definition, 'least(40, state.boss_wins', 'least(50, state.boss_wins');
      execute function_definition;
    elsif position('least(50, state.boss_wins' in function_definition) = 0 then
      raise exception 'Could not extend the Tycoon boss tier limit.';
    end if;
    updated_functions := updated_functions + 1;
  end loop;
  if updated_functions <> 2 then raise exception 'Expected both Tycoon boss functions.'; end if;
end
$$;

do $$
begin
  if exists (select 1 from pg_publication where pubname = 'supabase_realtime') then
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'hi_announcements') then
      alter publication supabase_realtime add table public.hi_announcements;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'direct_messages') then
      alter publication supabase_realtime add table public.direct_messages;
    end if;
    if not exists (select 1 from pg_publication_tables where pubname = 'supabase_realtime' and schemaname = 'public' and tablename = 'chat_control') then
      alter publication supabase_realtime add table public.chat_control;
    end if;
  end if;
end
$$;

notify pgrst, 'reload schema';

commit;
