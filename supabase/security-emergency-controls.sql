-- Add a server-enforced application lockdown and Founder-only account response controls.
-- Run this after all other ChatPlace migrations. Reapply it last after future migrations
-- that replace is_current_user_active() or change storage/profile policies.

begin;

create table if not exists public.emergency_control (
  id boolean primary key default true check (id),
  is_locked boolean not null default false,
  reason text,
  updated_by uuid references public.profiles(id),
  updated_at timestamptz not null default now()
);

insert into public.emergency_control (id)
values (true)
on conflict (id) do nothing;

alter table public.emergency_control enable row level security;
revoke all on public.emergency_control from public, anon, authenticated;
grant select on public.emergency_control to authenticated;
drop policy if exists "Authenticated users read emergency status" on public.emergency_control;
create policy "Authenticated users read emergency status" on public.emergency_control
  for select to authenticated using (true);

create table if not exists public.emergency_security_audit (
  id bigint generated always as identity primary key,
  event_type text not null check (event_type in ('lockdown_enabled', 'lockdown_disabled', 'account_disabled')),
  actor_id uuid not null references public.profiles(id),
  target_id uuid references public.profiles(id),
  reason text,
  created_at timestamptz not null default now()
);
alter table public.emergency_security_audit enable row level security;
revoke all on public.emergency_security_audit from public, anon, authenticated;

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
  ) and not exists (
    select 1 from public.emergency_control c
    where c.id = true and c.is_locked
  )
$$;

create or replace function public.get_emergency_control_status()
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  control public.emergency_control%rowtype;
  actor public.profiles%rowtype;
  actor_active boolean;
begin
  select * into control from public.emergency_control where id = true;
  select * into actor from public.profiles where id = (select auth.uid());
  actor_active := actor.status = 'active' and not exists (
    select 1 from public.moderation_actions m
    where m.target_id = actor.id and m.action = 'ban'
      and (m.expires_at is null or m.expires_at > now())
  );
  return jsonb_build_object(
    'is_locked', control.is_locked,
    'reason', control.reason,
    'updated_at', control.updated_at,
    'account_active', actor_active,
    'profile', jsonb_build_object(
      'id', actor.id, 'username', actor.username, 'rank', actor.rank,
      'status', actor.status, 'coins', actor.coins, 'gems', actor.gems
    ),
    'eligible_accounts', case when actor_active
      and public.rank_level(actor.rank) >= public.rank_level('Founder')
      then coalesce((
        select jsonb_agg(jsonb_build_object(
          'id', p.id, 'username', p.username, 'rank', p.rank, 'status', p.status
        ) order by p.username)
        from public.profiles p
        where p.status = 'active'
          and public.rank_level(p.rank) < public.rank_level(actor.rank)
      ), '[]'::jsonb)
      else '[]'::jsonb
    end
  );
end
$$;

create or replace function public.set_emergency_lockdown(
  lock_enabled boolean,
  lock_reason text default null
)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  clean_reason text := nullif(btrim(lock_reason), '');
begin
  select * into actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or actor.status <> 'active'
    or public.rank_level(actor.rank) < public.rank_level('Founder')
    or exists (
      select 1 from public.moderation_actions m
      where m.target_id = actor.id and m.action = 'ban'
        and (m.expires_at is null or m.expires_at > now())
    ) then
    raise exception 'Only an unbanned Founder can change emergency lockdown.' using errcode = '42501';
  end if;
  if lock_enabled is null then
    raise exception 'Choose whether to enable or disable emergency lockdown.';
  end if;
  if lock_enabled and (clean_reason is null or char_length(clean_reason) > 300) then
    raise exception 'Enter a reason of 1 to 300 characters before enabling lockdown.';
  end if;

  update public.emergency_control
  set is_locked = lock_enabled,
      reason = case when lock_enabled then clean_reason else null end,
      updated_by = actor.id,
      updated_at = now()
  where id = true;
  if not found then
    raise exception 'Emergency control is not configured.';
  end if;

  insert into public.emergency_security_audit (event_type, actor_id, reason)
  values (
    case when lock_enabled then 'lockdown_enabled' else 'lockdown_disabled' end,
    actor.id,
    case when lock_enabled then clean_reason else 'Emergency lockdown disabled.' end
  );
  return lock_enabled;
end
$$;

create or replace function public.emergency_disable_member(
  target_user_id uuid,
  action_reason text
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  actor public.profiles%rowtype;
  target public.profiles%rowtype;
  clean_reason text := nullif(btrim(action_reason), '');
begin
  select * into actor
  from public.profiles
  where id = (select auth.uid())
  for update;
  if not found or actor.status <> 'active'
    or public.rank_level(actor.rank) < public.rank_level('Founder')
    or exists (
      select 1 from public.moderation_actions m
      where m.target_id = actor.id and m.action = 'ban'
        and (m.expires_at is null or m.expires_at > now())
    ) then
    raise exception 'Only an unbanned Founder can disable an account.' using errcode = '42501';
  end if;
  if target_user_id is null or target_user_id = actor.id then
    raise exception 'Choose another member account to disable.';
  end if;
  if clean_reason is null or char_length(clean_reason) > 250 then
    raise exception 'Enter a reason of 1 to 250 characters.';
  end if;

  select * into target
  from public.profiles
  where id = target_user_id
  for update;
  if not found or target.status <> 'active'
    or public.rank_level(target.rank) >= public.rank_level(actor.rank) then
    raise exception 'Choose an active lower-ranked account.';
  end if;

  update public.profiles set status = 'banned' where id = target.id;
  insert into public.moderation_actions (actor_id, target_id, action, reason, expires_at)
  values (actor.id, target.id, 'ban', 'Emergency account disable: ' || clean_reason, null);
  insert into public.emergency_security_audit (event_type, actor_id, target_id, reason)
  values ('account_disabled', actor.id, target.id, clean_reason);
end
$$;

drop policy if exists "Members update own public profile" on public.profiles;
create policy "Members update own public profile" on public.profiles
  for update to authenticated
  using (id = (select auth.uid()) and public.is_current_user_active())
  with check (id = (select auth.uid()) and public.is_current_user_active());

drop policy if exists "Members upload own avatar" on storage.objects;
create policy "Members upload own avatar" on storage.objects
  for insert to authenticated
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  );
drop policy if exists "Members update own avatar" on storage.objects;
create policy "Members update own avatar" on storage.objects
  for update to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  )
  with check (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  );
drop policy if exists "Members delete own avatar" on storage.objects;
create policy "Members delete own avatar" on storage.objects
  for delete to authenticated
  using (
    bucket_id = 'avatars'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  );

drop policy if exists "Members delete own ChatPlace media" on storage.objects;
create policy "Members delete own ChatPlace media" on storage.objects
  for delete to authenticated using (
    bucket_id = 'chat-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  );
drop policy if exists "Senders delete private DM media" on storage.objects;
create policy "Senders delete private DM media" on storage.objects
  for delete to authenticated using (
    bucket_id = 'dm-media'
    and (storage.foldername(name))[1] = (select auth.uid())::text
    and public.is_current_user_active()
  );

revoke all on function public.get_emergency_control_status() from public, anon;
revoke all on function public.set_emergency_lockdown(boolean, text) from public, anon;
revoke all on function public.emergency_disable_member(uuid, text) from public, anon;
grant execute on function public.get_emergency_control_status() to authenticated;
grant execute on function public.set_emergency_lockdown(boolean, text) to authenticated;
grant execute on function public.emergency_disable_member(uuid, text) to authenticated;
grant execute on function public.is_current_user_active() to authenticated;

do $$
begin
  alter publication supabase_realtime add table public.emergency_control;
exception when duplicate_object then null;
end
$$;

commit;
