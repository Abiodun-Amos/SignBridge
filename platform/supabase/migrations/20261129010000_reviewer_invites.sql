-- SignBridge: add reviewers from the review page, no SQL needed (brick 3)
-- Run this AFTER 20261129000000_contributions.sql:
-- SQL Editor → New query → paste this whole file → Run. Safe to run again.
--
-- How it works
--   * Reviewers are either admins or ordinary reviewers. Only admins can add
--     or remove people, so a reviewer cannot hand out access.
--   * An admin types an email on the review page:
--       - if that person has already signed in there, they become a reviewer now;
--       - otherwise an invite waits, and the first time they sign in with that
--         (confirmed) email, the review page turns the invite into reviewer access.
--   * The very first admin (you) is still added once by hand (end of this file),
--     because someone has to be trusted first.

alter table public.reviewers add column if not exists is_admin boolean not null default false;

create table if not exists public.reviewer_invites (
  email      text primary key check (email = lower(email) and email ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'),
  invited_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now()
);
alter table public.reviewer_invites enable row level security;   -- no policies: only the functions below touch it
revoke all on public.reviewer_invites from anon, authenticated;

create or replace function public.is_admin() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.reviewers where user_id = auth.uid() and is_admin) $$;

-- Admin: add a reviewer by email. Returns 'added' or 'invited'.
create or replace function public.invite_reviewer(invite_email text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  e   text := lower(trim(invite_email));
  uid uuid;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can add reviewers' using errcode = '42501';
  end if;
  if e !~ '^[^@\s]+@[^@\s]+\.[^@\s]+$' then
    raise exception 'That does not look like an email address' using errcode = '22023';
  end if;
  select u.id into uid from auth.users u
   where lower(u.email) = e and not coalesce(u.is_anonymous, false) and u.email_confirmed_at is not null
   limit 1;
  if uid is not null then
    insert into public.reviewers (user_id, note) values (uid, e) on conflict (user_id) do nothing;
    return 'added';
  end if;
  insert into public.reviewer_invites (email, invited_by) values (e, auth.uid()) on conflict (email) do nothing;
  return 'invited';
end $$;

-- Anyone signed in with a confirmed email: turn a waiting invite into access.
create or replace function public.claim_reviewer_invite() returns boolean
language plpgsql security definer set search_path = ''
as $$
declare e text;
begin
  select lower(u.email) into e from auth.users u
   where u.id = auth.uid() and not coalesce(u.is_anonymous, false) and u.email_confirmed_at is not null;
  if e is null or not exists (select 1 from public.reviewer_invites where email = e) then
    return false;
  end if;
  insert into public.reviewers (user_id, note) values (auth.uid(), e) on conflict (user_id) do nothing;
  delete from public.reviewer_invites where email = e;
  return true;
end $$;

-- Admin: who has access, and who is invited.
create or replace function public.review_team()
returns table (email text, role text, added_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see the review team' using errcode = '42501';
  end if;
  return query
    select coalesce(u.email, r.note, r.user_id::text),
           case when r.is_admin then 'admin' else 'reviewer' end, r.added_at
      from public.reviewers r left join auth.users u on u.id = r.user_id
    union all
    select i.email, 'invited', i.created_at from public.reviewer_invites i
    order by 3;
end $$;

-- Admin: remove a reviewer or cancel an invite. Admins themselves are never
-- removed here (so the project can't be left without one); do that in SQL.
create or replace function public.remove_reviewer(target_email text) returns text
language plpgsql security definer set search_path = ''
as $$
declare
  e   text := lower(trim(target_email));
  n   int;
begin
  if not public.is_admin() then
    raise exception 'Only an admin can remove reviewers' using errcode = '42501';
  end if;
  if exists (select 1 from auth.users u where u.id = auth.uid() and lower(u.email) = e) then
    raise exception 'You cannot remove yourself' using errcode = '22023';
  end if;
  delete from public.reviewer_invites where email = e;
  delete from public.reviewers r using auth.users u
   where u.id = r.user_id and lower(u.email) = e and not r.is_admin;
  get diagnostics n = row_count;
  return case when n > 0 then 'removed' else 'not found' end;
end $$;

revoke all on function public.is_admin() from public;
revoke all on function public.invite_reviewer(text) from public;
revoke all on function public.claim_reviewer_invite() from public;
revoke all on function public.review_team() from public;
revoke all on function public.remove_reviewer(text) from public;
grant execute on function public.is_admin(), public.invite_reviewer(text), public.claim_reviewer_invite(),
                          public.review_team(), public.remove_reviewer(text) to authenticated;

-- ---------------------------------------------------------------------------
-- Make yourself the first admin (once). Sign in on the review page first, then:
--
--   insert into public.reviewers (user_id, note, is_admin)
--   select id, email, true from auth.users where email = 'you@example.com'
--   on conflict (user_id) do update set is_admin = true;
-- ---------------------------------------------------------------------------
