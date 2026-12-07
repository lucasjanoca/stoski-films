-- Manual regression probe on the shared project. All fixtures are rolled back.
begin;
do $$
declare a uuid; b uuid; f uuid; h text := md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  ticket text := md5(gen_random_uuid()::text)||md5(gen_random_uuid()::text);
  result jsonb;
begin
  if exists(select 1 from pg_class c join pg_namespace n on n.oid=c.relnamespace
    where n.nspname='stoski_video' and c.relkind='r' and (not c.relrowsecurity or not c.relforcerowsecurity)) then
    raise exception 'RLS not enforced';
  end if;
  if has_schema_privilege('anon','stoski_video','USAGE') or has_schema_privilege('authenticated','stoski_video','USAGE')
    or has_function_privilege('anon','public.stoski_video_rpc(text,jsonb)','EXECUTE')
    or has_function_privilege('authenticated','public.stoski_video_rpc(text,jsonb)','EXECUTE') then
    raise exception 'client privileges exposed';
  end if;
  insert into stoski_video.events(title,password_hash,password_salt,status,expires_at) values('rollback security probe A',repeat('0',64),'test','active',now()+interval '90 days') returning id into a;
  insert into stoski_video.events(title,password_hash,password_salt,status,expires_at) values('rollback security probe B',repeat('0',64),'test','active',now()+interval '90 days') returning id into b;
  insert into stoski_video.files(event_id,object_key,filename,content_type,bytes,state)
    values(b,gen_random_uuid()::text,'synthetic.mp4','video/mp4',1,'ready') returning id into f;
  set local role service_role;
  perform public.stoski_video_rpc('session_create',jsonb_build_object('event_id',a,'version',1,'session_hash',h));
  result:=public.stoski_video_rpc('event',jsonb_build_object('event_id',a,'session_hash',h));
  if result->>'id'<>a::text then raise exception 'own event inaccessible'; end if;
  begin
    perform public.stoski_video_rpc('event',jsonb_build_object('event_id',b,'session_hash',h));
    raise exception 'cross event accepted';
  exception when no_data_found then null; end;
  begin
    perform public.stoski_video_rpc('ticket',jsonb_build_object('file_id',f,'session_hash',h,'ticket_hash',ticket,'mode','attachment'));
    raise exception 'cross file accepted';
  exception when no_data_found then null; end;
  update stoski_video.files set event_id=a where id=f;
  perform public.stoski_video_rpc('ticket',jsonb_build_object('file_id',f,'session_hash',h,'ticket_hash',ticket,'mode','attachment'));
  update stoski_video.tickets set expires_at=now()-interval '1 second' where hash=ticket;
  begin
    perform public.stoski_video_rpc('media',jsonb_build_object('session_hash',h,'ticket_hash',ticket));
    raise exception 'expired ticket accepted';
  exception when no_data_found then null; end;
  update stoski_video.events set version=version+1 where id=a;
  begin
    perform public.stoski_video_rpc('event',jsonb_build_object('event_id',a,'session_hash',h));
    raise exception 'revoked session accepted';
  exception when no_data_found then null; end;
  reset role;
end $$;
select 'PASS: RLS, client privileges, own event, cross event/file, expired ticket, session revocation; fixtures rolled back' as security_probe;
rollback;
