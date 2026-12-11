-- Applies to the existing Stoski CMS schema. Deploy the matching admin UI first.
create table private.stoski_security (
  singleton boolean primary key default true check (singleton),
  enforce_mfa boolean not null default false,
  owner_epoch bigint not null default 0
);
revoke all on private.stoski_security from public, anon, authenticated;
insert into private.stoski_security default values;

create or replace function private.is_stoski_admin()
returns boolean language sql stable security definer set search_path = ''
as $$
  select exists (
    select from public.stoski_admins a
    join auth.users u on u.id = a.user_id
    cross join private.stoski_security s
    where a.active and a.user_id = auth.uid() and u.email_confirmed_at is not null
      and (not s.enforce_mfa or (
        auth.jwt()->>'aal' = 'aal2'
        and exists (select from auth.sessions x where x.user_id = u.id and x.id::text = auth.jwt()->>'session_id')
        and exists (select from auth.mfa_factors f where f.user_id = u.id and f.status = 'verified')
      ))
  );
$$;

create or replace function private.is_stoski_owner()
returns boolean language sql stable security definer set search_path = ''
as $$
  select private.is_stoski_admin() and exists (
    select from public.stoski_admins where active and role = 'owner' and user_id = auth.uid()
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

revoke update on public.stoski_site_config from public, anon, authenticated;
create function public.stoski_publish(expected_revision integer, content jsonb)
returns table(data jsonb, revision integer, updated_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
begin
  if not private.is_stoski_admin() then
    raise insufficient_privilege using message = 'Acesso administrativo necessário.';
  end if;
  if jsonb_typeof(content) is distinct from 'object' then
    raise invalid_parameter_value using message = 'Configuração inválida.';
  end if;
  return query
    update public.stoski_site_config c set data = content
    where c.id = 1 and c.revision = expected_revision
    returning c.data, c.revision, c.updated_at;
  if not found then
    raise sqlstate 'PT409' using message = 'O conteúdo publicado mudou. Preserve seu rascunho antes de recarregar.';
  end if;
end;
$$;
revoke all on function public.stoski_publish(integer,jsonb) from public, anon, authenticated;
grant execute on function public.stoski_publish(integer,jsonb) to authenticated;

create function private.stoski_enable_mfa()
returns void language plpgsql security invoker set search_path = ''
as $$
begin
  update private.stoski_security set owner_epoch=owner_epoch+1;
  if not exists (
    select from public.stoski_admins a
    join auth.users u on u.id=a.user_id
    join auth.mfa_factors f on f.user_id=u.id and f.status='verified'
    where a.active and a.role='owner' and u.email_confirmed_at is not null
  ) then
    raise exception 'Valide primeiro o MFA de um proprietário ativo.';
  end if;
  update private.stoski_security set enforce_mfa=true;
end;
$$;
revoke all on function private.stoski_enable_mfa() from public, anon, authenticated;

-- Public object URLs keep working. Storage listing and upsert reads require admin.
drop policy if exists stoski_media_public_read on storage.objects;
create policy stoski_media_admin_read on storage.objects for select to authenticated
using (bucket_id='stoski-media' and private.is_stoski_admin());

revoke insert, update on public.stoski_admins from authenticated;
grant insert(email,name,role,active), update(name,role,active,updated_at) on public.stoski_admins to authenticated;

create or replace function private.stoski_bind_admin_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.user_id is null and new.email is not null then
    select u.id into new.user_id from auth.users u
    where lower(u.email)=lower(new.email) and u.email_confirmed_at is not null
    order by u.created_at asc limit 1;
  end if;
  return new;
end;
$$;

create or replace function private.stoski_bind_new_auth_user()
returns trigger language plpgsql security definer set search_path = ''
as $$
begin
  if new.email_confirmed_at is not null then
    update public.stoski_admins a set user_id=new.id, updated_at=now()
    where a.active and lower(a.email)=lower(new.email) and a.user_id is null;
  end if;
  return new;
end;
$$;
drop trigger if exists stoski_bind_auth_user on auth.users;
create trigger stoski_bind_auth_user after insert or update of email,email_confirmed_at on auth.users
for each row execute function private.stoski_bind_new_auth_user();
