create or replace function public.stoski_delivery_storage()
returns jsonb
language sql stable
set search_path to ''
as $function$
  select jsonb_build_object(
    'limitBytes', q.max_bytes,
    'committedBytes', coalesce(sum(f.bytes) filter (where f.state='ready'),0),
    'reservedBytes', coalesce(sum(f.bytes) filter (where f.state<>'ready'),0),
    'fileCount', count(f.id) filter (where f.state='ready'),
    'activeLinks', (
      select count(*) from public.stoski_delivery_links l
      join public.stoski_delivery_events e on e.id=l.event_id
      where l.revoked_at is null and l.expires_at>now()
        and e.expires_at>now() and not e.deleting
    )
  )
  from public.stoski_delivery_quota q left join public.stoski_delivery_files f on true
  group by q.max_bytes;
$function$;
