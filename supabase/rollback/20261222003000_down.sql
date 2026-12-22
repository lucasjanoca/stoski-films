-- Reverte 20261222003000 (retenção e limpeza). Executar ANTES de 20261221233000_down.sql.
-- Funções copiadas da produção em 21/12/2026, antes das migrações. Não apaga dados.
-- As colunas closed_at e metadata_grace_days permanecem: a versão anterior as ignora.
update public.stoski_delivery_quota set metadata_grace_days = null where singleton;
drop trigger if exists stoski_delivery_mark_closed on public.stoski_delivery_events;
drop function if exists public.stoski_delivery_mark_closed();
CREATE OR REPLACE FUNCTION public.stoski_delivery_cleanup_files()
 RETURNS SETOF stoski_delivery_files
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  select f.* from public.stoski_delivery_files f join public.stoski_delivery_events e on e.id=f.event_id
  where f.state='deleting'
    or (f.state='ready' and e.deleting)
    or (f.state in ('reserved','uploading','completing') and f.expires_at < now()-interval '15 minutes')
  order by f.expires_at
  limit 10;
$function$;
CREATE OR REPLACE FUNCTION public.stoski_delivery_cleanup_metadata()
 RETURNS void
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$;
