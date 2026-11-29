-- SignBridge contribution platform (brick 3)
-- Paste this whole file into Supabase: SQL Editor → New query → Run.
-- Safe to read top to bottom; every rule says who may do what, and why.
--
-- Who is who
--   contributor : anyone using the capture app. Signed in ANONYMOUSLY (no name,
--                 email or phone), so each phone gets its own private account.
--   reviewer    : a person you add to public.reviewers (see the end of this file).
--   you (admin) : the Supabase dashboard and the service key; bypasses these rules.

-- ---------------------------------------------------------------------------
-- 1. Recordings: one row per uploaded recording. The landmark data itself is a
--    file in Storage (section 4); this row is its label and review status.
-- ---------------------------------------------------------------------------
create table if not exists public.recordings (
  id               text primary key check (id ~ '^[0-9a-f]{16,64}$'),
  owner            uuid not null default auth.uid() references auth.users(id) on delete cascade,
  signer_id        text not null check (signer_id ~ '^c_[0-9a-f]{12}$'),
  language         text not null check (language ~ '^[a-z]{2,8}$'),
  gloss            text not null check (gloss ~ '^[A-Z0-9_]{1,64}$'),
  consent_version  text not null check (consent_version ~ '^v[0-9]+$'),
  consent_scopes   text[] not null check (consent_scopes @> array['train']
                                          and consent_scopes <@ array['train', 'evaluate', 'publish']),
  num_frames       integer not null check (num_frames between 1 and 300),
  fps              real check (fps is null or fps between 0 and 120),
  warnings         text[] not null default '{}',
  app_version      text check (length(app_version) <= 32),
  storage_path     text not null,
  status           text not null default 'pending' check (status in ('pending', 'accepted', 'rejected')),
  review_note      text check (length(review_note) <= 500),
  reviewed_by      uuid references auth.users(id) on delete set null,
  reviewed_at      timestamptz,
  created_at       timestamptz not null default now(),
  -- the file must sit in the uploader's own folder, named after the recording
  constraint storage_path_is_own check (storage_path = owner::text || '/' || id || '.json.gz')
);
create index if not exists recordings_queue on public.recordings (status, language, gloss);
create index if not exists recordings_owner on public.recordings (owner);

-- ---------------------------------------------------------------------------
-- 2. Reviewers: people allowed to accept or reject recordings.
--    Managed only by you (dashboard / SQL editor); nobody can add themselves.
-- ---------------------------------------------------------------------------
create table if not exists public.reviewers (
  user_id  uuid primary key references auth.users(id) on delete cascade,
  note     text,
  added_at timestamptz not null default now()
);
alter table public.reviewers enable row level security;   -- no policies: invisible to the apps
revoke all on public.reviewers from anon, authenticated;

create or replace function public.is_reviewer() returns boolean
language sql stable security definer set search_path = ''
as $$ select exists (select 1 from public.reviewers where user_id = auth.uid()) $$;
revoke all on function public.is_reviewer() from public;
grant execute on function public.is_reviewer() to authenticated;

-- ---------------------------------------------------------------------------
-- 3. Who may do what with recordings (row-level security)
-- ---------------------------------------------------------------------------
alter table public.recordings enable row level security;

-- nobody without a session (not even anonymous sign-in) touches recordings
revoke all on public.recordings from anon;
-- signed-in users may only ever change the review columns, and only reviewers
-- get an UPDATE policy below, so contributors cannot change anything after upload
revoke update on public.recordings from authenticated;
grant update (status, review_note) on public.recordings to authenticated;

drop policy if exists "contributors add their own pending recordings" on public.recordings;
create policy "contributors add their own pending recordings" on public.recordings
  for insert to authenticated
  with check (owner = auth.uid() and status = 'pending'
              and review_note is null and reviewed_by is null and reviewed_at is null);

drop policy if exists "contributors see their own recordings" on public.recordings;
create policy "contributors see their own recordings" on public.recordings
  for select to authenticated using (owner = auth.uid());

-- delete-my-data: a contributor can remove their recordings at any time
drop policy if exists "contributors delete their own recordings" on public.recordings;
create policy "contributors delete their own recordings" on public.recordings
  for delete to authenticated using (owner = auth.uid());

drop policy if exists "reviewers see all recordings" on public.recordings;
create policy "reviewers see all recordings" on public.recordings
  for select to authenticated using (public.is_reviewer());

drop policy if exists "reviewers review recordings" on public.recordings;
create policy "reviewers review recordings" on public.recordings
  for update to authenticated using (public.is_reviewer()) with check (public.is_reviewer());

-- who reviewed and when is filled in by the database, never by the browser
create or replace function public.stamp_review() returns trigger
language plpgsql security definer set search_path = ''
as $$
begin
  if new.status is distinct from old.status or new.review_note is distinct from old.review_note then
    new.reviewed_by := auth.uid();
    new.reviewed_at := now();
  end if;
  return new;
end $$;
drop trigger if exists stamp_review on public.recordings;
create trigger stamp_review before update on public.recordings
  for each row execute function public.stamp_review();

-- ---------------------------------------------------------------------------
-- 4. File storage: a private bucket; each contributor has a folder named after
--    their account id and can only write, read and delete inside it.
--    Reviewers can read every file (to replay recordings).
-- ---------------------------------------------------------------------------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('recordings', 'recordings', false, 2097152, array['application/gzip', 'application/json'])
on conflict (id) do update set public = false, file_size_limit = excluded.file_size_limit,
                               allowed_mime_types = excluded.allowed_mime_types;

drop policy if exists "contributors upload into their own folder" on storage.objects;
create policy "contributors upload into their own folder" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "contributors and reviewers read recording files" on storage.objects;
create policy "contributors and reviewers read recording files" on storage.objects
  for select to authenticated
  using (bucket_id = 'recordings'
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_reviewer()));

drop policy if exists "contributors delete their own files" on storage.objects;
create policy "contributors delete their own files" on storage.objects
  for delete to authenticated
  using (bucket_id = 'recordings' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------------------------------------------------------------------------
-- 5. Public progress: counts only (no ids, no people), for showing which signs
--    still need recordings. Anyone can call it, even without signing in.
-- ---------------------------------------------------------------------------
create or replace function public.progress(lang text default 'nsl')
returns table (gloss text, accepted bigint, pending bigint, signers bigint)
language sql stable security definer set search_path = ''
as $$
  select r.gloss,
         count(*) filter (where r.status = 'accepted'),
         count(*) filter (where r.status = 'pending'),
         count(distinct r.owner) filter (where r.status = 'accepted')
  from public.recordings r
  where r.language = lang
  group by r.gloss
$$;
revoke all on function public.progress(text) from public;
grant execute on function public.progress(text) to anon, authenticated;

-- ---------------------------------------------------------------------------
-- 6. Adding a reviewer (run separately, after that person has signed in once
--    on the review page so their account exists):
--
--    insert into public.reviewers (user_id, note)
--    select id, 'Amos' from auth.users where email = 'you@example.com';
-- ---------------------------------------------------------------------------
