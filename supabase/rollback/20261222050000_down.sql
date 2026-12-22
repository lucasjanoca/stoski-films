-- Reverte 20261222050000 (retenção de 30 dias). Voltar ANTES o Worker para a versão anterior: a nova usa as funções removidas aqui.
-- De propósito, NÃO restaura a exclusão no vencimento: a espera de 30 dias continua valendo também após a reversão,
-- senão a primeira execução da rotina apagaria os vídeos das entregas em retenção.
-- As colunas permanecem (a versão anterior as ignora). Não apaga dados.
create or replace function public.stoski_delivery_claim_expired()
 returns void language sql set search_path to ''
as $function$
  update public.stoski_delivery_events set deleting=true
  where id in (select id from public.stoski_delivery_events where expires_at <= now()-interval '720 hours' and not deleting order by expires_at limit 20)
    and expires_at <= now()-interval '720 hours' and not deleting;
$function$;
drop trigger if exists stoski_delivery_mark_closed on public.stoski_delivery_events;
create or replace function public.stoski_delivery_mark_closed()
 returns trigger language plpgsql set search_path to ''
as $function$
begin
  if new.deleting and not old.deleting then new.closed_at := now(); end if;
  return new;
end;
$function$;
create trigger stoski_delivery_mark_closed before update of deleting on public.stoski_delivery_events
  for each row execute function public.stoski_delivery_mark_closed();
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
drop function if exists public.stoski_delivery_overview();
drop function if exists public.stoski_delivery_orphans(text[]);
drop function if exists public.stoski_delivery_purge_failed(uuid,uuid,text);
drop function if exists public.stoski_delivery_purge_done(uuid,uuid,integer);
drop function if exists public.stoski_delivery_purge_next();
drop function if exists public.stoski_delivery_loose_files();
drop function if exists public.stoski_delivery_purge_at(timestamptz);
