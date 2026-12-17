-- Migration applied to InfoTech Identity on 2026-12-17.
-- PostgREST's safe-update guard rejects UPDATE without WHERE (SQLSTATE 21000).
-- The singleton primary key/check guarantees exactly one quota row; preserve locking and quota validation.
CREATE OR REPLACE FUNCTION public.stoski_delivery_reserve(event uuid, film uuid, label text, file_kind text, file_name text, file_mime text, file_bytes bigint)
 RETURNS stoski_delivery_files
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  capacity bigint;
  file_id uuid := gen_random_uuid();
  result public.stoski_delivery_files;
begin
  update public.stoski_delivery_quota set epoch = epoch + 1 where singleton = true returning max_bytes into strict capacity;
  perform 1 from public.stoski_delivery_events
    where id=event and not deleting and expires_at > now() for update;
  if not found then raise sqlstate 'PT404'; end if;
  if file_bytes not between 1 and 50000000000 then raise sqlstate 'PT400'; end if;
  if file_bytes + (select coalesce(sum(bytes),0) from public.stoski_delivery_files) > capacity then
    raise sqlstate 'PT413';
  end if;
  if film is not null and not exists (
    select from public.stoski_delivery_films where id=film and event_id=event
  ) then raise sqlstate 'PT404'; end if;
  if film is null then
    insert into public.stoski_delivery_films(event_id,title) values(event,label) returning id into film;
  end if;
  insert into public.stoski_delivery_files(id,event_id,film_id,kind,name,mime,object_key,bytes)
  values(file_id,event,film,file_kind,file_name,file_mime,'delivery/v1/' || event::text || '/' || file_id::text,file_bytes)
  returning * into result;
  return result;
end;
$function$;
