-- Run in Supabase SQL Editor before using the username-only login build.
-- This permanently removes existing users and their related community data.
-- Existing accounts cannot log in after this migration and must re-register.
-- Clear any avatar files from the Storage dashboard after running this query.

begin;

delete from public.moderation_actions;
delete from public.rank_applications;
update public.channels set created_by = null;
delete from public.messages;
delete from public.inventory;
delete from auth.users;

revoke update (username, avatar_url) on public.profiles from authenticated;
grant update (avatar_url) on public.profiles to authenticated;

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

commit;
