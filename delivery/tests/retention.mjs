// Retenção de 30 dias: executa o Worker REAL contra um Postgres descartável e um R2 simulado com falhas provocadas.
// O código do Worker não fica neste repositório: WORKER=/caminho/worker.mjs node delivery/tests/retention.mjs
// Requer initdb/psql e o pacote pg (NODE_PATH). Dados e objetos 100% sintéticos; nada sai da máquina.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, chmodSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import assert from 'node:assert/strict';

const pg = createRequire(join(process.env.NODE_PATH, 'x.js'))('pg');
const root = resolve(import.meta.dirname, '../..');
const bin = '/usr/lib/postgresql/' + readdirSync('/usr/lib/postgresql').sort((a, b) => a - b).at(-1) + '/bin/';
const dir = mkdtempSync(join(tmpdir(), 'ret-')); chmodSync(dir, 0o755);
const isRoot = process.getuid() === 0;
if (isRoot) execFileSync('chown', ['postgres', dir]);
const run = (cmd, args) => isRoot ? execFileSync('runuser', ['-u', 'postgres', '--', bin + cmd, ...args], { stdio: 'ignore' }) : execFileSync(bin + cmd, args, { stdio: 'ignore' });
run('initdb', ['-D', dir + '/data', '-A', 'trust', '-U', 'postgres']);
run('pg_ctl', ['-D', dir + '/data', '-o', `-k ${dir} -c listen_addresses= -c timezone=UTC`, '-l', dir + '/log', '-w', 'start']);
pg.types.setTypeParser(20, Number); pg.types.setTypeParser(1184, v => new Date(v.replace(' ', 'T').replace(/\+00$/, 'Z')).toISOString().replace('Z', '') && v.replace(' ', 'T').replace(/\+00$/, '+00:00'));
const pool = new pg.Pool({ host: dir, user: 'postgres', database: 'postgres', max: 20 });
const sql = async (text, values) => (await pool.query(text, values)).rows;
const T = n => 'public.stoski_delivery_' + n;

const base = readFileSync(root + '/supabase/tests/delivery-db.sh', 'utf8').match(/q <<'SQL'\n([\s\S]*?insert into stoski_delivery_quota[^\n]*\n)/)[1];
await pool.query(base);
for (const f of readdirSync(root + '/supabase/migrations').filter(f => f.includes('stoski_delivery')).sort()) await pool.query(readFileSync(root + '/supabase/migrations/' + f, 'utf8'));
// Funções de produção fora das migrações, em versão mínima
await pool.query(`create function stoski_delivery_admin() returns text language sql as $$ select 'owner' $$;
create function stoski_delivery_attempt(key text) returns boolean language sql as $$ select true $$;`);

/* ---------- R2 simulado ---------- */
const objects = new Map(), parts = new Map(), calls = { list: 0, del: 0 };
let fail = {}; let hook = null; const PAGE = { size: 1000 };
const MEDIA = {
  async list({ prefix, limit = 1000, cursor }) {
    calls.list++; if (fail.list) throw new Error('R2 list 10001');
    const keys = [...objects.keys()].filter(k => k.startsWith(prefix) && (!cursor || k > cursor)).sort(), page = keys.slice(0, Math.min(limit, PAGE.size));
    return { objects: page.map(key => ({ key, uploaded: objects.get(key) })), truncated: keys.length > page.length, cursor: page.at(-1) };
  },
  async delete(keys) {
    calls.del++; if (hook) await hook();
    const all = [].concat(keys); assert(all.length <= 1000);
    for (const [i, key] of all.entries()) { if (fail.deleteAfter !== undefined && i >= fail.deleteAfter) throw new Error('R2 delete 10001'); if (!fail.ignore?.has(key)) objects.delete(key); }
  },
  async head(key) { return objects.has(key) || key.startsWith('backup/') ? { key } : null; },
  resumeMultipartUpload: (key, id) => ({ async abort() { if (!parts.delete(key + '|' + id)) throw new Error('The specified multipart upload does not exist. (10024)'); } })
};
/* ---------- PostgREST e S3 simulados ---------- */
const typed = async (name, args) => {
  const [f] = await sql(`select proretset set, prorettype::regtype::text type from pg_proc where proname=$1`, ['stoski_delivery_' + name]);
  const names = Object.keys(args), text = `${T(name)}(${names.map((n, i) => `"${n}" := $${i + 1}`)})`, values = Object.values(args);
  if (f.type === 'void') { await sql('select ' + text, values); return null; }
  if (f.set) { const rows = await sql('select * from ' + text, values); return f.type === 'text' ? rows.map(r => Object.values(r)[0]) : rows; }
  return Object.values((await sql('select ' + text + ' v', values))[0])[0];
};
const json = (data, status = 200) => status === 204 ? new Response(null, { status }) : new Response(JSON.stringify(data), { status, headers: { 'Content-Type': 'application/json' } });
let dbDown = false;
globalThis.fetch = async (input, init = {}) => {
  const url = new URL(input);
  if (url.host.endsWith('.r2.cloudflarestorage.com')) {
    if (fail.s3) return new Response('erro', { status: 500 });
    const prefix = url.searchParams.get('prefix'); assert(url.searchParams.has('uploads') && url.searchParams.get('X-Amz-Signature'));
    return new Response('<ListMultipartUploadsResult>' + [...parts.keys()].filter(k => k.startsWith(prefix)).map(k => { const [key, id] = k.split('|'); return `<Upload><Key>${key}</Key><UploadId>${id}</UploadId></Upload>`; }).join('') + '</ListMultipartUploadsResult>');
  }
  if (dbDown) return json({}, 503);
  const name = url.pathname.replace('/rest/v1/', ''), payload = init.body ? JSON.parse(init.body) : undefined;
  try {
    if (name.startsWith('rpc/')) { const out = await typed(name.slice(4).replace('stoski_delivery_', ''), payload || {}); return out === null && !name.endsWith('purge_next') ? json(null, 204) : json(out); }
    const table = 'public.' + name, where = [], values = [];
    for (const [k, v] of url.searchParams) if (!['select', 'order', 'limit'].includes(k)) { values.push(v.replace(/^eq\./, '')); where.push(`${k}=$${values.length}`); }
    const w = where.length ? ' where ' + where.join(' and ') : '';
    if (init.method === 'POST') { const k = Object.keys(payload); return json(await sql(`insert into ${table}(${k}) values(${k.map((_, i) => '$' + (i + 1))}) returning *`, Object.values(payload)), 201); }
    if (init.method === 'PATCH') { const k = Object.keys(payload); return json(await sql(`update ${table} set ${k.map((c, i) => `${c}=$${values.length + i + 1}`)}${w} returning *`, [...values, ...Object.values(payload)])); }
    if (init.method === 'DELETE') return json(await sql(`delete from ${table}${w} returning *`, values));
    const rows = await sql(`select * from ${table}${w} order by 1`, values);
    if (name.endsWith('links')) for (const r of rows) [r.event] = await sql(`select * from ${T('events')} where id=$1`, [r.event_id]);
    if (name.endsWith('sessions')) for (const r of rows) { [r.link] = await sql(`select * from ${T('links')} where id=$1`, [r.link_id]); [r.link.event] = await sql(`select * from ${T('events')} where id=$1`, [r.link.event_id]); }
    return json(rows);
  } catch (error) { return json({ message: error.message }, error.code === 'PT409' ? 409 : 400); }
};

const worker = (await import(pathToFileURL(resolve(process.env.WORKER)))).default;
const env = { MEDIA, ASSETS: {}, SUPABASE_URL: 'https://yncspxfsvlqdnodlsosb.supabase.co', R2_BUCKET_NAME: 'stoski-films-privado', R2_ACCOUNT_ID: process.env.R2_ACCOUNT_ID, SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_teste', SUPABASE_SERVICE_KEY: 'sb_secret_teste', PIN_PEPPER: 'a'.repeat(64), R2_ACCESS_KEY_ID: 'teste', R2_SECRET_ACCESS_KEY: 'teste' };
const origin = 'https://stoski-films.infotech-io.com.br';
console.log = (l => (...a) => String(a[0]).startsWith('{') || l(...a))(console.log); console.error = console.warn = () => {};
const cron = async (hour = 5) => { const real = Date.prototype.getUTCHours; Date.prototype.getUTCHours = () => hour; try { await worker.scheduled({}, env); return 'ok'; } catch (e) { return e.message; } finally { Date.prototype.getUTCHours = real; } };
const api = async (method, path, body, headers = {}) => { const r = await worker.fetch(new Request(origin + '/api/delivery/v1' + path, { method, headers: { Authorization: 'Bearer teste', 'Content-Type': 'application/json', Origin: origin, ...headers }, body: body && JSON.stringify(body) }), env); const data = await r.json().catch(() => null); return { status: r.status, data: data?.data ?? data, cookie: r.headers.get('Set-Cookie') }; };

const [client] = await sql(`insert into ${T('clients')}(name,email) values('Cliente sintético','c@example.invalid') returning id`);
async function make({ ago = -30, files = 2, extra = 0, uploads = 0 } = {}) {
  const [ev] = await sql(`insert into ${T('events')}(client_id,title,expires_at) values($1,'sintética',now()-$2*interval '24 hours') returning id`, [client.id, ago]);
  const dirKey = `delivery/v1/${ev.id}/`;
  for (let i = 0; i < files + uploads; i++) {
    const [film] = await sql(`insert into ${T('films')}(event_id,title) values($1,$2) returning id`, [ev.id, 'f' + i]), id = crypto.randomUUID(), up = i >= files;
    await sql(`insert into ${T('files')}(id,event_id,film_id,kind,name,mime,object_key,bytes,state,upload_id) values($1,$2,$3,'original','a.mov','video/quicktime',$4,1000,$5,$6)`, [id, ev.id, film.id, dirKey + id, up ? 'uploading' : 'ready', up ? 'u' + i : null]);
    up ? parts.set(dirKey + id + '|u' + i, 1) : objects.set(dirKey + id, new Date());
  }
  for (let i = 0; i < extra; i++) objects.set(dirKey + 'derivado-' + String(i).padStart(5, '0'), new Date());
  return { id: ev.id, dirKey, count: () => [...objects.keys(), ...parts.keys()].filter(k => k.startsWith(dirKey)).length };
}
const state = async id => (await typed('overview', {})).find(e => e.id === id);
const shift = (id, days) => sql(`update ${T('events')} set expires_at=now()-$2*interval '24 hours' where id=$1`, [id, days]);
const retryNow = () => sql(`update ${T('events')} set purge_next_at=null`);
const done = async id => sql(`select details from ${T('audit')} where event_id=$1 and action='files_purged'`, [id]);
let n = 0; const test = async (name, fn) => { fail = {}; hook = null; dbDown = false; PAGE.size = 1000; await fn(); console.log(`ok ${++n} - ${name}`); };

try {
  let live;
  await test('dentro do prazo: disponível e intacta', async () => { live = await make({ ago: -10, files: 3 }); assert.equal(await cron(), 'ok'); assert.equal(live.count(), 3); assert.equal((await state(live.id)).status, 'available'); });
  await test('recém-expirada: em retenção, arquivos guardados, data de exclusão = vencimento + 30 dias', async () => { const e = await make({ ago: 0.001 }); await cron(); const s = await state(e.id); assert.equal(e.count(), 2); assert.equal(s.status, 'retention'); assert.equal(Date.parse(s.purge_at) - Date.parse(s.expires_at), 30 * 864e5); });
  await test('29 dias (e 29 d 23 h 59 min): nada é excluído', async () => { for (const ago of [29, 29.9993]) { const e = await make({ ago }); await cron(); assert.equal(e.count(), 2); assert.equal((await state(e.id)).status, 'retention'); } });
  await test('30 dias completos: exclusão definitiva e registro de auditoria', async () => { const e = await make({ ago: 30.0001 }); assert.equal(await cron(), 'ok'); assert.equal(e.count(), 0); const s = await state(e.id); assert.equal(s.status, 'purged'); assert.equal(s.purged_files, 2); assert.equal(s.purged_bytes, 2000); assert.equal((await done(e.id)).length, 1); });
  await test('prazo escolhido por Henrique: 1, 15, 90 e 400 dias seguem a mesma regra', async () => { for (const term of [1, 15, 90, 400]) { const e = await make({ ago: -term }); await cron(); assert.equal(e.count(), 2); await shift(e.id, 29.9); await cron(); assert.equal(e.count(), 2); await shift(e.id, 30.1); await cron(); assert.equal(e.count(), 0); } });
  await test('reativação durante a retenção pelo painel devolve o acesso e reinicia a contagem', async () => {
    const e = await make({ ago: 20 }); const r = await api('PATCH', '/admin/events/' + e.id, { expiresAt: new Date(Date.now() + 864e6).toISOString() }); assert.equal(r.status, 200, JSON.stringify(r)); await cron(); assert.equal((await state(e.id)).status, 'available'); assert.equal(e.count(), 2);
    assert.equal((await sql(`select 1 from ${T('audit')} where event_id=$1 and action='event_reactivated'`, [e.id])).length, 1);
    const link = await api('POST', `/admin/events/${e.id}/links`, {}); assert.equal(link.status, 200, JSON.stringify(link)); const x = await api('POST', '/access/exchange', { token: link.data.token }); assert.equal(x.status, 200);
    e.cookie = x.cookie.split(';')[0]; e.token = link.data.token; assert.equal((await api('GET', '/gallery', null, { Cookie: e.cookie })).data.files.length, 2); live.linked = e;
  });
  await test('depois do vencimento: sala, link, download, reprodução e ZIP recusados na hora', async () => {
    const e = live.linked, [f] = await sql(`select id from ${T('files')} where event_id=$1`, [e.id]); await shift(e.id, 0.0001);
    for (const p of ['/gallery', '/session', '/archive', `/files/${f.id}/download`, `/files/${f.id}/play`]) assert.equal((await api('GET', p, null, { Cookie: e.cookie })).status, 401, p);
    assert.equal((await api('POST', '/access/exchange', { token: e.token })).status, 401); assert.equal((await api('POST', `/admin/events/${e.id}/links`, {})).status, 400); assert.equal(e.count(), 2);
  });
  await test('exclui tudo: originais, derivados sem registro, chave fora da pasta e envios incompletos', async () => {
    const e = await make({ ago: 31, files: 3, extra: 4, uploads: 2 }); parts.set(e.dirKey + 'perdido|zz', 1); objects.set('legado/x.mov', new Date());
    const [film] = await sql(`insert into ${T('films')}(event_id,title) values($1,'l') returning id`, [e.id]); await sql(`insert into ${T('files')}(event_id,film_id,kind,name,mime,object_key,bytes,state) values($1,$2,'original','x','video/mp4','legado/x.mov',5,'ready')`, [e.id, film.id]);
    assert.equal(await cron(), 'ok'); assert.equal(e.count(), 0); assert(!objects.has('legado/x.mov')); for (const t of ['files', 'films', 'links']) assert.equal((await sql(`select 1 from ${T(t)} where event_id=$1`, [e.id])).length, 0);
  });
  let broken;
  await test('falha parcial: não conclui, registra o erro e mostra "falha"', async () => { broken = await make({ ago: 31, files: 5 }); fail.deleteAfter = 2; assert.notEqual(await cron(), 'ok'); assert.equal(broken.count(), 3); const s = await state(broken.id); assert.equal(s.status, 'purge_failed'); assert.match(s.purge_error, /10001/); assert.equal((await done(broken.id)).length, 0); assert.equal((await sql(`select 1 from ${T('files')} where event_id=$1`, [broken.id])).length, 5); });
  await test('nova tentativa automática respeita a espera e conclui o que faltou', async () => { assert.equal(await cron(), 'ok'); assert.equal(broken.count(), 3); await sql(`update ${T('events')} set purge_next_at=purge_next_at-interval '50 minutes' where id=$1`, [broken.id]); assert.equal(await cron(), 'ok'); assert.equal(broken.count(), 0); assert.equal((await state(broken.id)).status, 'purged'); assert.equal((await done(broken.id))[0].details.attempts, 2); });
  await test('R2 responde "ok" mas o objeto continua lá: não é dada como concluída', async () => { const e = await make({ ago: 31 }); const [k] = [...objects.keys()].filter(k => k.startsWith(e.dirKey)); fail.ignore = new Set([k]); await cron(); assert.equal((await state(e.id)).purge_error, 'objects_remaining'); fail = {}; await retryNow(); await cron(); assert.equal(e.count(), 0); });
  await test('listagem do R2 ou S3 fora do ar: falha registrada, nada dado como concluído', async () => { for (const kind of ['list', 's3']) { const e = await make({ ago: 31 }); fail = { [kind]: true }; await cron(); assert.equal((await state(e.id)).status, 'purge_failed'); fail = {}; await retryNow(); await cron(); assert.equal((await state(e.id)).status, 'purged'); } });
  await test('banco cai no meio: a reserva vence e outra execução termina', async () => { const e = await make({ ago: 31 }); hook = () => { dbDown = true; }; await cron(); dbDown = false; hook = null; assert.equal(e.count(), 0); assert.equal((await state(e.id)).status, 'purging'); await cron(); assert.equal((await state(e.id)).status, 'purging'); await sql(`update ${T('events')} set purge_lease_until=now()-interval '1 second' where id=$1`, [e.id]); assert.equal(await cron(), 'ok'); assert.equal((await state(e.id)).status, 'purged'); });
  await test('oito execuções simultâneas: cada entrega concluída uma única vez', async () => { const list = []; for (let i = 0; i < 6; i++) list.push(await make({ ago: 31 + i, files: 4 })); await Promise.all(Array.from({ length: 8 }, () => cron())); await cron(); for (const e of list) { assert.equal(e.count(), 0); assert.equal((await done(e.id)).length, 1); assert.equal((await state(e.id)).purge_attempts, 1); } });
  await test('conclusão com reserva vencida ou repetida é ignorada', async () => { const e = await make({ ago: 31 }); await typed('claim_expired', {}); const job = await typed('purge_next', {}); assert.equal(await typed('purge_done', { event: job.event, lease: crypto.randomUUID(), objects: 0 }), false); assert.equal((await state(e.id)).status, 'purging'); await sql(`update ${T('events')} set purge_lease_until=now()-interval '1 second' where id=$1`, [e.id]); await cron(); assert.equal(await typed('purge_done', { event: job.event, lease: job.lease, objects: 0 }), false); assert.equal((await done(e.id)).length, 1); });
  await test('40 corridas reais entre reativar e excluir: sempre um único vencedor, nunca entrega ativa sem arquivos', async () => {
    let won = 0, lost = 0;
    for (let i = 0; i < 40; i++) { const e = await make({ ago: 30.0001 }); const wait = ms => new Promise(r => setTimeout(r, ms)); const patch = async () => { await wait(i % 2 ? i % 5 : 0); return api('PATCH', '/admin/events/' + e.id, { expiresAt: new Date(Date.now() + 864e6).toISOString() }); }; const [r] = await Promise.all([patch(), wait(i % 2 ? 0 : i % 7).then(() => cron())]); let s = await state(e.id); if (s.status === 'purging') { await cron(); s = await state(e.id); } // linha travada no instante da reserva: fica para a execução seguinte
      if (r.status === 200) { won++; assert.equal(s.status, 'available'); assert.equal(e.count(), 2); } else { lost++; assert([404, 409].includes(r.status), String(r.status)); assert.equal(s.status, 'purged'); assert.equal(e.count(), 0); } }
    console.log(`   (reativação venceu ${won}, exclusão venceu ${lost})`); assert(won && lost);
  });
  await test('com a exclusão iniciada, reativar é recusado', async () => { const e = await make({ ago: 31 }); await typed('claim_expired', {}); assert.equal((await api('PATCH', '/admin/events/' + e.id, { expiresAt: new Date(Date.now() + 864e6).toISOString() })).status, 404); await cron(); });
  await test('arquivo usado por outra entrega vigente é preservado', async () => {
    const e = await make({ ago: 31 }), key = e.dirKey + 'compartilhado'; objects.set(key, new Date()); const [film] = await sql(`insert into ${T('films')}(event_id,title) values($1,'s') returning id`, [live.id]); await sql(`insert into ${T('files')}(event_id,film_id,kind,name,mime,object_key,bytes,state) values($1,$2,'original','s','video/mp4',$3,5,'ready')`, [live.id, film.id, key]);
    assert.equal(await cron(), 'ok'); assert(objects.has(key)); assert.equal(e.count(), 1); assert.equal((await state(e.id)).status, 'purged'); assert.equal(live.count(), 3);
  });
  await test('coleção grande: 25.000 objetos em lotes de até 1.000', async () => { const e = await make({ ago: 31, files: 200, extra: 24800 }); const before = { ...calls }; assert.equal(await cron(), 'ok'); assert.equal(e.count(), 0); assert.equal((await done(e.id))[0].details.objects, 25000); console.log(`   (${calls.del - before.del} exclusões, ${calls.list - before.list} listagens)`); });
  await test('varredura de órfãos: remove só objeto antigo, sem registro e de entrega conhecida', async () => { const old = new Date(Date.now() - 3 * 864e5), k = live.dirKey; objects.set(k + 'orfao', old); objects.set(k + 'recente', new Date()); objects.set('delivery/v1/' + crypto.randomUUID() + '/desconhecido', old); for (const key of [...objects.keys()].filter(x => x.startsWith(k) && !/orfao|recente/.test(x))) objects.set(key, old); await cron(6); assert(!objects.has(k + 'orfao')); assert(objects.has(k + 'recente')); assert.equal([...objects.keys()].filter(x => x.endsWith('desconhecido')).length, 1); assert.equal(live.count(), 4); objects.delete(k + 'recente'); });
  await test('sem órfãos: toda pasta de entrega excluída está vazia', async () => { await retryNow(); await cron(); for (const e of await typed('overview', {})) if (e.status === 'purged') assert.equal([...objects.keys(), ...parts.keys()].filter(k => k.startsWith(`delivery/v1/${e.id}/`) && !k.endsWith('compartilhado')).length, 0); });
  await test('entregas anteriores: encerrada antes da mudança é finalizada; exclusão manual não espera 30 dias', async () => { const e = await make({ ago: -40 }); assert.equal((await api('DELETE', '/admin/events/' + e.id)).status, 200); assert.equal((await state(e.id)).purge_reason, 'manual'); await sql(`alter table ${T('events')} disable trigger user`); const old = await make({ ago: -40, files: 0 }); await sql(`update ${T('events')} set deleting=true, purge_reason=null where id=$1`, [old.id]); await sql(`alter table ${T('events')} enable trigger user`); assert.equal(await cron(), 'ok'); assert.equal(e.count(), 0); assert.equal((await state(old.id)).status, 'purged'); });
  await test('nome e e-mail continuam guardados (exclusão de dados pessoais desligada)', async () => { assert.equal((await sql(`select metadata_grace_days g from ${T('quota')}`))[0].g, null); assert.equal((await sql(`select count(*) c from ${T('clients')}`))[0].c, 1); });
  await test('exclusão avulsa e envio abandonado seguem funcionando', async () => { const e = await make({ ago: -5, files: 2, uploads: 1 }); const [f] = await sql(`select id from ${T('files')} where event_id=$1 and state='ready'`, [e.id]); assert.equal((await api('DELETE', '/admin/files/' + f.id)).status, 200); await sql(`update ${T('files')} set expires_at=now()-interval '1 day' where event_id=$1 and state='uploading'`, [e.id]); assert.equal(await cron(), 'ok'); assert.equal(e.count(), 1); });
  console.log('TODOS OS TESTES DE RETENÇÃO PASSARAM');
} catch (error) { console.log(`FALHOU no teste ${n + 1}: ${error.stack}`); process.exitCode = 1; } finally { await pool.end(); run('pg_ctl', ['-D', dir + '/data', '-m', 'immediate', 'stop']); rmSync(dir, { recursive: true, force: true }); }
