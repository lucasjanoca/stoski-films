import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { after, before, test } from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const db = new PGlite();
const user = '10000000-0000-4000-8000-000000000000';
const session = '20000000-0000-4000-8000-000000000000';
const editor = '30000000-0000-4000-8000-000000000000';
before(async () => {
  await db.exec(await readFile(new URL('./test/supabase-fixture.sql', import.meta.url), 'utf8'));
  for (const migration of ['20261209060900_stoski_cms_baseline.sql', '20261209061000_stoski_cms_security.sql', '20261209061100_stoski_delivery.sql', '20261214212232_stoski_release_authorization.sql', '20261214213238_stoski_owner_guard.sql']) {
    await db.exec(await readFile(new URL('../../supabase/migrations/' + migration, import.meta.url), 'utf8'));
  }
  await db.exec(`
    insert into auth.users values ('${user}','owner@example.test',now()), ('${editor}','editor@example.test',now());
    insert into auth.sessions values ('${session}','${user}');
    insert into public.stoski_admins(email,role) values ('owner@example.test','owner'), ('editor@example.test','editor');
    insert into storage.objects(name,bucket_id) values('uploads/test.jpg','stoski-media');
  `);
});
after(async () => db.close());

async function claims(tx, role, sub, aal) {
  await tx.exec('set local role ' + role);
  await tx.query("select set_config('request.jwt.claims',$1,true)", [JSON.stringify({ sub, aal, session_id: session })]);
}

test('RLS e grants negam leitura direta e RPC privilegiada ao navegador', async () => {
  for (const role of ['anon','authenticated']) {
    await assert.rejects(db.transaction(async tx => {
      await claims(tx, role, editor, 'aal2');
      await tx.query('select * from public.stoski_delivery_events');
    }), { code: '42501' });
    await assert.rejects(db.transaction(async tx => {
      await claims(tx, role, editor, 'aal2');
      await tx.query("select public.stoski_delivery_new_event('Cliente','Evento',null)");
    }), { code: '42501' });
  }
});

test('MFA valida AAL, fator verificado e sessão pertencente ao administrador', async () => {
  await assert.rejects(db.query('select private.stoski_enable_mfa()'), { code: 'P0001' });
  await db.query("insert into auth.mfa_factors values($1,'verified')", [user]);
  await assert.rejects(db.transaction(async tx => {
    await tx.query("update public.stoski_admins set role='owner' where user_id=$1", [editor]);
    await tx.query('select private.stoski_enable_mfa()');
  }), {code:'P0001'});
  assert.equal((await db.query("select has_column_privilege('authenticated','public.stoski_admins','user_id','update') as rebind")).rows[0].rebind,false);
  await db.query('select private.stoski_enable_mfa()');
  for (const [sub, aal, expected] of [[user,'aal1',null], [editor,'aal2',null], [user,'aal2','owner']]) {
    await db.transaction(async tx => {
      await claims(tx, 'authenticated', sub, aal);
      const { rows } = await tx.query('select public.stoski_delivery_admin() as role');
      assert.equal(rows[0].role, expected);
    });
  }
  await db.transaction(async tx => {
    await claims(tx, 'anon', undefined, 'aal1');
    assert.equal((await tx.query('select * from storage.objects')).rows.length, 0);
  });
  await db.transaction(async tx => {
    await claims(tx, 'authenticated', user, 'aal2');
    assert.equal((await tx.query('select * from storage.objects')).rows.length, 1);
  });
  for (const change of [
    "update auth.sessions set not_after=now()-interval '1 minute'",
    "update auth.users set banned_until=now()+interval '1 hour'",
    "update auth.users set deleted_at=now()",
    "update auth.users set is_anonymous=true",
  ]) {
    await db.transaction(async tx => {
      await tx.exec(change);
      await claims(tx, 'authenticated', user, 'aal2');
      assert.equal((await tx.query('select public.stoski_delivery_admin() as role')).rows[0].role, null);
      await tx.rollback();
    });
  }
  await assert.rejects(db.query("update public.stoski_admins set active=false where role='owner'"), { code: 'P0001' });
});

test('publicação exige MFA e rejeita gravação com revisão obsoleta', async () => {
  await assert.rejects(db.transaction(async tx => {
    await claims(tx, 'authenticated', user, 'aal1');
    await tx.query("select * from public.stoski_publish(1,'{}')");
  }), { code: '42501' });
  await assert.rejects(db.transaction(async tx => {
    await claims(tx, 'authenticated', user, 'aal2');
    await tx.query("update public.stoski_site_config set data='{}' where id=1");
  }), { code: '42501' });
  await db.transaction(async tx => {
    await claims(tx, 'authenticated', user, 'aal2');
    const { rows } = await tx.query('select * from public.stoski_publish(1,$1)', ['{"ok":true}']);
    assert.equal(rows[0].revision, 2);
  });
  await assert.rejects(db.transaction(async tx => {
    await claims(tx, 'authenticated', user, 'aal2');
    await tx.query("select * from public.stoski_publish(1,'{}')");
  }), { code: 'PT409' });
});

test('cota, integridade entre eventos, PIN e expiração prorrogada no PostgreSQL', async () => {
  const newEvent = async () => (await db.query("select (public.stoski_delivery_new_event('Cliente','Evento',null)).id")).rows[0].id;
  const event = await newEvent();
  const other = await newEvent();
  const reserve = (eventId, film, bytes) => db.query(
    "select * from public.stoski_delivery_reserve($1,$2,'Título','original','filme.mp4','video/mp4',$3)",
    [eventId, film, bytes]);
  await assert.rejects(reserve(event, null, 1), { code: 'PT413' });
  await db.query('update public.stoski_delivery_quota set max_bytes=10');
  const reservation = await db.query("select * from public.stoski_delivery_reserve($1,null,'Título','original','filme.mp4','video/mp4',6)", [event]);
  await assert.rejects(reserve(other, null, 6), { code: 'PT413' });
  await assert.rejects(reserve(other, reservation.rows[0].film_id, 1), { code: 'PT404' });
  const token = 'a'.repeat(64), pin = 'b'.repeat(64), sessionHash = 'c'.repeat(64);
  const { rows: [link] } = await db.query(
    "insert into public.stoski_delivery_links(event_id,token_hash,pin_hash,expires_at) values($1,$2,$3,now()+interval '1 hour') returning id",
    [event, token, pin]);
  await db.query("insert into public.stoski_delivery_sessions values($1,$2,false,now()+interval '5 minutes')", [sessionHash, link.id]);
  for (let attempt=0; attempt < 5; attempt++) {
    const { rows } = await db.query('select public.stoski_delivery_verify($1,$2) as success', [sessionHash, token]);
    assert.equal(rows[0].success, false);
  }
  assert.equal((await db.query('select public.stoski_delivery_verify($1,$2) as success', [sessionHash, pin])).rows[0].success, false);
  await db.query("update public.stoski_delivery_events set expires_at=now()-interval '1 day' where id=any($1::uuid[])", [[event, other]]);
  await db.query("update public.stoski_delivery_events set expires_at=now()+interval '1 day' where id=$1", [other]);
  await db.query('select public.stoski_delivery_claim_expired()');
  const { rows } = await db.query('select id from public.stoski_delivery_events where deleting');
  assert.deepEqual(rows, [{ id: event }]);
});
