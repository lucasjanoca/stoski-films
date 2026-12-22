-- APLICADA SOMENTE EM HOMOLOGAÇÃO (projeto Stoski Delivery Homolog) em 21/12/2026.
-- PRODUÇÃO: aguardando autorização. Reversão no fim do arquivo.

-- 1) Prazo do envio: 24 h exigiam ~4,6 Mbps constantes para 50 GB; 72 h exigem ~1,5 Mbps.
--    Envios abandonados continuam sendo apagados pelo cron após o prazo.
alter table public.stoski_delivery_files alter column expires_at set default (now() + interval '72 hours');

-- 2) PIN: o contador de erros era vitalício; 5 erros somados em 90 dias bloqueavam o link do cliente legítimo.
--    Agora o acerto zera o contador. Cinco erros seguidos continuam bloqueando o link em definitivo.
create or replace function public.stoski_delivery_verify(session_hash text, candidate text)
 returns boolean
 language plpgsql
 set search_path to ''
as $function$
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
  update public.stoski_delivery_links set failures=0 where id=link.id and failures<>0;
  update public.stoski_delivery_sessions set verified=true, expires_at=now()+interval '8 hours'
    where token_hash=session_hash;
  return true;
end;
$function$;

-- Reversão:
--   alter table public.stoski_delivery_files alter column expires_at set default (now() + interval '24 hours');
--   e recriar stoski_delivery_verify sem a linha "set failures=0".
