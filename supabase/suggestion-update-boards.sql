-- Add public suggestion and site update boards without changing existing data.
-- Safe to run more than once.

begin;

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

alter table public.suggestions enable row level security;
alter table public.site_updates enable row level security;
revoke all on public.suggestions, public.site_updates from public, anon, authenticated;

drop policy if exists "Active members read suggestions" on public.suggestions;
create policy "Active members read suggestions" on public.suggestions
  for select to authenticated using (public.is_current_user_active());
drop policy if exists "Active members read site updates" on public.site_updates;
create policy "Active members read site updates" on public.site_updates
  for select to authenticated using (public.is_current_user_active());
grant select on public.suggestions, public.site_updates to authenticated;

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

revoke all on function public.submit_suggestion(text, text) from public, anon;
revoke all on function public.review_suggestion(uuid, text) from public, anon;
revoke all on function public.publish_site_update(text, text) from public, anon;
grant execute on function public.submit_suggestion(text, text) to authenticated;
grant execute on function public.review_suggestion(uuid, text) to authenticated;
grant execute on function public.publish_site_update(text, text) to authenticated;

commit;
