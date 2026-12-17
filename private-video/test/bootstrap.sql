-- Local test database ONLY. This fixture never runs on the shared Supabase.
do $$ begin
 if current_database()<>'stoski_video_test' then raise exception 'test_database_required'; end if;
 if not exists(select 1 from pg_roles where rolname='anon') then create role anon; end if;
 if not exists(select 1 from pg_roles where rolname='authenticated') then create role authenticated; end if;
 if not exists(select 1 from pg_roles where rolname='service_role') then create role service_role bypassrls; end if;
end $$;
create schema if not exists auth;
create table if not exists auth.users(id uuid primary key,deleted_at timestamptz,banned_until timestamptz);
create table if not exists auth.sessions(id uuid primary key,user_id uuid,aal text,not_after timestamptz);
create table if not exists public.stoski_admins(id uuid primary key default gen_random_uuid(),user_id uuid,active boolean);
