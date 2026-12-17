-- Additive bridge for InfoTech Identity. Keep the legacy CMS write path until
-- both owners have enrolled and the MFA-capable UI is live.
create or replace function public.stoski_delivery_admin()
returns text language sql stable security definer set search_path = ''
as $$
  select a.role from public.stoski_admins a
    join auth.users u on u.id=a.user_id
    join auth.sessions s on s.user_id=a.user_id and s.id::text=auth.jwt()->>'session_id'
    where a.user_id=auth.uid() and a.active and u.email_confirmed_at is not null
      and u.deleted_at is null and coalesce(u.is_anonymous,false)=false
      and (u.banned_until is null or u.banned_until<=now())
      and (s.not_after is null or s.not_after>now())
      and auth.jwt()->>'aal'='aal2'
      and exists (select from auth.mfa_factors f where f.user_id=a.user_id and f.status='verified')
    limit 1;
$$;
revoke all on function public.stoski_delivery_admin() from public, anon;
grant execute on function public.stoski_delivery_admin() to authenticated;

create or replace function public.stoski_publish(expected_revision integer, content jsonb)
returns table(data jsonb, revision integer, updated_at timestamptz)
language plpgsql security definer set search_path = ''
as $$
begin
  if public.stoski_delivery_admin() is null or not private.is_stoski_admin() then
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
