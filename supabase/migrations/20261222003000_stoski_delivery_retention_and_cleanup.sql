-- PROPOSTA. APLICADA SOMENTE EM HOMOLOGAÇÃO em 21/12/2026 (horário de Brasília).
-- PRODUÇÃO: aguardando autorização. Não apaga nada ao ser aplicada: a retenção nasce desligada.
-- Não exige alteração do Worker: usa as mesmas RPCs que o cron já chama.

-- 1) Momento em que a entrega foi encerrada. Entregas já encerradas contam a partir da migração.
alter table public.stoski_delivery_events add column if not exists closed_at timestamptz;
update public.stoski_delivery_events set closed_at = now() where deleting and closed_at is null;

create or replace function public.stoski_delivery_mark_closed()
 returns trigger language plpgsql set search_path to ''
as $function$
begin
  if new.deleting and not old.deleting then new.closed_at := now(); end if;
  return new;
end;
$function$;
revoke all on function public.stoski_delivery_mark_closed() from public, anon, authenticated;
drop trigger if exists stoski_delivery_mark_closed on public.stoski_delivery_events;
create trigger stoski_delivery_mark_closed before update of deleting on public.stoski_delivery_events
  for each row execute function public.stoski_delivery_mark_closed();

-- 2) Prazo para apagar nome, e-mail, links e filmes de entregas encerradas. NULL = desligado.
--    Para ligar (exemplo de 30 dias): update public.stoski_delivery_quota set metadata_grace_days = 30 where singleton;
alter table public.stoski_delivery_quota add column if not exists metadata_grace_days integer
  check (metadata_grace_days between 0 and 3650);

-- 3) Limpeza de arquivos: entrega encerrada libera também os envios em andamento (antes só no vencimento do envio),
--    e a ordem aleatória impede que dez arquivos com falha permanente bloqueiem os demais.
create or replace function public.stoski_delivery_cleanup_files()
 returns setof public.stoski_delivery_files
 language sql
 set search_path to ''
as $function$
  select f.* from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id=f.event_id
  where f.state='deleting'
    or e.deleting
    or (f.state in ('reserved','uploading','completing') and f.expires_at < now()-interval '15 minutes')
  order by random()
  limit 10;
$function$;

-- 4) Limpeza de metadados: mesma rotina de antes, mais as entregas encerradas quando houver prazo definido.
create or replace function public.stoski_delivery_cleanup_metadata()
 returns void
 language plpgsql
 set search_path to ''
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

  -- Só entra quem já não tem nenhum arquivo registrado, ou seja, depois da remoção confirmada no R2.
  select array_agg(id), array_agg(client_id) into closed, owners from (
    select e.id, e.client_id from public.stoski_delivery_events e
    where e.deleting and e.closed_at <= now() - make_interval(days => grace)
      and not exists (select from public.stoski_delivery_files f where f.event_id=e.id)
    order by e.closed_at limit 20
    for update of e skip locked
  ) ready;
  if closed is null then return; end if;

  update public.stoski_delivery_audit set event_id=null where event_id = any(closed); -- mantém a trilha sem ligação com a pessoa
  delete from public.stoski_delivery_links where event_id = any(closed);
  delete from public.stoski_delivery_films where event_id = any(closed);
  delete from public.stoski_delivery_events where id = any(closed);
  delete from public.stoski_delivery_clients c where c.id = any(owners)
    and not exists (select from public.stoski_delivery_events e where e.client_id=c.id);
end;
$function$;

-- Reversão:
--   update public.stoski_delivery_quota set metadata_grace_days = null where singleton;  -- basta isto para parar a exclusão
--   drop trigger stoski_delivery_mark_closed on public.stoski_delivery_events; drop function public.stoski_delivery_mark_closed();
--   recriar stoski_delivery_cleanup_files e stoski_delivery_cleanup_metadata na versão anterior:
--     cleanup_files: trocar "or e.deleting" por "or (f.state='ready' and e.deleting)" e "order by random()" por "order by f.expires_at";
--     cleanup_metadata: remover tudo a partir de "select metadata_grace_days".
--   As colunas novas podem permanecer; são ignoradas pela versão anterior. Metadados já apagados só voltam por backup.
