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

revoke all on function public.change_username(text) from public, anon;
grant execute on function public.change_username(text) to authenticated;
