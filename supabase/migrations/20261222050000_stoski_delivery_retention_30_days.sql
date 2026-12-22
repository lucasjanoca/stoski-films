-- Política definitiva: vencido o acesso, os arquivos ficam privados por mais 30 dias corridos e só então são excluídos.
-- Compatível com o Worker c31eea47 (as funções que ele chama mantêm nome, parâmetros e retorno).
-- Datas em UTC; 1 dia = 24 horas.

alter table public.stoski_delivery_quota add column if not exists retention_days integer not null default 30
  check (retention_days between 30 and 365); -- o mínimo de 30 impede encurtar a retenção por engano

alter table public.stoski_delivery_events
  add column if not exists created_at timestamptz,
  add column if not exists purge_reason text check (purge_reason in ('expired','manual')),
  add column if not exists purge_attempts integer not null default 0,
  add column if not exists purge_lease uuid,
  add column if not exists purge_lease_until timestamptz,
  add column if not exists purge_next_at timestamptz,
  add column if not exists purge_error text,
  add column if not exists purged_at timestamptz,
  add column if not exists purged_files integer,
  add column if not exists purged_bytes bigint;
update public.stoski_delivery_events e set created_at = coalesce(
  (select min(a.occurred_at) from public.stoski_delivery_audit a where a.event_id=e.id and a.action='event_created'),
  least(now(), e.expires_at - interval '90 days')) where created_at is null;
alter table public.stoski_delivery_events alter column created_at set default now(), alter column created_at set not null;
alter table public.stoski_delivery_audit add column if not exists details jsonb;

create or replace function public.stoski_delivery_purge_at(expires timestamptz)
 returns timestamptz language sql stable set search_path to ''
as $function$ select expires + make_interval(hours => 24 * (select retention_days from public.stoski_delivery_quota where singleton)); $function$;

-- Trava no banco: vale para o Worker, para SQL manual e para qualquer versão futura.
create or replace function public.stoski_delivery_mark_closed()
 returns trigger language plpgsql set search_path to ''
as $function$
begin
  if old.deleting and (not new.deleting or new.expires_at is distinct from old.expires_at) then
    raise sqlstate 'PT409' using message = 'A exclusão desta entrega já começou.';
  end if;
  if new.deleting and not old.deleting then
    new.purge_reason := coalesce(new.purge_reason, 'manual');
    if new.purge_reason = 'expired' and public.stoski_delivery_purge_at(new.expires_at) > now() then
      raise sqlstate 'PT409' using message = 'A retenção desta entrega ainda não terminou.';
    end if;
    new.closed_at := now();
  end if;
  return new;
end;
$function$;
drop trigger if exists stoski_delivery_mark_closed on public.stoski_delivery_events;
create trigger stoski_delivery_mark_closed before update on public.stoski_delivery_events
  for each row execute function public.stoski_delivery_mark_closed();

-- Vencido o acesso NÃO basta: só entra quem completou a retenção. A condição externa é reavaliada
-- com a linha travada, então uma reativação simultânea vence ou é recusada, nunca as duas coisas.
create or replace function public.stoski_delivery_claim_expired()
 returns void language sql set search_path to ''
as $function$
  with claimed as (
    update public.stoski_delivery_events set deleting=true, purge_reason='expired'
    where id in (select id from public.stoski_delivery_events
      where not deleting and public.stoski_delivery_purge_at(expires_at) <= now()
      order by expires_at limit 20 for update skip locked)
      and not deleting and public.stoski_delivery_purge_at(expires_at) <= now()
    returning id)
  insert into public.stoski_delivery_audit(event_id,action) select id,'purge_started' from claimed;
$function$;

-- Arquivos avulsos: excluídos pelo painel ou envios abandonados de entregas que continuam existindo.
create or replace function public.stoski_delivery_loose_files()
 returns setof public.stoski_delivery_files language sql set search_path to ''
as $function$
  select f.* from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id=f.event_id
  where not e.deleting and (f.state='deleting'
    or (f.state in ('reserved','uploading','completing') and f.expires_at < now()-interval '15 minutes'))
  order by random() limit 8;
$function$;

-- Reserva UMA entrega para exclusão. A reserva expira em 10 minutos: se a rotina cair no meio, outra execução retoma.
create or replace function public.stoski_delivery_purge_next()
 returns jsonb language plpgsql set search_path to ''
as $function$
declare
  ev public.stoski_delivery_events;
  folder text;
begin
  select * into ev from public.stoski_delivery_events
    where deleting and purged_at is null
      and (purge_lease_until is null or purge_lease_until < now())
      and (purge_next_at is null or purge_next_at <= now())
      and (purge_reason is distinct from 'expired' or public.stoski_delivery_purge_at(expires_at) <= now())
    order by purge_next_at nulls first, closed_at limit 1 for update skip locked;
  if not found then return null; end if;
  update public.stoski_delivery_events set purge_lease=gen_random_uuid(), purge_lease_until=now()+interval '10 minutes',
    purge_attempts=purge_attempts+1 where id=ev.id returning * into ev;
  folder := 'delivery/v1/' || ev.id::text || '/';
  return jsonb_build_object('event', ev.id, 'lease', ev.purge_lease, 'prefix', folder,
    'uploads', (select coalesce(jsonb_agg(jsonb_build_object('key',object_key,'uploadId',upload_id)),'[]') from public.stoski_delivery_files where event_id=ev.id and upload_id is not null),
    'extra', (select coalesce(jsonb_agg(object_key),'[]') from public.stoski_delivery_files where event_id=ev.id and not starts_with(object_key, folder)),
    'keep', (select coalesce(jsonb_agg(object_key),'[]') from public.stoski_delivery_files where event_id<>ev.id and starts_with(object_key, folder)));
end;
$function$;

-- Só é chamada depois que o Worker confirmou a pasta vazia no R2. Repetir não tem efeito.
create or replace function public.stoski_delivery_purge_done(event uuid, lease uuid, objects integer)
 returns boolean language plpgsql set search_path to ''
as $function$
declare
  ev public.stoski_delivery_events;
  total integer;
  size bigint;
begin
  select * into ev from public.stoski_delivery_events e where e.id=event and e.deleting and e.purged_at is null and e.purge_lease=lease for update;
  if not found then return false; end if;
  select count(*), coalesce(sum(bytes),0) into total, size from public.stoski_delivery_files f where f.event_id=event;
  delete from public.stoski_delivery_files f where f.event_id=event;
  delete from public.stoski_delivery_links l where l.event_id=event; -- as sessões saem junto
  delete from public.stoski_delivery_films f where f.event_id=event;
  update public.stoski_delivery_events e set purged_at=now(), purged_files=total, purged_bytes=size,
    purge_error=null, purge_lease=null, purge_lease_until=null, purge_next_at=null where e.id=event;
  insert into public.stoski_delivery_audit(event_id,action,details) values (event,'files_purged',
    jsonb_build_object('files',total,'bytes',size,'objects',objects,'attempts',ev.purge_attempts,'reason',ev.purge_reason));
  return true;
end;
$function$;

-- Nova tentativa em 50 min, 100 min… até 5 h entre tentativas; nunca desiste.
create or replace function public.stoski_delivery_purge_failed(event uuid, lease uuid, reason text)
 returns boolean language plpgsql set search_path to ''
as $function$
declare tries integer;
begin
  update public.stoski_delivery_events e set purge_error=left(coalesce(nullif(reason,''),'unknown'),200), purge_lease=null, purge_lease_until=null,
    purge_next_at=now()+interval '50 minutes'*least(greatest(e.purge_attempts,1),6)
    where e.id=event and e.deleting and e.purged_at is null and e.purge_lease=lease returning purge_attempts into tries;
  if not found then return false; end if;
  insert into public.stoski_delivery_audit(event_id,action,details) values (event,'purge_failed',jsonb_build_object('attempt',tries,'error',left(reason,200)));
  return true;
end;
$function$;

-- Objetos no R2 sem registro. Só devolve os de entregas que existem no banco: se o banco for
-- perdido ou restaurado pela metade, nenhum vídeo é apagado por engano.
create or replace function public.stoski_delivery_orphans(keys text[])
 returns setof text language sql stable set search_path to ''
as $function$
  select k from unnest(keys) k
  where not exists (select from public.stoski_delivery_files f where f.object_key=k)
    and exists (select from public.stoski_delivery_events e where starts_with(k, 'delivery/v1/' || e.id::text || '/'));
$function$;

create or replace function public.stoski_delivery_overview()
 returns jsonb language sql stable set search_path to ''
as $function$
  select coalesce(jsonb_agg(to_jsonb(r) - 'ord' order by r.ord, r.expires_at),'[]') from (
    select e.id, e.title, e.client_id, c.name client_name, coalesce(c.email,'') client_email, e.deleting, e.warned_at,
      e.created_at, e.expires_at, public.stoski_delivery_purge_at(e.expires_at) purge_at, e.closed_at, e.purge_reason,
      e.purge_attempts, e.purge_next_at, e.purge_error, e.purged_at, e.purged_files, e.purged_bytes,
      case when e.purged_at is not null then 'purged' when e.deleting and (e.purge_error is not null or e.purge_attempts>=3) then 'purge_failed'
        when e.deleting then 'purging' when e.expires_at<=now() then 'retention' else 'available' end status,
      case when e.purged_at is not null then 3 when e.deleting then 0 else 1 end ord,
      (select count(*) from public.stoski_delivery_files f where f.event_id=e.id and f.state='ready') file_count,
      (select coalesce(sum(f.bytes),0) from public.stoski_delivery_files f where f.event_id=e.id) total_bytes,
      (select count(*) from public.stoski_delivery_links l where l.event_id=e.id and l.revoked_at is null and l.expires_at>now() and e.expires_at>now() and not e.deleting) active_links
    from public.stoski_delivery_events e join public.stoski_delivery_clients c on c.id=e.client_id
    where e.purged_at is null or e.purged_at > now()-interval '365 days'
    limit 1000) r;
$function$;

-- Metadados (nome e e-mail): mesma rotina, ainda DESLIGADA; quando ligada, exige exclusão confirmada dos arquivos.
create or replace function public.stoski_delivery_cleanup_metadata()
 returns void language plpgsql set search_path to ''
as $function$
declare
  grace integer;
  closed uuid[];
  owners uuid[];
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

  select metadata_grace_days into grace from public.stoski_delivery_quota where singleton;
  if grace is null then return; end if;
  select array_agg(id), array_agg(client_id) into closed, owners from (
    select e.id, e.client_id from public.stoski_delivery_events e
    where e.deleting and e.purged_at <= now() - make_interval(hours => 24*grace)
      and not exists (select from public.stoski_delivery_files f where f.event_id=e.id)
    order by e.purged_at limit 20 for update of e skip locked) ready;
  if closed is null then return; end if;
  update public.stoski_delivery_audit set event_id=null where event_id = any(closed);
  delete from public.stoski_delivery_links where event_id = any(closed);
  delete from public.stoski_delivery_films where event_id = any(closed);
  delete from public.stoski_delivery_events where id = any(closed);
  delete from public.stoski_delivery_clients c where c.id = any(owners)
    and not exists (select from public.stoski_delivery_events e where e.client_id=c.id);
end;
$function$;

do $$ declare f text; begin
  foreach f in array array['stoski_delivery_purge_at(timestamptz)','stoski_delivery_mark_closed()','stoski_delivery_claim_expired()','stoski_delivery_loose_files()',
    'stoski_delivery_purge_next()','stoski_delivery_purge_done(uuid,uuid,integer)','stoski_delivery_purge_failed(uuid,uuid,text)','stoski_delivery_orphans(text[])',
    'stoski_delivery_overview()','stoski_delivery_cleanup_metadata()'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
