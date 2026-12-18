-- PROPOSTA — NÃO APLICAR sem aprovação do Lucas.
-- Fica fora de supabase/migrations de propósito, para não ser aplicada por engano.
-- Política: 90 dias depois do fim da validade (expires_at), a entrega é marcada para
-- exclusão (deleting = true). O cron do Worker (minuto 17 de cada hora) já remove
-- fisicamente do R2 as entregas marcadas, como na exclusão feita pelo painel.

-- 1) Prévia somente leitura: o que seria marcado hoje.
select e.id, e.title, e.expires_at,
       coalesce(sum(f.bytes), 0) as bytes
from public.stoski_delivery_events e
left join public.stoski_delivery_files f on f.event_id = e.id
where not e.deleting
  and e.expires_at < now() - interval '90 days'
group by e.id
order by e.expires_at;

-- 2) Marcação (executar só depois de aprovado; pode virar um cron do pg_cron diário).
-- update public.stoski_delivery_events
--    set deleting = true
--  where not deleting
--    and expires_at < now() - interval '90 days';
