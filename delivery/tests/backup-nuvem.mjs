// Cópia semanal: Worker REAL, Postgres descartável com a estrutura de produção e R2 simulado. Dados sintéticos.
// WORKER=/caminho/worker.mjs R2_ACCOUNT_ID=... node delivery/tests/backup-nuvem.mjs
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { createHash } from 'node:crypto';
import { gunzipSync } from 'node:zlib';
import assert from 'node:assert/strict';

const root = resolve(import.meta.dirname, '../..');
const bin = '/usr/lib/postgresql/' + readdirSync('/usr/lib/postgresql').sort((a, b) => a - b).at(-1) + '/bin/';
const dir = mkdtempSync(join(tmpdir(), 'bkp-')); chmodSync(dir, 0o755);
const isRoot = process.getuid() === 0;
if (isRoot) execFileSync('chown', ['postgres', dir]);
const run = (c, a) => isRoot ? execFileSync('runuser', ['-u', 'postgres', '--', bin + c, ...a], { stdio: 'ignore' }) : execFileSync(bin + c, a, { stdio: 'ignore' });
run('initdb', ['-D', dir + '/data', '-A', 'trust', '-U', 'postgres']);
run('pg_ctl', ['-D', dir + '/data', '-o', `-k ${dir} -c listen_addresses= -c timezone=UTC`, '-l', dir + '/log', '-w', 'start']);
const q = (db, sql) => execFileSync(bin + 'psql', ['-h', dir, '-U', 'postgres', '-d', db, '-XqAt', '-v', 'ON_ERROR_STOP=1'], { input: sql, encoding: 'utf8', maxBuffer: 1e8 }).trim();

const ddl = `create table stoski_site_config(id smallint primary key, data jsonb not null, revision integer not null, updated_at timestamptz not null, updated_by text not null);
create table stoski_revisions(id bigint generated always as identity primary key, config_revision integer not null, data jsonb not null, saved_at timestamptz not null default now(), saved_by text not null);
create table stoski_admins(id uuid primary key default gen_random_uuid(), user_id uuid, email text not null unique, name text not null, role text not null, active boolean not null, created_at timestamptz not null default now(), updated_at timestamptz not null default now());
create table stoski_delivery_quota(singleton boolean primary key, max_bytes bigint not null, epoch bigint not null, metadata_grace_days integer, retention_days integer not null);
create table stoski_delivery_clients(id uuid primary key default gen_random_uuid(), name text not null, email text);
create table stoski_delivery_events(id uuid primary key default gen_random_uuid(), client_id uuid not null references stoski_delivery_clients(id), title text not null, expires_at timestamptz not null, deleting boolean not null default false, warned_at timestamptz, closed_at timestamptz, created_at timestamptz not null default now(), purge_reason text, purge_attempts integer not null default 0, purge_lease uuid, purge_lease_until timestamptz, purge_next_at timestamptz, purge_error text, purged_at timestamptz, purged_files integer, purged_bytes bigint);
create table stoski_delivery_films(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events(id), title text not null, unique(id, event_id));
create table stoski_delivery_files(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events(id), film_id uuid not null, kind text not null, name text not null, mime text not null, object_key text not null unique, bytes bigint not null, state text not null, upload_id text, expires_at timestamptz not null default now(), foreign key(film_id, event_id) references stoski_delivery_films(id, event_id), unique(film_id, kind));
create table stoski_delivery_links(id uuid primary key default gen_random_uuid(), event_id uuid not null references stoski_delivery_events(id), token_hash text not null unique, pin_hash text, failures integer not null default 0, expires_at timestamptz not null, revoked_at timestamptz);
create table stoski_delivery_audit(id bigint generated always as identity primary key, event_id uuid references stoski_delivery_events(id), action text not null, occurred_at timestamptz not null default now(), details jsonb);`;
const tabelas = [...ddl.matchAll(/create table (\w+)/g)].map((m) => m[1]);

const objects = new Map(); let falha = {}, consultas = 0;
const MEDIA = {
  async head(k) { return objects.has(k) ? { key: k, size: objects.get(k).byteLength } : null; },
  async put(k, v, o) { if (falha.put) throw new Error('R2 10001'); assert.deepEqual(new Uint8Array(o.sha256), new Uint8Array(createHash('sha256').update(new Uint8Array(v)).digest())); objects.set(k, v); },
  async list({ prefix }) { return { objects: [...objects.keys()].filter((k) => k.startsWith(prefix)).sort().map((key) => ({ key, uploaded: new Date() })), truncated: false }; },
  async delete(ks) { for (const k of [].concat(ks)) objects.delete(k); },
};
const json = (d, s = 200) => s === 204 ? new Response(null, { status: s }) : new Response(JSON.stringify(d), { status: s });
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input), nome = url.pathname.replace('/rest/v1/', '');
  if (nome.startsWith('rpc/')) { if (falha.limpeza) return json({}, 503); return nome.endsWith('purge_next') ? json(null) : json([]); }
  assert.equal(init.method, 'GET'); assert(tabelas.includes(nome), nome); consultas++;
  if (falha.banco === nome) return json({}, 503);
  const p = url.searchParams;
  return json(JSON.parse(q('origem', `select coalesce(json_agg(t),'[]') from (select * from ${nome} order by ${p.get('order')} limit ${Number(p.get('limit'))} offset ${Number(p.get('offset'))}) t`)));
};
const worker = (await import(pathToFileURL(resolve(process.env.WORKER)))).default;
const env = { MEDIA, ASSETS: {}, SUPABASE_URL: 'https://yncspxfsvlqdnodlsosb.supabase.co', R2_BUCKET_NAME: 'stoski-films-privado', R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', SUPABASE_SERVICE_KEY: 'sb_secret_teste', PIN_PEPPER: 'a'.repeat(64), R2_ACCESS_KEY_ID: 'teste', R2_SECRET_ACCESS_KEY: 'teste' };
const log = console.log; console.log = (...a) => String(a[0]).startsWith('{') || log(...a); console.error = () => {};
const RealDate = Date; let agora = null;
globalThis.Date = class extends RealDate { constructor(...a) { super(...(a.length ? a : agora ? [agora] : [])); } };
const cron = async (quando) => { agora = quando; try { await worker.scheduled({}, env); return 'ok'; } catch (e) { return e.message; } finally { agora = null; } };
const chave = (d) => `backup/v1/stoski-${d}.json.gz`;
let n = 0; const test = async (nome, f) => { falha = {}; await f(); log(`ok ${++n} - ${nome}`); };

try {
  run('createdb', ['-h', dir, '-U', 'postgres', 'origem']); run('createdb', ['-h', dir, '-U', 'postgres', 'destino']);
  q('origem', ddl); q('destino', ddl);
  q('origem', `insert into stoski_site_config values(1,'{"t":"D''água \\\\ \\"aspas\\" ção 🎬"}',24,now(),'x');
  insert into stoski_revisions(config_revision,data,saved_by) select g,'{"a":1}','x' from generate_series(1,3) g; insert into stoski_admins(email,name,role,active) values('a@example.invalid','A','owner',true);
  insert into stoski_delivery_quota values(true,500000000000,7,null,30); insert into stoski_delivery_clients(name,email) values('Cliente O''Hara',null),('B','b@example.invalid');
  insert into stoski_delivery_events(client_id,title,expires_at) select id,'Festa',now()+interval '9 days' from stoski_delivery_clients; insert into stoski_delivery_films(event_id,title) select id,'Filme' from stoski_delivery_events;
  insert into stoski_delivery_files(event_id,film_id,kind,name,mime,object_key,bytes,state) select event_id,id,'original','a.mov','video/quicktime','delivery/v1/'||id,49900000000,'ready' from stoski_delivery_films;
  insert into stoski_delivery_links(event_id,token_hash,pin_hash,expires_at) select id,md5(id::text),'h',now() from stoski_delivery_events; insert into stoski_delivery_audit(event_id,action,details) select (select id from stoski_delivery_events limit 1),'x','{"n":1}' from generate_series(1,1203);`);
  objects.set('delivery/v1/filme', new ArrayBuffer(9));

  await test('banco ou R2 fora do ar: nada é gravado e o cron acusa erro', async () => {
    falha.banco = 'stoski_delivery_links'; assert.notEqual(await cron('2026-12-24T18:17Z'), 'ok'); falha = { put: true }; assert.notEqual(await cron('2026-12-24T19:17Z'), 'ok');
    assert.equal(objects.size, 1);
  });
  await test('falha na limpeza não impede a cópia, e o erro continua visível', async () => { falha.limpeza = true; assert.notEqual(await cron('2026-12-24T20:17Z'), 'ok'); assert(objects.has(chave('2026-12-21'))); });
  await test('uma cópia por semana, de segunda a domingo (UTC)', async () => {
    const antes = consultas; assert.equal(await cron('2026-12-27T23:17Z'), 'ok'); assert.equal(consultas, antes, 'não relê o banco'); assert.equal(await cron('2026-12-28T00:17Z'), 'ok'); assert(objects.has(chave('2026-12-28')));
  });
  await test('todas as linhas, inclusive acima de uma página, sem sessões nem contadores', async () => {
    const c = JSON.parse(gunzipSync(new Uint8Array(objects.get(chave('2026-12-28'))))); assert.equal(c.counts.stoski_delivery_audit, 1203); assert.deepEqual(Object.keys(c.tables).sort(), [...tabelas].sort());
  });
  await test('restauração em banco vazio devolve dados idênticos e pode ser repetida', async () => {
    const f = join(dir, 'copia.gz'); writeFileSync(f, new Uint8Array(objects.get(chave('2026-12-28'))));
    const sql = execFileSync(process.execPath, [root + '/supabase/backup/restaurar-nuvem.mjs', f], { encoding: 'utf8', maxBuffer: 1e8, stdio: ['ignore', 'pipe', 'ignore'] });
    q('destino', sql); q('destino', sql);
    for (const t of tabelas) { const s = `select count(*)||md5(coalesce(string_agg(t::text,'|' order by t::text),'')) from ${t} t`; assert.equal(q('destino', s), q('origem', s), t); }
    q('destino', `insert into stoski_delivery_audit(action) values('depois')`);
  });
  await test('guarda as 12 mais recentes e não toca nos vídeos', async () => {
    for (let i = 1; i <= 14; i++) assert.equal(await cron(new RealDate(RealDate.UTC(2026, 11, 28 + 7 * i, 5)).toISOString()), 'ok');
    const b = [...objects.keys()].filter((k) => k.startsWith('backup/')).sort(); assert.equal(b.length, 12); assert.equal(b.at(-1), chave('2027-04-05')); assert(objects.has('delivery/v1/filme'));
  });
  await test('a cópia não é acessível pelo site', async () => {
    for (const p of ['/backup/v1/stoski-2027-04-05.json.gz', '/api/delivery/v1/backup/v1/stoski-2027-04-05.json.gz', '/delivery/../backup/v1/stoski-2027-04-05.json.gz']) assert((await worker.fetch(new Request('https://stoski-films.infotech-io.com.br' + p), { ...env, ASSETS: { fetch: async () => new Response(null, { status: 404 }) } })).status >= 400, p);
  });
  log(`${n}/${n}`);
} finally { run('pg_ctl', ['-D', dir + '/data', '-m', 'immediate', 'stop']); rmSync(dir, { recursive: true, force: true }); }
