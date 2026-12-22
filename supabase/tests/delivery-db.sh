#!/usr/bin/env bash
# Testa as migrações de entregas num Postgres local e descartável, com sessões concorrentes de verdade.
# Uso: bash supabase/tests/delivery-db.sh   (requer initdb/psql; rode como usuário comum ou root com usuário postgres)
set -euo pipefail
HERE="$(cd "$(dirname "$0")/.." && pwd)"; BIN="$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | tail -1 || true)"; [ -n "$BIN" ] && PATH="$BIN:$PATH"
D="$(mktemp -d)"; chmod 755 "$D"; mkdir "$D/data" "$D/m"; cp "$HERE"/migrations/*.sql "$D/m/"; chmod -R a+rX "$D/m"
AS=(); if [ "$(id -u)" = 0 ]; then chown -R postgres "$D"; AS=(runuser -u postgres --); fi
"${AS[@]}" env PATH="$PATH" initdb -D "$D/data" -A trust >/dev/null
"${AS[@]}" env PATH="$PATH" pg_ctl -D "$D/data" -o "-k $D -c listen_addresses= -c max_connections=80" -l "$D/log" -w start >/dev/null
trap '"${AS[@]}" env PATH="$PATH" pg_ctl -D "$D/data" -m immediate stop >/dev/null; rm -rf "$D"' EXIT
q() { "${AS[@]}" env PATH="$PATH" psql -h "$D" -d postgres -v ON_ERROR_STOP=1 -qAt "$@"; }
is() { [ "$2" = "$3" ] && echo "ok - $1" || { echo "FALHOU - $1: esperado [$3], obtido [$2]"; exit 1; }; }

q <<'SQL'
create role anon; create role authenticated; create role service_role;
create table stoski_delivery_clients(id uuid primary key default gen_random_uuid(), name text not null, email text);
create table stoski_delivery_events(id uuid primary key default gen_random_uuid(), client_id uuid not null references stoski_delivery_clients, title text not null, expires_at timestamptz not null default now()+interval '90 days', deleting boolean not null default false, warned_at timestamptz);
create table stoski_delivery_films(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events, title text not null, unique(id,event_id));
create table stoski_delivery_files(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events, film_id uuid not null, kind text not null, name text not null, mime text not null, object_key text not null unique, bytes bigint not null, state text not null default 'reserved', upload_id text, expires_at timestamptz not null default now()+interval '24 hours', foreign key(film_id,event_id) references stoski_delivery_films(id,event_id), unique(film_id,kind));
create table stoski_delivery_links(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events, token_hash text not null unique, pin_hash text, failures int not null default 0, expires_at timestamptz not null, revoked_at timestamptz);
create table stoski_delivery_sessions(token_hash text primary key, link_id uuid not null references stoski_delivery_links on delete cascade, verified boolean not null, expires_at timestamptz not null);
create table stoski_delivery_audit(id bigint generated always as identity primary key, event_id uuid references stoski_delivery_events, action text not null, occurred_at timestamptz not null default now());
create table stoski_delivery_rate(fingerprint text, bucket bigint, hits int not null default 1, primary key(fingerprint,bucket));
create table stoski_delivery_quota(singleton boolean primary key default true check(singleton), max_bytes bigint not null, epoch bigint not null default 0);
insert into stoski_delivery_quota(max_bytes) values(500000000000);
-- entrega encerrada antes da migração, como as que existem em produção
insert into stoski_delivery_clients(id,name,email) values('00000000-0000-4000-8000-0000000000a1','antiga','a@example.invalid');
insert into stoski_delivery_events(id,client_id,title,deleting) values('00000000-0000-4000-8000-0000000000e1','00000000-0000-4000-8000-0000000000a1','antiga',true);
insert into stoski_delivery_clients(id,name) values('00000000-0000-4000-8000-0000000000a2','viva');
insert into stoski_delivery_events(id,client_id,title) values('00000000-0000-4000-8000-0000000000e2','00000000-0000-4000-8000-0000000000a2','viva');
insert into stoski_delivery_links(id,event_id,token_hash,pin_hash,expires_at) values('00000000-0000-4000-8000-0000000000f1','00000000-0000-4000-8000-0000000000e2',repeat('1',64),repeat('a',64),now()+interval '1 day');
insert into stoski_delivery_sessions select md5(i::text)||md5(i::text),'00000000-0000-4000-8000-0000000000f1',false,now()+interval '10 min' from generate_series(1,200) i;
SQL
cp "$HERE"/backup/*.sql "$D/m/"; chmod a+r "$D"/m/*
# Cópia feita no esquema ANTIGO, como será em produção, e restaurada no novo ao final
q -c "insert into stoski_delivery_films(event_id,title) select id,title from stoski_delivery_events; insert into stoski_delivery_files(event_id,film_id,kind,name,mime,object_key,bytes,state) select event_id,id,'original','v.mov','video/quicktime','k/'||id,10,'ready' from stoski_delivery_films where title='viva'; insert into stoski_delivery_audit(event_id,action) select id,'backup' from stoski_delivery_events"
q -f "$D/m/export.sql" >"$D/copia.json"
SUMS="select md5(string_agg(x,'|' order by x)) from (select 'c'||id||name||coalesce(email,'') x from stoski_delivery_clients union all select 'e'||id||title||expires_at from stoski_delivery_events union all select 'f'||id||event_id||title from stoski_delivery_films union all select 'a'||id||object_key||bytes||state from stoski_delivery_files union all select 'l'||id||token_hash||coalesce(pin_hash,'')||expires_at from stoski_delivery_links union all select 'u'||id||action from stoski_delivery_audit) s"
BEFORE="$(q -c "$SUMS")"
q -c "delete from stoski_delivery_audit; delete from stoski_delivery_files; delete from stoski_delivery_films"
for m in "$D"/m/20261217224314*.sql "$D"/m/20261221001200*.sql "$D"/m/20261221233000*.sql "$D"/m/20261222003000*.sql; do q -f "$m"; done
for m in "$D"/m/20261221233000*.sql "$D"/m/20261222003000*.sql; do q -f "$m"; done 2>/dev/null; echo "ok - migrações aplicam e reaplicam"

E2=00000000-0000-4000-8000-0000000000e2; F1=00000000-0000-4000-8000-0000000000f1
tok() { echo "md5('$1')||md5('$1')"; }
verify() { q -c "select stoski_delivery_verify($(tok "$1"),repeat('$2',64))"; }
export -f 2>/dev/null || true

# PIN: 40 palpites errados simultâneos contam exatamente 5
for i in $(seq 1 40); do verify "$i" b >"$D/r$i" & done; wait $(jobs -p) || true
is "40 erros simultâneos param em 5" "$(q -c "select failures from stoski_delivery_links where id='$F1'")" 5
is "nenhum palpite errado aceito" "$(cat "$D"/r* | grep -c t || true)" 0
is "bloqueado recusa até o PIN certo" "$(verify 41 a)" f
is "bloqueio não é desfeito pelo PIN certo" "$(q -c "select failures from stoski_delivery_links where id='$F1'")" 5
q -c "update stoski_delivery_links set failures=4 where id='$F1'"
is "acerto antes do bloqueio entra" "$(verify 42 a)" t
is "acerto zera o contador" "$(q -c "select failures from stoski_delivery_links where id='$F1'")" 0
is "sessão já validada não reusa a verificação" "$(verify 42 a)" f
# corrida: 1 acerto e 30 erros ao mesmo tempo, várias rodadas; nunca mais de 5 e nunca erro aceito
n=50; for round in 1 2 3 4; do
  q -c "update stoski_delivery_links set failures=0 where id='$F1'"; rm -f "$D"/w*
  for i in $(seq 1 30); do n=$((n+1)); verify $n b >"$D/w$i" & done; n=$((n+1)); verify $n a >"$D/ok$round" & wait
  is "rodada $round: erro nunca aceito" "$(cat "$D"/w* | grep -c t || true)" 0
  f="$(q -c "select failures from stoski_delivery_links where id='$F1'")"; [ "$f" -le 5 ] || { echo "FALHOU contador $f"; exit 1; }
done; echo "ok - contador nunca passa de 5 na corrida"
# revogação enquanto a verificação espera a trava
q -c "update stoski_delivery_links set failures=0 where id='$F1'"
q -c "begin; update stoski_delivery_links set revoked_at=now() where id='$F1'; select pg_sleep(1); commit" >/dev/null & sleep .4
is "link revogado durante a espera é recusado" "$(verify 199 a)" f; wait

# Cota: 30 reservas simultâneas de 50 GB; só 10 cabem
for i in $(seq 1 30); do q -c "select (stoski_delivery_reserve('$E2',null,'f$i','original','a.mov','video/quicktime',50000000000)).id" >"$D/v$i" 2>/dev/null & done; wait
is "30 reservas simultâneas de 50 GB: cabem 10" "$(q -c "select count(*)||'/'||sum(bytes) from stoski_delivery_files")" "10/500000000000"
is "prazo do envio 72 h" "$(q -c "select distinct round(extract(epoch from expires_at-now())/3600) from stoski_delivery_files")" 72

# Limpeza
is "entrega viva não entra na limpeza" "$(q -c "select count(*) from stoski_delivery_cleanup_files()")" 0
q -c "select stoski_delivery_cleanup_metadata()" >/dev/null
is "retenção desligada não apaga nada" "$(q -c "select count(*) from stoski_delivery_events")" 2
q -c "insert into stoski_delivery_audit(event_id,action) values('$E2','x'),('00000000-0000-4000-8000-0000000000e1','x'); update stoski_delivery_events set deleting=true where id='$E2'"
is "encerrar grava closed_at" "$(q -c "select closed_at is not null from stoski_delivery_events where id='$E2'")" t
# Retenção de 30 dias (20261222050000): os cenários com Worker e R2 ficam em delivery/tests/retention.mjs
cp "$HERE"/rollback/*.sql "$D/m/"; chmod a+r "$D"/m/*
q -f "$D"/m/20261222050000_stoski*.sql; q -f "$D"/m/20261222050000_stoski*.sql 2>/dev/null; echo "ok - retenção aplica e reaplica"
q -c "insert into stoski_delivery_clients(id,name) values('00000000-0000-4000-8000-0000000000a9','ret'); insert into stoski_delivery_events(id,client_id,title,expires_at) select ('00000000-0000-4000-9000-00000000000'||i)::uuid,'00000000-0000-4000-8000-0000000000a9','r'||i,now()-(array[-1,0.01,29.99,30.01])[i]*interval '24 hours' from generate_series(1,4) i"
is "só a entrega com 30 dias completos entra na exclusão" "$(q -c "select stoski_delivery_claim_expired(); select string_agg(title,',') from stoski_delivery_events where deleting and title like 'r%'" | tail -1)" r4
is "o banco recusa exclusão antecipada" "$(q -c "update stoski_delivery_events set deleting=true,purge_reason='expired' where title='r3'" 2>&1 | grep -c 'ainda não terminou')" 1
is "o banco recusa reativar exclusão iniciada" "$(q -c "update stoski_delivery_events set expires_at=now()+interval '9 days' where title='r4'" 2>&1 | grep -c 'já começou')" 1
is "a retenção não pode ficar abaixo de 30 dias" "$(q -c "update stoski_delivery_quota set retention_days=29" 2>&1 | grep -c 'violates check')" 1
is "funções só para o servidor" "$(q -c "select count(*) from pg_proc p where proname ~ 'stoski_delivery_(purge|loose|orphans|overview|claim)' and (has_function_privilege('anon',p.oid,'execute') or has_function_privilege('authenticated',p.oid,'execute') or not has_function_privilege('service_role',p.oid,'execute'))")" 0
q -f "$D/m/20261222050000_down.sql"
is "a reversão mantém os 30 dias" "$(q -c "select stoski_delivery_claim_expired(); select count(*) from stoski_delivery_events where deleting and title in ('r1','r2','r3')" | tail -1)" 0
q -c "delete from stoski_delivery_audit where event_id in (select id from stoski_delivery_events where title ~ '^r[1-4]$'); delete from stoski_delivery_events where title ~ '^r[1-4]$'; delete from stoski_delivery_clients where name='ret'"
is "envios em andamento de entrega encerrada são liberados" "$(q -c "select count(*) from stoski_delivery_cleanup_files()")" 10
q -c "update stoski_delivery_quota set metadata_grace_days=30; select stoski_delivery_cleanup_metadata()" >/dev/null
is "30 dias: entrega recém-encerrada permanece" "$(q -c "select count(*) from stoski_delivery_events")" 2
q -c "update stoski_delivery_events set closed_at=now()-interval '31 days'; select stoski_delivery_cleanup_metadata()" >/dev/null
is "após 30 dias sai só a que não tem arquivos" "$(q -c "select string_agg(title,',') from stoski_delivery_events")" viva
is "cliente da entrega removida também sai" "$(q -c "select string_agg(name,',') from stoski_delivery_clients")" viva
q -c "delete from stoski_delivery_files; select stoski_delivery_cleanup_metadata()" >/dev/null
is "sem arquivos, a entrega sai por completo" "$(q -c "select (select count(*) from stoski_delivery_events)+(select count(*) from stoski_delivery_clients)+(select count(*) from stoski_delivery_links)+(select count(*) from stoski_delivery_films)")" 0
is "auditoria preservada sem vínculo" "$(q -c "select count(*) filter (where event_id is null) from stoski_delivery_audit")" 2
# Reversão: volta exatamente às funções que estavam em produção e as migrações podem ser reaplicadas
cp "$HERE"/rollback/*.sql "$D/m/"; chmod a+r "$D"/m/*
q -c "insert into stoski_delivery_clients(name) values('preservado')"
q -f "$D/m/20261222003000_down.sql"; q -f "$D/m/20261221233000_down.sql"
sum() { q -c "select md5(rtrim(pg_get_functiondef(p.oid),E'\\n')) from pg_proc p where proname='$1'"; }
is "reversão restaura cleanup_files" "$(sum stoski_delivery_cleanup_files)" 999221741e5a55fb11db48c120361db7
is "reversão restaura cleanup_metadata" "$(sum stoski_delivery_cleanup_metadata)" 5e39e142ba1a044859bc714e08ccdb31
is "reversão restaura verify" "$(sum stoski_delivery_verify)" 0f254570b59784533c7284ebf5cfdbb5
is "reversão remove o gatilho e volta a 24 h" "$(q -c "select (select count(*) from pg_trigger where tgname='stoski_delivery_mark_closed')||' '||column_default from information_schema.columns where table_name='stoski_delivery_files' and column_name='expires_at'")" "0 (now() + '24:00:00'::interval)"
is "reversão preserva os dados" "$(q -c "select count(*) from stoski_delivery_clients where name='preservado'")" 1
q -f "$D"/m/20261221233000_stoski*.sql; q -f "$D"/m/20261222003000_stoski*.sql; q -f "$D"/m/20261222050000_stoski*.sql; echo "ok - migrações reaplicam depois da reversão"
# Recuperação completa a partir da cópia
q -c "truncate stoski_delivery_audit,stoski_delivery_sessions,stoski_delivery_links,stoski_delivery_files,stoski_delivery_films,stoski_delivery_events,stoski_delivery_clients"
{ echo "create temp table copia(j jsonb); insert into copia values (\$cp\$$(cat "$D/copia.json")\$cp\$);"; cat "$D/m/restore.sql"; echo "delete from pg_temp.copia;"; } | q
is "cópia restaura clientes, entregas, filmes, arquivos, links e auditoria" "$(q -c "$SUMS")" "$BEFORE"
echo "TODOS OS TESTES DE BANCO PASSARAM"
