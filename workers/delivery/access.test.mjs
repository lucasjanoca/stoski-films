import assert from 'node:assert/strict';
import { after, before, test } from 'node:test';
import worker, { parseRange } from './index.mjs';
import { digest } from './s3.mjs';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js/index-native.js';

const origin = 'https://preview.example';
const prefix = '/api/delivery/v1';
const eventA = '00000000-0000-4000-8000-000000000001';
const eventB = '00000000-0000-4000-8000-000000000002';
const fileId = '00000000-0000-4000-8000-000000000003';
const good = 'a'.repeat(64);
const linkToken = 'b'.repeat(64);
const invalid = 'c'.repeat(64);
const end = new Date(Date.now() + 3600000).toISOString();
const session = { verified: true, expires_at: end, link: {
  expires_at: end, revoked_at: null, event: { id: eventA, expires_at: end, deleting: false },
}};
const link = { id: 'link', event_id: eventA, expires_at: end, revoked_at: null, event: session.link.event };
const file = { id: fileId, event_id: eventB, state: 'ready', kind: 'web', mime: 'video/mp4',
  bytes: 4, object_key: 'private/object', name: 'filme.mp4' };
const env = { SUPABASE_URL: 'https://db.example', SUPABASE_PUBLISHABLE_KEY:'fixture', SUPABASE_SERVICE_KEY:'fixture', PIN_PEPPER: 'test-key',
  MEDIA: { async get(key, { range } = {}) {
    assert.equal(key, file.object_key);
    const data = new Uint8Array([1,2,3,4]);
    if (file.kind === 'original') return {size: data.length, body:new Blob([data]).stream()};
    return { body: range ? data.slice(range.offset, range.offset + range.length) : data };
  }} };
const realFetch = globalThis.fetch;
let role;
let storageReads = 0;
let attemptsAllowed = true;
let goodHash;
let linkHash;
before(async () => {
  goodHash = await digest(good);
  linkHash = await digest(linkToken);
  globalThis.fetch = async (input, options) => {
    const url = new URL(input);
    const table = url.pathname.split('/').at(-1);
    if (table === 'stoski_delivery_admin') return Response.json(role || null);
    if (table === 'stoski_delivery_attempt') return Response.json(attemptsAllowed);
    if (table === 'stoski_delivery_verify') return Response.json(false);
    if (table === 'stoski_delivery_sessions') {
      if (options.method === 'POST') {
        const data = JSON.parse(options.body);
        assert.match(data.token_hash, /^[0-9a-f]{64}$/);
        return Response.json([{}]);
      }
      return Response.json(url.searchParams.get('token_hash') === 'eq.' + goodHash ? [session] : []);
    }
    if (table === 'stoski_delivery_links') {
      return Response.json(url.searchParams.get('token_hash') === 'eq.' + linkHash ? [link] : []);
    }
    if (table === 'stoski_delivery_files') {
      storageReads++;
      const matches = url.searchParams.get('event_id') === 'eq.' + file.event_id;
      return Response.json(matches ? [file] : []);
    }
    if (table === 'stoski_delivery_audit') return Response.json([]);
    throw new Error('Unexpected API call ' + table);
  };
});
after(() => { globalThis.fetch = realFetch; });

function call(path, { token, payload, headers = {}, method } = {}) {
  if (token) headers.Cookie = '__Host-stoski_delivery=' + token;
  if (payload) Object.assign(headers, { Origin: origin, 'Content-Type': 'application/json' });
  return worker.fetch(new Request(origin + prefix + path, {
    headers, method: method || (payload ? 'POST' : 'GET'), body: payload && JSON.stringify(payload),
  }), env);
}
async function expect(path, status, code, options) {
  const response = await call(path, options);
  assert.equal(response.status, status);
  assert.equal((await response.json()).error.code, code);
}

test('sessão ausente ou inválida e token de link inválido', async () => {
  await expect('/session', 401, 'SESSION_REQUIRED');
  await expect('/session', 401, 'SESSION_INVALID', { token: invalid });
  await expect('/access/exchange', 401, 'LINK_INVALID', { payload: { token: invalid } });
});

test('troca válida emite cookie seguro e sessão nunca contém token no JSON', async () => {
  const res = await call('/access/exchange', { payload: { token: linkToken } });
  assert.equal(res.status, 200);
  assert.match(res.headers.get('Set-Cookie'), /^__Host-stoski_delivery=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict;/);
  assert.deepEqual(await res.json(), { data: { pinRequired: false } });
});

test('link expirado ou revogado bloqueia troca e sessão existente', async () => {
  link.expires_at = session.link.expires_at = '2001-01-01';
  await expect('/access/exchange', 401, 'LINK_INVALID', { payload: { token: linkToken } });
  await expect('/session', 401, 'SESSION_INVALID', { token: good });
  link.expires_at = session.link.expires_at = end;
  link.revoked_at = session.link.revoked_at = end;
  await expect('/access/exchange', 401, 'LINK_INVALID', { payload: { token: linkToken } });
  await expect('/session', 401, 'SESSION_INVALID', { token: good });
  link.revoked_at = session.link.revoked_at = null;
});

test('PIN pendente, incorreto e limitação de tentativas', async () => {
  session.verified = false;
  await expect('/gallery', 403, 'PIN_REQUIRED', { token: good });
  await expect('/access/verify-pin', 403, 'PIN_INVALID_OR_LOCKED', { token: good, payload: { pin: '123456' } });
  attemptsAllowed = false;
  await expect('/access/exchange', 429, 'RATE_LIMITED', { payload: { token: linkToken } });
  attemptsAllowed = true;
  session.verified = true;
});

test('IDOR bloqueia outro evento e Range transmite somente bytes pedidos', async () => {
  const path = '/files/' + fileId + '/download';
  storageReads = 0;
  await expect(path, 401, 'SESSION_REQUIRED');
  assert.equal(storageReads, 0);
  await expect(path, 404, 'NOT_FOUND', { token: good });
  session.link.event.id = eventB;
  const res = await call(path, { token: good, headers: { Range: 'bytes=1-2' } });
  assert.equal(res.status, 206);
  assert.equal(res.headers.get('Content-Range'), 'bytes 1-2/4');
  assert.deepEqual([...new Uint8Array(await res.arrayBuffer())], [2,3]);
  const res416 = await call(path, { token: good, headers: { Range: 'bytes=5-' } });
  assert.equal(res416.status, 416);
  assert.equal(res416.headers.get('Content-Range'), 'bytes */4');
  assert.deepEqual(parseRange('bytes=-2', 4), { offset: 2, length: 2 });
  assert.equal(parseRange('bytes=0-1,2-3', 4), false);
  assert.equal((await call('/files/' + fileId + '/play', { token: good, headers: { Range: 'bytes=0-0' } })).status, 206);
  assert.equal((await call('/archive', { token: good })).status, 404);
  session.link.event.id = eventA;
});

test('rota de ZIP usa só originais do evento autorizado e bloqueia revogação', async () => {
  file.kind = 'original';
  try {
    await expect('/archive', 404, 'NOT_FOUND', { token:good });
    session.link.event.id = eventB;
    const res = await call('/archive', { token:good });
    assert.equal(res.status,200);
    assert.equal(res.headers.get('Content-Type'),'application/zip');
    const zip = new ZipReader(new Uint8ArrayReader(new Uint8Array(await res.arrayBuffer())), {useWebWorkers:false});
    const entries = await zip.getEntries();
    assert.equal(entries.length,1);
    assert.deepEqual([...await entries[0].getData(new Uint8ArrayWriter(), {checkSignature:true})], [1,2,3,4]);
    await zip.close();
    session.link.revoked_at = end;
    await expect('/archive', 401, 'SESSION_INVALID', { token:good });
  } finally {
    session.link.revoked_at = null;
    session.link.event.id = eventA;
    file.kind = 'web';
  }
});

test('API administrativa rejeita AAL1 e impede escalada de editor', async () => {
  await expect('/admin/events', 401, 'ADMIN_AUTH_REQUIRED');
  const headers = { Authorization: 'Bearer test.jwt' };
  await expect('/admin/events', 403, 'ADMIN_MFA_OR_ROLE_REQUIRED', { headers });
  role = 'editor';
  await expect('/admin/files/' + fileId, 403, 'OWNER_REQUIRED', { headers, method: 'DELETE' });
  role = null;
});
