-- TEST ONLY. A minimal stand-in for the parts of Supabase our migration uses,
-- so the access rules can be tested on plain PostgreSQL:
--   roles anon / authenticated / service_role, auth.users, auth.uid(),
--   storage.buckets, storage.objects, storage.foldername(),
--   and Supabase's default grants on the public schema.
-- Never run this on a real Supabase project (it already has all of this).

-- roles belong to the whole server, so create them only once
do $$ begin
  if not exists (select from pg_roles where rolname = 'anon') then create role anon nologin; end if;
  if not exists (select from pg_roles where rolname = 'authenticated') then create role authenticated nologin; end if;
  if not exists (select from pg_roles where rolname = 'service_role') then create role service_role nologin bypassrls; end if;
end $$;
grant anon, authenticated, service_role to current_user;

create schema auth;
create table auth.users (
  id uuid primary key default gen_random_uuid(),
  email character varying(255),        -- Supabase stores emails as varchar(255), not text
  email_confirmed_at timestamptz,
  is_anonymous boolean not null default false
);
-- Supabase reads the signed-in user from the request's JWT; tests set it with
--   set local request.jwt.claim.sub = '<uuid>';
create function auth.uid() returns uuid language sql stable
as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to anon, authenticated, service_role;
grant select (id) on auth.users to authenticated, service_role;   -- needed by foreign keys

create schema storage;
create table storage.buckets (
  id text primary key, name text not null, public boolean default false,
  file_size_limit bigint, allowed_mime_types text[]
);
create table storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets(id),
  name text not null,
  owner uuid default auth.uid(),
  created_at timestamptz default now(),
  unique (bucket_id, name)
);
alter table storage.objects enable row level security;
create function storage.foldername(name text) returns text[] language sql immutable
as $$ select (string_to_array(name, '/'))[1:array_length(string_to_array(name, '/'), 1) - 1] $$;
grant usage on schema storage to anon, authenticated, service_role;
grant all on storage.objects to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
grant execute on function storage.foldername(text) to anon, authenticated, service_role;

-- Newer Supabase projects do NOT automatically give the app roles access to
-- new tables (found on the first real project, Nov 2026: "permission denied
-- for table recordings"). So the stand-in gives no default access either, and
-- the migrations must grant everything they need explicitly.
grant usage on schema public to service_role;
