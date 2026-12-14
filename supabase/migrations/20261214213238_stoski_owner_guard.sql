-- Install the Stoski-only lock and deferred CMS cutover on Identity.
-- Do not activate the cutover before testing the new UI and recovery.
create table if not exists private.stoski_security (
  singleton boolean primary key default true check (singleton),
  enforce_mfa boolean not null default false,
  owner_epoch bigint not null default 0
);
revoke all on private.stoski_security from public, anon, authenticated, service_role;
insert into private.stoski_security default values on conflict (singleton) do nothing;

create or replace function private.is_stoski_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.stoski_admins a join auth.users u on u.id=a.user_id
    cross join private.stoski_security s
    where a.user_id=auth.uid() and a.active and u.deleted_at is null
      and not coalesce(u.is_anonymous,false)
      and (u.banned_until is null or u.banned_until<=now())
      and (not s.enforce_mfa or public.stoski_delivery_admin() is not null)
  );
$$;

create or replace function private.stoski_protect_last_owner()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if old.active and old.role = 'owner' and old.user_id is not null then
    if tg_op = 'DELETE' or not new.active or new.role <> 'owner'
      or new.user_id is distinct from old.user_id then
      update private.stoski_security set owner_epoch = owner_epoch + 1;
      if not exists (
        select from public.stoski_admins a join auth.users u on u.id = a.user_id
        cross join private.stoski_security s
       where a.id <> old.id and a.active and a.role = 'owner' and u.email_confirmed_at is not null
         and u.deleted_at is null and not coalesce(u.is_anonymous,false)
         and (u.banned_until is null or u.banned_until<=now())
         and (not s.enforce_mfa or exists (
           select from auth.mfa_factors f where f.user_id=u.id and f.status='verified'
         ))
      ) then
        raise exception 'É necessário manter um proprietário ativo com e-mail confirmado.';
      end if;
    end if;
  end if;
  if tg_op = 'DELETE' then return old; end if;
  return new;
end;
$$;

-- Keep user_id and email bindings out of browser updates.
revoke insert, update on public.stoski_admins from authenticated;
grant insert(email,name,role,active), update(name,role,active,updated_at) on public.stoski_admins to authenticated;

create or replace function private.stoski_enable_mfa()
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  update private.stoski_security set owner_epoch=owner_epoch+1;
  if not found or not exists (
    select from public.stoski_admins where active and role='owner'
  ) or exists (
    select from public.stoski_admins a
    where a.active and a.role='owner' and not exists (
      select from auth.users u join auth.mfa_factors f on f.user_id=u.id
      where u.id=a.user_id and u.email_confirmed_at is not null and f.status='verified'
        and u.deleted_at is null and not coalesce(u.is_anonymous,false)
        and (u.banned_until is null or u.banned_until<=now())
    )
  ) then
    raise exception 'Confirme o MFA de todos os proprietários ativos.';
  end if;
  revoke update on public.stoski_site_config from public, anon, authenticated;
  revoke update(data) on public.stoski_site_config from public, anon, authenticated;
  update private.stoski_security set enforce_mfa=true;
end;
$$;
revoke all on function private.stoski_enable_mfa() from public, anon, authenticated, service_role;
