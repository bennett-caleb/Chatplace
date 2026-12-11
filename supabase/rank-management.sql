-- Enable Founder-only rank assignment without deleting existing data.
-- Safe to run more than once.

begin;

alter table public.moderation_actions
  drop constraint if exists moderation_actions_action_check;
alter table public.moderation_actions
  add constraint moderation_actions_action_check
  check (action in ('warn', 'mute', 'ban', 'terminate', 'unmute', 'unban', 'rank'));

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

revoke all on function public.assign_member_rank(uuid, text) from public, anon;
grant execute on function public.assign_member_rank(uuid, text) to authenticated;

commit;
