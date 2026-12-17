create role anon; create role authenticated; create role service_role bypassrls;
  create schema auth; create schema private;
  create function auth.jwt() returns jsonb language sql as
  $$ select coalesce(nullif(current_setting('request.jwt.claims',true),''),'{}')::jsonb $$;
  create function auth.uid() returns uuid language sql as $$ select (auth.jwt()->>'sub')::uuid $$;
  grant usage on schema auth to anon, authenticated, service_role;
  create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, created_at timestamptz default now(), deleted_at timestamptz, banned_until timestamptz, is_anonymous boolean default false);
  create table auth.sessions(id uuid primary key, user_id uuid, not_after timestamptz);
  create table auth.mfa_factors(user_id uuid, status text);
  create schema storage;
  create table storage.buckets(id text primary key, name text not null, public boolean);
  create table storage.objects(id uuid, name text, bucket_id text);
  create function storage.foldername(text) returns text[] language sql as $$ select string_to_array($1,'/') $$;
  create function storage.extension(text) returns text language sql as $$ select split_part($1,'.',-1) $$;
  alter table storage.objects enable row level security;
  grant usage on schema storage to anon, authenticated, service_role;
  grant select on storage.objects to anon, authenticated;
