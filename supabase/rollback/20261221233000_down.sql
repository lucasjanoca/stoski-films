-- Reverte 20261221233000 (prazo de envio e contador de PIN). Não apaga dados.
-- Envios já iniciados mantêm o prazo que receberam.
alter table public.stoski_delivery_files alter column expires_at set default (now() + interval '24 hours');
CREATE OR REPLACE FUNCTION public.stoski_delivery_verify(session_hash text, candidate text)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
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
$function$;
