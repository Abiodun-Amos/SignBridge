-- SignBridge: fix the "Review team" list (brick 3 fix)
-- Run this AFTER the earlier files. SQL Editor → New query → Run. Safe to run again.
--
-- Why: Supabase stores emails as varchar(255), but review_team() promised
-- plain text, so the review page got "structure of query does not match
-- function result type". Same function, with the emails converted to text.

create or replace function public.review_team()
returns table (email text, role text, added_at timestamptz)
language plpgsql stable security definer set search_path = ''
as $$
begin
  if not public.is_admin() then
    raise exception 'Only an admin can see the review team' using errcode = '42501';
  end if;
  return query
    select coalesce(u.email::text, r.note, r.user_id::text),
           (case when r.is_admin then 'admin' else 'reviewer' end)::text,
           r.added_at
      from public.reviewers r left join auth.users u on u.id = r.user_id
    union all
    select i.email::text, 'invited'::text, i.created_at from public.reviewer_invites i
    order by 3;
end $$;

revoke all on function public.review_team() from public;
grant execute on function public.review_team() to authenticated;
