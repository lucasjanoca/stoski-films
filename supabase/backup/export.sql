-- Cópia de segurança das entregas (somente leitura). Guarde o resultado em local PRIVADO:
-- contém nomes, e-mails e hashes de links e PINs. Nunca coloque no repositório.
select jsonb_build_object(
  'exportado_em', now(),
  'clients', (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_clients t),
  'events',  (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_events t),
  'films',   (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_films t),
  'files',   (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_files t),
  'links',   (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_links t),
  'audit',   (select coalesce(jsonb_agg(to_jsonb(t)),'[]') from public.stoski_delivery_audit t)
) as copia;
