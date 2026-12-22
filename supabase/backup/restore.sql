-- Restaura registros que faltarem, sem alterar os que existem. Usar só em recuperação.
-- Antes: create temp table copia(j jsonb); insert into copia values ('<JSON do export.sql>');
-- Os vídeos ficam no R2 e não fazem parte desta cópia.
begin;
insert into public.stoski_delivery_clients select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_clients, j->'clients') t on conflict do nothing;
-- Cópias anteriores a 22/12/2026 não têm created_at nem purge_attempts: completa com valores neutros.
insert into public.stoski_delivery_events  select t.* from copia, jsonb_array_elements(j->'events') r,
  jsonb_populate_record(null::public.stoski_delivery_events, jsonb_build_object('purge_attempts',0,'created_at',least(now(),(r->>'expires_at')::timestamptz-interval '90 days')) || r) t on conflict do nothing;
insert into public.stoski_delivery_films   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_films,   j->'films')   t on conflict do nothing;
insert into public.stoski_delivery_files   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_files,   j->'files')   t on conflict do nothing;
insert into public.stoski_delivery_links   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_links,   j->'links')   t on conflict do nothing;
insert into public.stoski_delivery_audit overriding system value select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_audit, j->'audit') t on conflict do nothing;
commit;
