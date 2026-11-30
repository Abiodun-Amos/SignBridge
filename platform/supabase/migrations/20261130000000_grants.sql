-- SignBridge: give the apps explicit access to the tables (brick 3 fix)
-- Run this AFTER the two earlier files. SQL Editor → New query → Run.
-- Safe to run again.
--
-- Why: newer Supabase projects no longer give the app roles automatic access
-- to new tables, so the first real project answered "permission denied for
-- table recordings". These grants open the tables to the apps; the
-- row-level security from the first file still decides WHICH rows each
-- person can see or change.

grant usage on schema public to anon, authenticated;

-- signed-in users (anonymous contributors and reviewers):
--   read     → contributors see their own rows, reviewers see all (RLS)
--   insert   → contributors add their own pending rows (RLS)
--   delete   → contributors delete their own rows (RLS)
--   update   → only the review columns, and only reviewers (RLS)
grant select, insert, delete on public.recordings to authenticated;
grant update (status, review_note) on public.recordings to authenticated;

-- signed-out visitors get nothing from the tables (they can only call the
-- public progress counts function, granted in the first file)
revoke all on public.recordings from anon;

-- the helper functions are already granted explicitly in the earlier files;
-- repeated here so this file alone repairs a project where they were missed
grant execute on function public.is_reviewer(), public.progress(text) to authenticated;
grant execute on function public.progress(text) to anon;
grant execute on function public.is_admin(), public.invite_reviewer(text), public.claim_reviewer_invite(),
                          public.review_team(), public.remove_reviewer(text) to authenticated;
