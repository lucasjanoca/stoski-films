const { Client } = require('pg');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const socket = process.env.STOSKI_TEST_PG_SOCKET;
assert.ok(socket?.startsWith('/tmp/'), 'Informe o socket Unix de um PostgreSQL descartável em /tmp.');
const settings = { host: socket, port: Number(process.env.STOSKI_TEST_PG_PORT || '5432'), database: 'postgres' };
const root = require('node:path').resolve(__dirname, '../..');
const fixture = fs.readFileSync(require('node:path').join(__dirname, 'test/supabase-fixture.sql'), 'utf8');
const migrations = fs.readdirSync(root + '/supabase/migrations').sort();
async function main() {
  const [a,b,observer] = [new Client(settings), new Client(settings), new Client(settings)];
  try {
    await Promise.all([a.connect(), b.connect(), observer.connect()]);
    const { rows: [state] } = await observer.query(
      "select to_regnamespace('auth') is null and to_regnamespace('storage') is null as empty"
    );
    assert.ok(state.empty, 'O teste precisa de um cluster local recém-inicializado.');
    await observer.query(fixture);
    for (const name of migrations) await observer.query(fs.readFileSync(root + '/supabase/migrations/' + name, 'utf8'));
    const newEvent = () => observer.query("select (public.stoski_delivery_new_event('Cliente','Evento',null)).id");
    const [eventA, eventB] = [(await newEvent()).rows[0].id, (await newEvent()).rows[0].id];
    await observer.query('update public.stoski_delivery_quota set max_bytes=10');
    await a.query('begin');
    const sql = "select * from public.stoski_delivery_reserve($1,null,'Filme','original','film.mp4','video/mp4',6)";
    await a.query(sql,[eventA]);
    const waiting = b.query(sql,[eventB]).then(() => null, e => e.code);
    async function lock() {
      for (let i = 0; i < 100; i++) {
        const result = await observer.query('select wait_event_type from pg_stat_activity where pid=$1',[b.processID]);
        if (result.rows[0].wait_event_type === 'Lock') return;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      throw new Error('A segunda conexão não aguardou o lock.');
    }
    await lock();
    await a.query('commit');
    assert.equal(await waiting,'PT413');
    assert.equal((await observer.query('select count(*) from public.stoski_delivery_files')).rows[0].count,'1');
    console.log('PASS: reservas concorrentes em conexões reais bloquearam e apenas uma consumiu a cota.');
    await observer.query(`
      insert into auth.users(id,email,email_confirmed_at) values
        (gen_random_uuid(),'owner-a@example.test',now()), (gen_random_uuid(),'owner-b@example.test',now());
      insert into public.stoski_admins(email,role) values
        ('owner-a@example.test','owner'),('owner-b@example.test','owner');`);
    await a.query('begin');
    await a.query("update public.stoski_admins set active=false where email='owner-a@example.test'");
    const demote = b.query("update public.stoski_admins set active=false where email='owner-b@example.test'").then(() => null, e => e.code);
    await lock();
    await a.query('commit');
    assert.equal(await demote,'P0001');
    assert.equal((await observer.query("select count(*) from public.stoski_admins where active and role='owner'")).rows[0].count,'1');
    console.log('PASS: duas desativações concorrentes preservaram um proprietário ativo.');
  } finally {
    await Promise.allSettled([a.end(),b.end(),observer.end()]);
  }
}
main().catch(error => { console.error(error.message); process.exitCode=1; });
