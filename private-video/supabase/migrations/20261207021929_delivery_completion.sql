-- Additive delivery controls; existing public CMS is untouched.
create table stoski_video.clients(id uuid primary key default gen_random_uuid(), name text not null check(length(name) between 1 and 160));
alter table stoski_video.events add column client_id uuid references stoski_video.clients;
alter table stoski_video.events add column released_at timestamptz;
alter table stoski_video.events alter column expires_at drop not null;
alter table stoski_video.events alter column expires_at drop default;
alter table stoski_video.events drop constraint events_status_check;
alter table stoski_video.events add constraint events_status_check check(status in ('draft','active','revoked','deleting','deleted'));
alter table stoski_video.events alter column status set default 'draft';
-- Preserve previously published retention periods.
update stoski_video.events set released_at=created_at where status<>'draft';
create index on stoski_video.events(client_id);
create table stoski_video.part_intents(file_id uuid references stoski_video.files,number integer not null,md5 text not null,primary key(file_id,number));
create table stoski_video.zip_tickets(hash text primary key check(hash ~ '^[0-9a-f]{64}$'),session_hash text not null references stoski_video.sessions on delete cascade,file_ids jsonb not null,expires_at timestamptz not null);
create index on stoski_video.zip_tickets(session_hash);
create table stoski_video.download_budgets(event_id uuid references stoski_video.events,day date not null default current_date,bytes bigint not null,primary key(event_id,day));
do $$ declare t text; begin
  foreach t in array array['clients','part_intents','zip_tickets','download_budgets'] loop
    execute format('alter table stoski_video.%I enable row level security',t);
    execute format('alter table stoski_video.%I force row level security',t);
    execute format('revoke all on stoski_video.%I from public,anon,authenticated',t);
    execute format('grant select,insert,update,delete on stoski_video.%I to service_role',t);
  end loop;
end $$;
create function stoski_video.download_budget(event uuid, amount bigint) returns void
language plpgsql security invoker set search_path='' as $$
declare total bigint;
begin
  insert into stoski_video.download_budgets as b(event_id,bytes) values(event,amount)
    on conflict(event_id,day) do update set bytes=b.bytes+excluded.bytes returning bytes into total;
  if total>2000000000000 then raise exception 'download_budget_exceeded'; end if;
end $$;
revoke all on function stoski_video.download_budget(uuid,bigint) from public,anon,authenticated;
grant execute on function stoski_video.download_budget(uuid,bigint) to service_role;
create or replace function stoski_video.dispatch(op text, p jsonb) returns jsonb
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
    if e.id is null or e.status<>'active' or e.expires_at is null or e.expires_at<=now() or e.version<>(p->>'version')::int then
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
  elsif op in ('event','ticket','media','zip_ticket','zip_media') then
    select * into s from stoski_video.sessions where hash=p->>'session_hash' and expires_at>now();
    select * into e from stoski_video.events where id=s.event_id
      and version=s.version and status='active' and expires_at>now();
    if e.id is null then raise exception 'not_found' using errcode='P0002'; end if;
    if op in ('zip_ticket','zip_media') then
      if op='zip_ticket' then
        if e.id<>(p->>'event_id')::uuid then raise exception 'not_found' using errcode='P0002'; end if;
        select coalesce(jsonb_agg(id),'[]') into result from stoski_video.files where event_id=e.id and state='ready';
        if jsonb_array_length(result)=0 or jsonb_array_length(result)>2000 then raise exception 'incomplete'; end if;
        insert into stoski_video.zip_tickets(hash,session_hash,file_ids,expires_at)
          values(p->>'ticket_hash',s.hash,result,least(now()+interval '5 minutes',e.expires_at,s.expires_at));
        insert into stoski_video.audit(action,event_id) values('zip_link_issued',e.id);
        return '{}'::jsonb;
      end if;
      select file_ids into result from stoski_video.zip_tickets where hash=p->>'ticket_hash' and session_hash=s.hash and (expires_at>now() or coalesce((p->>'continuation')::boolean,false));
      if result is null or exists(select 1 from jsonb_array_elements_text(result) j(id)
        where not exists(select 1 from stoski_video.files entry where entry.id=j.id::uuid and entry.event_id=e.id and entry.state='ready')) then
        raise exception 'not_found' using errcode='P0002';
      end if;
      if coalesce((p->>'start')::boolean,false) then
        select sum(bytes) into used from stoski_video.files where id in (select value::uuid from jsonb_array_elements_text(result));
        perform stoski_video.download_budget(e.id,used);
        insert into stoski_video.audit(action,event_id) values('zip_started',e.id);
      end if;
      select jsonb_agg(to_jsonb(entry) order by entry.id) into result from stoski_video.files entry where id in (select value::uuid from jsonb_array_elements_text(result));
      return jsonb_build_object('event_id',e.id,'files',result);
    elsif op='event' then
      if e.id<>(p->>'event_id')::uuid then raise exception 'not_found' using errcode='P0002'; end if;
      select coalesce(jsonb_agg(jsonb_build_object('id',id,'filename',filename,'bytes',bytes,'content_type',content_type)), '[]')
        into result from stoski_video.files where event_id=e.id and state='ready';
      return jsonb_build_object('id',e.id,'title',e.title,'expires_at',e.expires_at,'files',result);
    elsif op='ticket' then
      select * into f from stoski_video.files where id=(p->>'file_id')::uuid and event_id=e.id and state='ready';
      if f.id is null then raise exception 'not_found' using errcode='P0002'; end if;
      if p->>'mode'='attachment' then perform stoski_video.download_budget(e.id,f.bytes); end if;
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
      select id,title,status,expires_at,released_at,client_id,(select name from stoski_video.clients c where c.id=events.client_id) as client_name from stoski_video.events order by created_at desc limit 200
    ) x;
    select coalesce(sum(bytes),0) into used from stoski_video.files where state<>'deleted';
    return jsonb_build_object('events',result,'allocated_bytes',used,'limit_bytes',1000000000000,'clients',(select coalesce(jsonb_agg(to_jsonb(c) order by c.name),'[]') from stoski_video.clients c));
  elsif op='admin_create' then
    insert into stoski_video.events(title,password_hash,password_salt,client_id)
      values(p->>'title',p->>'password_hash',p->>'password_salt',(p->>'client_id')::uuid) returning * into e;
    insert into stoski_video.audit(action,event_id,actor) values('event_created',e.id,actor);
    return jsonb_build_object('id',e.id,'expires_at',e.expires_at);
  elsif op='admin_client' then
    insert into stoski_video.clients(name) values(p->>'name') returning to_jsonb(clients) into result;
    insert into stoski_video.audit(action,actor) values('client_created',actor);
    return result;
  elsif op='admin_publish' then
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid for update;
    if e.id is null or e.status<>'draft' then raise exception 'conflict'; end if;
    if not exists(select 1 from stoski_video.files where event_id=e.id and state='ready') then raise exception 'incomplete'; end if;
    update stoski_video.events set status='active',released_at=now(),expires_at=now()+interval '90 days' where id=e.id;
    insert into stoski_video.audit(action,event_id,actor) values('event_released',e.id,actor);
    return '{}'::jsonb;
  elsif op='admin_files' then
    select coalesce(jsonb_agg(jsonb_build_object('id',id,'filename',filename,'bytes',bytes,'state',state) order by created_at),'[]') into result
      from stoski_video.files where event_id=(p->>'event_id')::uuid and state<>'deleted';
    return result;
  elsif op='admin_delete' then
    select * into f from stoski_video.files where id=(p->>'file_id')::uuid for update;
    if f.id is null then raise exception 'not_found' using errcode='P0002'; end if;
    if f.state='deleted' then return to_jsonb(f); end if;
    update stoski_video.files set state='deleting' where id=f.id returning * into f;
    insert into stoski_video.audit(action,event_id,file_id,actor) values('file_delete_requested',f.event_id,f.id,actor);
    return to_jsonb(f);
  elsif op='admin_sign_part' then
    select * into f from stoski_video.files where id=(p->>'file_id')::uuid for update;
    select * into e from stoski_video.events where id=f.event_id;
    if f.id is null or f.state<>'uploading' or f.upload_expires_at<=now() or e.status not in ('draft','active') or e.expires_at<=now() then raise exception 'not_found' using errcode='P0002'; end if;
    if (p->>'number')::int not between 1 and ceil(f.bytes::numeric/f.part_size)::int or p->>'md5' !~ '^[A-Za-z0-9+/]{22}==$' then raise exception 'conflict'; end if;
    insert into stoski_video.part_intents(file_id,number,md5) values(f.id,(p->>'number')::int,p->>'md5') on conflict do nothing;
    if not exists(select 1 from stoski_video.part_intents where file_id=f.id and number=(p->>'number')::int and md5=p->>'md5') then raise exception 'conflict'; end if;
    return to_jsonb(f);
  elsif op in ('admin_revoke','admin_renew','admin_password') then
    select * into e from stoski_video.events where id=(p->>'event_id')::uuid for update;
    if e.id is null or e.status in ('deleting','deleted') then raise exception 'not_found' using errcode='P0002'; end if;
    if op='admin_revoke' then
      update stoski_video.events set status='revoked',version=version+1 where id=e.id;
    elsif op='admin_renew' then
      -- Renewal is allowed only before expiry; never race the deletion job.
      if e.expires_at is null or e.expires_at<=now() then raise exception 'expired'; end if;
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
    if e.id is null or e.status not in ('draft','active') or e.expires_at<=now() then raise exception 'not_found' using errcode='P0002'; end if;
    select coalesce(sum(bytes),0) into used from stoski_video.files where state<>'deleted';
    if (p->>'bytes')::bigint not between 1 and 40000000000 or used+(p->>'bytes')::bigint>cap then raise exception 'quota_exceeded'; end if;
    insert into stoski_video.files(event_id,object_key,filename,content_type,bytes)
      values(e.id,e.id::text||'/'||gen_random_uuid()::text,p->>'filename',p->>'content_type',(p->>'bytes')::bigint) returning * into f;
    insert into stoski_video.audit(action,event_id,file_id,actor) values('upload_reserved',e.id,f.id,actor);
    return to_jsonb(f);
  elsif op in ('admin_upload','admin_attach','admin_part','admin_complete','admin_finalize','admin_abort') then
    select * into f from stoski_video.files where id=(p->>'file_id')::uuid for update;
    if f.id is null or f.state='deleted' then raise exception 'not_found' using errcode='P0002'; end if;
    select * into e from stoski_video.events where id=f.event_id;
    if op<>'admin_abort' and (e.status not in ('draft','active') or e.expires_at<=now() or f.upload_expires_at<=now()) then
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
    delete from stoski_video.zip_tickets where expires_at<=now();
    delete from stoski_video.download_budgets where day<current_date-2;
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
      delete from stoski_video.part_intents where file_id=f.id;
      insert into stoski_video.audit(action,event_id,file_id) values('storage_deleted',f.event_id,f.id);
    end if;
    return '{}'::jsonb;
  elsif op='cleanup_failed' then
    insert into stoski_video.audit(action,file_id,outcome) values('storage_cleanup',(p->>'file_id')::uuid,'retry');
    return '{}'::jsonb;
  elsif op='admin_audit' then
    select coalesce(jsonb_agg(to_jsonb(x)),'[]') into result from (select * from stoski_video.audit order by id desc limit 200) x;
    return result;
  end if;
  raise exception 'unknown_operation';
end $$;

notify pgrst, 'reload schema';
