-- Restaura registros que faltarem, sem alterar os que existem. Usar só em recuperação.
-- Antes: create temp table copia(j jsonb); insert into copia values ('<JSON do export.sql>');
-- Os vídeos ficam no R2 e não fazem parte desta cópia.
begin;
insert into public.stoski_delivery_clients select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_clients, j->'clients') t on conflict do nothing;
insert into public.stoski_delivery_events  select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_events,  j->'events')  t on conflict do nothing;
insert into public.stoski_delivery_films   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_films,   j->'films')   t on conflict do nothing;
insert into public.stoski_delivery_files   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_files,   j->'files')   t on conflict do nothing;
insert into public.stoski_delivery_links   select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_links,   j->'links')   t on conflict do nothing;
insert into public.stoski_delivery_audit overriding system value select t.* from copia, jsonb_populate_recordset(null::public.stoski_delivery_audit, j->'audit') t on conflict do nothing;
commit;
