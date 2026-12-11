create table public.stoski_delivery_clients (
  id uuid primary key default gen_random_uuid(),
  name text not null check (length(name) between 1 and 200),
  email text
);
create table public.stoski_delivery_events (
  id uuid primary key default gen_random_uuid(),
  client_id uuid not null references public.stoski_delivery_clients,
  title text not null check (length(title) between 1 and 200),
  expires_at timestamptz not null default now() + interval '90 days',
  deleting boolean not null default false,
  warned_at timestamptz
);
create table public.stoski_delivery_films (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.stoski_delivery_events,
  title text not null check (length(title) between 1 and 200),
  unique (id,event_id)
);
create table public.stoski_delivery_files (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.stoski_delivery_events,
  film_id uuid not null,
  foreign key (film_id,event_id) references public.stoski_delivery_films(id,event_id),
  kind text not null check (kind in ('web','original')),
  name text not null check (length(name) between 1 and 200),
  mime text not null check (mime in ('video/mp4','video/webm','video/quicktime','application/octet-stream')),
  object_key text not null unique,
  bytes bigint not null check (bytes between 1 and 50000000000),
  state text not null default 'reserved' check (state in ('reserved','uploading','completing','ready','deleting')),
  upload_id text,
  expires_at timestamptz not null default now() + interval '24 hours',
  unique (film_id,kind)
);
create table public.stoski_delivery_links (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references public.stoski_delivery_events,
  token_hash text not null unique check (token_hash ~ '^[a-f0-9]{64}$'),
  pin_hash text check (pin_hash ~ '^[a-f0-9]{64}$'),
  failures integer not null default 0,
  expires_at timestamptz not null,
  revoked_at timestamptz
);
create table public.stoski_delivery_sessions (
  token_hash text primary key check (token_hash ~ '^[a-f0-9]{64}$'),
  link_id uuid not null references public.stoski_delivery_links on delete cascade,
  verified boolean not null,
  expires_at timestamptz not null
);
create table public.stoski_delivery_audit (
  id bigint generated always as identity primary key,
  event_id uuid references public.stoski_delivery_events,
  action text not null,
  occurred_at timestamptz not null default now()
);
create table public.stoski_delivery_quota (
  singleton boolean primary key default true check (singleton),
  max_bytes bigint not null check (max_bytes between 0 and 1000000000000),
  epoch bigint not null default 0
);
-- Operator must explicitly set a budget in the test environment.
insert into public.stoski_delivery_quota(max_bytes) values (0);
create table public.stoski_delivery_rate (
  fingerprint text not null,
  bucket bigint not null,
  hits integer not null default 1,
  primary key (fingerprint,bucket)
);

do $$
declare relation record;
begin
  for relation in select tablename from pg_tables where schemaname='public'
    and tablename like 'stoski\_delivery\_%'
  loop
    execute format('alter table public.%I enable row level security', relation.tablename);
    execute format('revoke all on public.%I from public, anon, authenticated', relation.tablename);
    execute format('grant select, insert, update, delete on public.%I to service_role', relation.tablename);
  end loop;
end;
$$;
grant usage on sequence public.stoski_delivery_audit_id_seq to service_role;
create index on public.stoski_delivery_files (event_id,state);
create index on public.stoski_delivery_files (state,expires_at);
create index on public.stoski_delivery_sessions (expires_at);
create index on public.stoski_delivery_events (expires_at) where not deleting;
create index on public.stoski_delivery_rate (bucket);

create function public.stoski_delivery_reserve(
  event uuid, film uuid, label text, file_kind text, file_name text,
  file_mime text, file_bytes bigint
) returns public.stoski_delivery_files language plpgsql set search_path = ''
as $$
declare
  capacity bigint;
  file_id uuid := gen_random_uuid();
  result public.stoski_delivery_files;
begin
  update public.stoski_delivery_quota set epoch = epoch + 1 returning max_bytes into strict capacity;
  perform 1 from public.stoski_delivery_events
    where id=event and not deleting and expires_at > now() for update;
  if not found then raise sqlstate 'PT404'; end if;
  if file_bytes not between 1 and 50000000000 then raise sqlstate 'PT400'; end if;
  if file_bytes + (select coalesce(sum(bytes),0) from public.stoski_delivery_files) > capacity then
    raise sqlstate 'PT413';
  end if;
  if film is not null and not exists (
    select from public.stoski_delivery_films where id=film and event_id=event
  ) then raise sqlstate 'PT404'; end if;
  if film is null then
    insert into public.stoski_delivery_films(event_id,title) values(event,label) returning id into film;
  end if;
  insert into public.stoski_delivery_files(id,event_id,film_id,kind,name,mime,object_key,bytes)
  values(file_id,event,film,file_kind,file_name,file_mime,'delivery/v1/' || event::text || '/' || file_id::text,file_bytes)
  returning * into result;
  return result;
end;
$$;

create function public.stoski_delivery_attempt(key text)
returns boolean language sql set search_path = ''
as $$
  insert into public.stoski_delivery_rate(fingerprint,bucket)
  values (key, floor(extract(epoch from now()) / 60)::bigint)
  on conflict(fingerprint,bucket) do update
    set hits = least(public.stoski_delivery_rate.hits + 1, 41)
  returning hits <= 40;
$$;

create function public.stoski_delivery_verify(session_hash text, candidate text)
returns boolean language plpgsql set search_path = ''
as $$
declare link public.stoski_delivery_links;
begin
  select l.* into link from public.stoski_delivery_links l
    join public.stoski_delivery_sessions s on s.link_id=l.id
    join public.stoski_delivery_events e on e.id=l.event_id
    where s.token_hash=session_hash and not s.verified and s.expires_at>now()
      and l.revoked_at is null and l.expires_at>now() and e.expires_at>now() and not e.deleting
    for update of l;
  if not found or link.failures >= 5 then return false; end if;
  if link.pin_hash is distinct from candidate then
    update public.stoski_delivery_links set failures=failures+1 where id=link.id;
    return false;
  end if;
  update public.stoski_delivery_sessions set verified=true, expires_at=now()+interval '8 hours'
    where token_hash=session_hash;
  return true;
end;
$$;

create function public.stoski_delivery_admin()
returns text language sql stable security definer set search_path = ''
as $$
  select a.role from public.stoski_admins a
    join auth.users u on u.id=a.user_id
    join auth.sessions s on s.user_id=a.user_id and s.id::text=auth.jwt()->>'session_id'
    where a.user_id=auth.uid() and a.active and u.email_confirmed_at is not null
      and auth.jwt()->>'aal'='aal2'
      and exists (select from auth.mfa_factors f where f.user_id=a.user_id and f.status='verified')
    limit 1;
$$;

revoke all on function public.stoski_delivery_reserve(uuid,uuid,text,text,text,text,bigint),
  public.stoski_delivery_attempt(text), public.stoski_delivery_verify(text,text),
  public.stoski_delivery_admin() from public, anon, authenticated;
grant execute on function public.stoski_delivery_reserve(uuid,uuid,text,text,text,text,bigint),
  public.stoski_delivery_attempt(text), public.stoski_delivery_verify(text,text) to service_role;
grant execute on function public.stoski_delivery_admin() to authenticated;

create function public.stoski_delivery_new_event(customer text, event_title text, address text)
returns public.stoski_delivery_events language plpgsql set search_path = ''
as $$
declare
  client uuid;
  result public.stoski_delivery_events;
begin
  insert into public.stoski_delivery_clients(name,email) values(customer,address) returning id into client;
  insert into public.stoski_delivery_events(client_id,title) values(client,event_title) returning * into result;
  return result;
end;
$$;

create function public.stoski_delivery_storage()
returns jsonb language sql stable set search_path = ''
as $$
  select jsonb_build_object(
    'limitBytes', q.max_bytes,
    'committedBytes', coalesce(sum(f.bytes) filter (where f.state='ready'),0),
    'reservedBytes', coalesce(sum(f.bytes) filter (where f.state<>'ready'),0)
  )
  from public.stoski_delivery_quota q left join public.stoski_delivery_files f on true
  group by q.max_bytes;
$$;

create function public.stoski_delivery_cleanup_files()
returns setof public.stoski_delivery_files language sql set search_path = ''
as $$
  select f.* from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id=f.event_id
  where f.state='deleting'
    or (f.state='ready' and e.deleting)
    or (f.state in ('reserved','uploading','completing') and f.expires_at < now()-interval '15 minutes')
  order by f.expires_at
  limit 10;
$$;

create function public.stoski_delivery_cleanup_metadata()
returns void language plpgsql set search_path = ''
as $$
begin
  delete from public.stoski_delivery_sessions where token_hash in
    (select token_hash from public.stoski_delivery_sessions where expires_at <= now() limit 500);
  delete from public.stoski_delivery_rate where (fingerprint,bucket) in
    (select fingerprint,bucket from public.stoski_delivery_rate
      where bucket < floor(extract(epoch from now()) / 60)::bigint - 60 limit 500);
  delete from public.stoski_delivery_audit where id in
    (select id from public.stoski_delivery_audit where occurred_at < now()-interval '90 days' limit 500);
  delete from public.stoski_delivery_links where id in
    (select id from public.stoski_delivery_links where expires_at < now()-interval '30 days' limit 500);
end;
$$;

revoke all on function public.stoski_delivery_new_event(text,text,text), public.stoski_delivery_storage(),
  public.stoski_delivery_cleanup_files(), public.stoski_delivery_cleanup_metadata() from public, anon, authenticated;
grant execute on function public.stoski_delivery_new_event(text,text,text), public.stoski_delivery_storage(),
  public.stoski_delivery_cleanup_files(), public.stoski_delivery_cleanup_metadata() to service_role;

create function public.stoski_delivery_claim_expired()
returns void language sql set search_path = ''
as $$
  update public.stoski_delivery_events set deleting=true
  where id in (select id from public.stoski_delivery_events
    where expires_at<=now() and not deleting order by expires_at limit 20)
    and expires_at<=now() and not deleting;
$$;

create function public.stoski_delivery_warnings()
returns table (id uuid, title text, expires_at timestamptz, email text)
language sql stable set search_path = ''
as $$
  select e.id, e.title, e.expires_at, c.email
  from public.stoski_delivery_events e join public.stoski_delivery_clients c on c.id=e.client_id
  where not e.deleting and e.warned_at is null and c.email is not null
    and e.expires_at>now() and e.expires_at<=now()+interval '7 days'
  order by e.expires_at limit 5;
$$;
revoke all on function public.stoski_delivery_claim_expired(), public.stoski_delivery_warnings()
  from public, anon, authenticated;
grant execute on function public.stoski_delivery_claim_expired(), public.stoski_delivery_warnings()
  to service_role;
