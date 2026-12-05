-- Additive schema. No existing CMS tables, policies or users are modified.
-- Apply as one transaction. Only the backend service role can call the API.
create schema stoski_video;
revoke all on schema stoski_video from public, anon, authenticated;
grant usage on schema stoski_video to service_role;

-- Private-video administrators are explicitly enrolled here. The old CMS's
-- owner-management API cannot grant private-video access to a new account.
create table stoski_video.admins (
  user_id uuid primary key references auth.users(id),
  enabled boolean not null default true
);
insert into stoski_video.admins(user_id) select distinct user_id from public.stoski_admins where active and user_id is not null;

create table stoski_video.events (
  id uuid primary key default gen_random_uuid(),
  title text not null check (length(title) between 1 and 160),
  password_hash text not null,
  password_salt text not null,
  version integer not null default 1,
  status text not null default 'active' check (status in ('active','revoked','deleting','deleted')),
  expires_at timestamptz not null default (now() + interval '90 days'),
  created_at timestamptz not null default now()
);
create table stoski_video.sessions (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  event_id uuid not null references stoski_video.events,
  version integer not null,
  expires_at timestamptz not null default (now() + interval '12 hours')
);
create index on stoski_video.sessions(event_id);
create table stoski_video.quota (
  id boolean primary key default true check (id),
  limit_bytes bigint not null default 1000000000000 check (limit_bytes = 1000000000000)
);
insert into stoski_video.quota default values;
create table stoski_video.files (
  id uuid primary key default gen_random_uuid(),
  event_id uuid not null references stoski_video.events,
  object_key text unique not null,
  filename text not null check (length(filename) between 1 and 180),
  content_type text not null check (content_type in ('video/mp4','video/quicktime','video/webm','application/octet-stream')),
  bytes bigint not null check (bytes between 1 and 250000000000),
  part_size integer not null default 33554432 check (part_size = 33554432),
  upload_id text,
  state text not null default 'reserved' check (state in ('reserved','uploading','completing','ready','deleting','deleted')),
  upload_expires_at timestamptz not null default (now() + interval '24 hours'),
  created_at timestamptz not null default now()
);
create index on stoski_video.files(event_id);
create table stoski_video.parts (
  file_id uuid not null references stoski_video.files,
  number integer not null check (number between 1 and 10000),
  etag text not null,
  primary key(file_id,number)
);
create table stoski_video.tickets (
  hash text primary key check (hash ~ '^[0-9a-f]{64}$'),
  session_hash text not null references stoski_video.sessions on delete cascade,
  file_id uuid not null references stoski_video.files,
  mode text not null check (mode in ('inline','attachment')),
  expires_at timestamptz not null default (now() + interval '5 minutes')
);
create index on stoski_video.tickets(session_hash);
create index on stoski_video.tickets(file_id);
create table stoski_video.rate_limits (
  key text primary key,
  window_start timestamptz not null default now(),
  hits integer not null default 1
);
create table stoski_video.audit (
  id bigint generated always as identity primary key,
  at timestamptz not null default now(),
  action text not null,
  event_id uuid,
  file_id uuid,
  actor uuid,
  outcome text not null default 'allowed'
);
create index on stoski_video.audit(at);

-- Even if this schema is accidentally exposed in PostgREST, clients have
-- neither privileges nor a permissive policy. service_role bypasses RLS.
do $$ declare t text; begin
  foreach t in array array['admins','events','sessions','quota','files','parts','tickets','rate_limits','audit'] loop
    execute format('alter table stoski_video.%I enable row level security',t);
    execute format('alter table stoski_video.%I force row level security',t);
    execute format('revoke all on stoski_video.%I from public, anon, authenticated',t);
  end loop;
end $$;
grant select,insert,update,delete on all tables in schema stoski_video to service_role;
grant usage,select on all sequences in schema stoski_video to service_role;

-- Narrow privileged lookup: it does not expose the shared auth tables.
create function stoski_video.admin_allowed(p jsonb, require_mfa boolean default true) returns boolean
language sql stable security definer set search_path = '' as $$
  select coalesce(exists (
    select 1 from stoski_video.admins va
    join public.stoski_admins a on a.user_id=va.user_id
    join auth.users u on u.id=a.user_id
    join auth.sessions s on s.user_id=u.id
    where a.user_id=(p->>'user_id')::uuid and a.active and va.enabled
      and s.id=(p->>'session_id')::uuid
      and (not require_mfa or (p->>'aal'='aal2' and s.aal='aal2'))
      and (s.not_after is null or s.not_after>now())
      and u.deleted_at is null and (u.banned_until is null or u.banned_until<now())
  ), false);
$$;
revoke all on function stoski_video.admin_allowed(jsonb,boolean) from public, anon, authenticated;
grant execute on function stoski_video.admin_allowed(jsonb,boolean) to service_role;

create function stoski_video.dispatch(op text, p jsonb) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare
  e stoski_video.events;
  f stoski_video.files;
  s stoski_video.sessions;
  t stoski_video.tickets;
  result jsonb;
  used bigint;
  cap bigint;
  hits integer;
  actor uuid;
begin
  if op like 'admin_%' then
    if not stoski_video.admin_allowed(p,op<>'admin_candidate') then
      raise exception 'forbidden' using errcode='42501';
    end if;
    actor := (p->>'user_id')::uuid;
  end if;

  if op='consume_challenge' then
    insert into stoski_video.rate_limits(key) values('challenge:'||(p->>'hash')) on conflict do nothing;
    return to_jsonb(found);
  elsif op='rate' then
    -- Atomic shared rate limit, independent of Worker instance/region.
    if length(p->>'key')>160 or (p->>'limit')::integer not between 1 and 1000 then
      raise exception 'invalid_rate';
    end if;
    insert into stoski_video.rate_limits as r(key) values(p->>'key')
    on conflict(key) do update set
      hits=case when r.window_start<=now()-interval '1 minute' then 1 else r.hits+1 end,
      window_start=case when r.window_start<=now()-interval '1 minute' then now() else r.window_start end
    returning r.hits into hits;
    return to_jsonb(hits <= (p->>'limit')::integer);
  elsif op='credentials' then
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid
      and status='active' and expires_at>now();
    if not found then return null; end if;
    return jsonb_build_object('password_hash',e.password_hash,'password_salt',e.password_salt,'version',e.version);
  elsif op='session_create' then
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid for update;
    if e.id is null or e.status<>'active' or e.expires_at<=now() or e.version<>(p->>'version')::int then
      raise exception 'not_found' using errcode='P0002';
    end if;
    insert into stoski_video.sessions(hash,event_id,version,expires_at)
      values(p->>'session_hash',e.id,e.version,least(e.expires_at,now()+interval '12 hours'));
    insert into stoski_video.audit(action,event_id) values('login',e.id);
    return jsonb_build_object('event_id',e.id,'title',e.title,'expires_at',e.expires_at);
  elsif op='logout' then
    delete from stoski_video.sessions where hash=p->>'session_hash';
    return '{}'::jsonb;
  elsif op='login_denied' then
    insert into stoski_video.audit(action,outcome) values('login','denied');
    return '{}'::jsonb;
  elsif op in ('event','ticket','media') then
    select * into s from stoski_video.sessions where hash=p->>'session_hash' and expires_at>now();
    select * into e from stoski_video.events where id=s.event_id
      and version=s.version and status='active' and expires_at>now();
    if e.id is null then raise exception 'not_found' using errcode='P0002'; end if;
    if op='event' then
      if e.id<>(p->>'event_id')::uuid then raise exception 'not_found' using errcode='P0002'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('id',id,'filename',filename,'bytes',bytes)), '[]')
        into result from stoski_video.files where event_id=e.id and state='ready';
      return jsonb_build_object('id',e.id,'title',e.title,'expires_at',e.expires_at,'files',result);
    elsif op='ticket' then
      select * into f from stoski_video.files where id=(p->>'file_id')::uuid and event_id=e.id and state='ready';
      if f.id is null then raise exception 'not_found' using errcode='P0002'; end if;
      insert into stoski_video.tickets(hash,session_hash,file_id,mode,expires_at)
        values(p->>'ticket_hash',s.hash,f.id,p->>'mode',least(now()+interval '5 minutes',e.expires_at,s.expires_at));
      insert into stoski_video.audit(action,event_id,file_id) values('link_issued',e.id,f.id);
      return '{}'::jsonb;
    else
      select * into t from stoski_video.tickets where hash=p->>'ticket_hash'
        and session_hash=s.hash and expires_at>now();
      select * into f from stoski_video.files where id=t.file_id and event_id=e.id and state='ready';
      if f.id is null then raise exception 'not_found' using errcode='P0002'; end if;
      insert into stoski_video.audit(action,event_id,file_id) values(t.mode,e.id,f.id);
      return to_jsonb(f) || jsonb_build_object('mode',t.mode);
    end if;
  elsif op in ('admin_check','admin_candidate') then
    return 'true'::jsonb;
  elsif op='admin_list' then
    select coalesce(jsonb_agg(to_jsonb(x)), '[]') into result from (
      select id,title,status,expires_at from stoski_video.events order by created_at desc limit 200
    ) x;
    select coalesce(sum(bytes),0) into used from stoski_video.files where state<>'deleted';
    return jsonb_build_object('events',result,'allocated_bytes',used,'limit_bytes',1000000000000);
  elsif op='admin_create' then
    insert into stoski_video.events(title,password_hash,password_salt)
      values(p->>'title',p->>'password_hash',p->>'password_salt') returning * into e;
    insert into stoski_video.audit(action,event_id,actor) values('event_created',e.id,actor);
    return jsonb_build_object('id',e.id,'expires_at',e.expires_at);
  elsif op in ('admin_revoke','admin_renew','admin_password') then
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid for update;
    if e.id is null or e.status in ('deleting','deleted') then raise exception 'not_found' using errcode='P0002'; end if;
    if op='admin_revoke' then
      update stoski_video.events set status='revoked',version=version+1 where id=e.id;
    elsif op='admin_renew' then
      -- Renewal is allowed only before expiry; never race the deletion job.
      if e.expires_at<=now() then raise exception 'expired'; end if;
      update stoski_video.events set expires_at=now()+interval '90 days' where id=e.id;
    else
      update stoski_video.events set password_hash=p->>'password_hash',password_salt=p->>'password_salt',version=version+1 where id=e.id;
    end if;
    insert into stoski_video.audit(action,event_id,actor) values(op,e.id,actor);
    return '{}'::jsonb;
  elsif op='admin_reserve' then
    -- Every reservation takes the same lock; bytes remain allocated through
    -- failure, timeout and deletion until R2 removal has been acknowledged.
    select limit_bytes into cap from stoski_video.quota where id=true for update;
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid for update;
    if e.id is null or e.status<>'active' or e.expires_at<=now() then raise exception 'not_found' using errcode='P0002'; end if;
    select coalesce(sum(bytes),0) into used from stoski_video.files where state<>'deleted';
    if (p->>'bytes')::bigint<1 or used+(p->>'bytes')::bigint>cap then raise exception 'quota_exceeded'; end if;
    insert into stoski_video.files(event_id,object_key,filename,content_type,bytes)
      values(e.id,e.id::text||'/'||gen_random_uuid()::text,p->>'filename',p->>'content_type',(p->>'bytes')::bigint) returning * into f;
    insert into stoski_video.audit(action,event_id,file_id,actor) values('upload_reserved',e.id,f.id,actor);
    return to_jsonb(f);
  elsif op in ('admin_upload','admin_attach','admin_part','admin_complete','admin_finalize','admin_abort') then
    select * into f from stoski_video.files where id=(p->>'file_id')::uuid for update;
    if f.id is null or f.state='deleted' then raise exception 'not_found' using errcode='P0002'; end if;
    select * into e from stoski_video.events where id=f.event_id;
    if op<>'admin_abort' and (e.status<>'active' or e.expires_at<=now() or f.upload_expires_at<=now()) then
      raise exception 'not_found' using errcode='P0002';
    end if;
    if op='admin_attach' then
      if f.state<>'reserved' then raise exception 'conflict'; end if;
      update stoski_video.files set upload_id=p->>'upload_id',state='uploading' where id=f.id returning * into f;
    elsif op='admin_part' then
      if f.state<>'uploading' or (p->>'number')::int not between 1 and ceil(f.bytes::numeric/f.part_size)::int then raise exception 'conflict'; end if;
      insert into stoski_video.parts(file_id,number,etag) values(f.id,(p->>'number')::int,p->>'etag')
        on conflict(file_id,number) do update set etag=excluded.etag;
    elsif op='admin_complete' then
      if f.state not in ('uploading','completing') then raise exception 'conflict'; end if;
      select count(*) into used from stoski_video.parts where file_id=f.id;
      if used<>ceil(f.bytes::numeric/f.part_size) then raise exception 'incomplete'; end if;
      update stoski_video.files set state='completing' where id=f.id returning * into f;
    elsif op='admin_finalize' then
      if f.state<>'completing' or (p->>'bytes')::bigint<>f.bytes then raise exception 'size_mismatch'; end if;
      update stoski_video.files set state='ready' where id=f.id returning * into f;
      insert into stoski_video.audit(action,event_id,file_id,actor) values('upload_completed',e.id,f.id,actor);
    elsif op='admin_abort' then
      if f.state='ready' then raise exception 'conflict'; end if;
      update stoski_video.files set state='deleting' where id=f.id returning * into f;
      insert into stoski_video.audit(action,event_id,file_id,actor) values('upload_aborted',e.id,f.id,actor);
    end if;
    select coalesce(jsonb_agg(jsonb_build_object('partNumber',number,'etag',etag) order by number),'[]') into result
      from stoski_video.parts where file_id=f.id;
    return to_jsonb(f)||jsonb_build_object('parts',result);
  elsif op='cleanup_claim' then
    -- Row locks serialize renewal versus expiry. An expired event can no longer
    -- be renewed, and becomes inaccessible before any storage delete starts.
    update stoski_video.events set status='deleting',version=version+1
      where status in ('active','revoked') and expires_at<=now();
    update stoski_video.files file_row set state='deleting' where file_row.state not in ('deleted','deleting') and (
      exists(select 1 from stoski_video.events event_row where event_row.id=file_row.event_id and event_row.status='deleting')
      or (file_row.state<>'ready' and file_row.upload_expires_at<=now())
    );
    delete from stoski_video.tickets where expires_at<=now();
    delete from stoski_video.sessions where expires_at<=now();
    delete from stoski_video.rate_limits where window_start<now()-interval '1 day';
    delete from stoski_video.audit where at<now()-interval '180 days';
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (
      select * from stoski_video.files where state='deleting' and upload_id is not null order by created_at limit 10
    ) x;
    update stoski_video.events event_row set status='deleted' where status='deleting'
      and not exists(select 1 from stoski_video.files file_row where file_row.event_id=event_row.id and file_row.state<>'deleted');
    return result;
  elsif op='cleanup_done' then
    update stoski_video.files set state='deleted' where id=(p->>'file_id')::uuid and state='deleting' returning * into f;
    if found then
      delete from stoski_video.parts where file_id=f.id;
      insert into stoski_video.audit(action,event_id,file_id) values('storage_deleted',f.event_id,f.id);
    end if;
    return '{}'::jsonb;
  elsif op='admin_audit' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (select * from stoski_video.audit order by id desc limit 200) x;
    return result;
  end if;
  raise exception 'unknown_operation';
end $$;
revoke all on function stoski_video.dispatch(text,jsonb) from public,anon,authenticated;
grant execute on function stoski_video.dispatch(text,jsonb) to service_role;

create function public.stoski_video_rpc(op text, p jsonb default '{}'::jsonb) returns jsonb
language sql security invoker set search_path = '' as $$
  select stoski_video.dispatch(op,p);
$$;
revoke all on function public.stoski_video_rpc(text,jsonb) from public,anon,authenticated;
grant execute on function public.stoski_video_rpc(text,jsonb) to service_role;
notify pgrst, 'reload schema';
