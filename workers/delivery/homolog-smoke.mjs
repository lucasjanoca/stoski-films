import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { performance } from 'node:perf_hooks';

const origin = 'https://stoski-delivery-homolog.lucas-janoca.workers.dev';
const base = origin + '/api/delivery/v1';
const token = process.env.STOSKI_HOMOLOG_OWNER_TOKEN;
const storage = process.argv.includes('--storage');
const timing = [];

async function request(path, expected, { method = 'GET', data, headers = {} } = {}) {
  const started = performance.now();
  const response = await fetch(base + path, {
    method, redirect: 'error', headers: {
      ...headers, ...(data === undefined ? {} : { Origin: origin, 'Content-Type': 'application/json' }),
    }, body: data === undefined ? undefined : JSON.stringify(data),
  });
  timing.push(performance.now() - started);
  assert.equal(response.status, expected, method + ' ' + path);
  assert.match(response.headers.get('Content-Security-Policy') || '', /frame-ancestors 'none'/);
  assert.equal(response.headers.get('X-Frame-Options'), 'DENY');
  assert.match(response.headers.get('Strict-Transport-Security') || '', /max-age=31536000/);
  assert.match(response.headers.get('Cache-Control') || '', /no-store/);
  const type = response.headers.get('Content-Type') || '';
  return {
    response, value: type.includes('application/json')
      ? await response.json() : Buffer.from(await response.arrayBuffer()),
  };
}
const admin = { Authorization: 'Bearer ' + token };
function post(path, data, expected = 200, headers = admin) {
  return request(path, expected, { method: 'POST', data, headers });
}
function sessionCookie(response) {
  const cookie = response.headers.get('Set-Cookie') || '';
  assert.match(cookie, /^__Host-stoski_delivery=[a-f0-9]{64}; Path=\/; Secure; HttpOnly; SameSite=Strict;/);
  return { Cookie: cookie.split(';', 1)[0] };
}

assert.equal((await request('/session', 401)).value.error.code, 'SESSION_REQUIRED');
assert.equal((await request('/admin/events', 401)).value.error.code, 'ADMIN_AUTH_REQUIRED');
assert.equal((await request('/session', 401, { headers: { Cookie: '__Host-stoski_delivery=bad' } }))
  .value.error.code, 'SESSION_REQUIRED');
console.log('PASS HTTP sem sessão e cabeçalhos de segurança');

if (storage) {
  assert.ok(token, 'Defina STOSKI_HOMOLOG_OWNER_TOKEN com token AAL2 fictício.');
  const stage = (await request('/admin/storage', 200, { headers: admin })).value.data;
  const sample = Buffer.from('STOSKI HOMOLOG - fixture fictícia de poucos bytes\n');
  assert.ok(stage.limitBytes - stage.committedBytes - stage.reservedBytes >= sample.length * 2,
    'Cota de homologação insuficiente.');
  const created = [];
  try {
    const { value: { data: first } } = await post('/admin/events', {
      title: 'QA entrega ' + crypto.randomUUID(), clientName: 'Cliente fictício A',
    });
    created.push(first.id);
    const { value: { data: second } } = await post('/admin/events', {
      title: 'QA isolamento ' + crypto.randomUUID(), clientName: 'Cliente fictício B',
    });
    created.push(second.id);
    const { value: { data: upload } } = await post('/admin/uploads/init', {
      eventId: first.id, title: 'QA arquivo', name: 'qa-ficticio.mp4',
      kind: 'web', mime: 'video/mp4', bytes: sample.length,
    });
    const partPath = '/admin/uploads/' + upload.id;
    const signed = await post(partPath + '/parts', {
      partNumber: 1, md5: createHash('md5').update(sample).digest('base64'),
    });
    const target = new URL(signed.value.data.url);
    assert.equal(target.protocol, 'https:');
    assert.ok(target.hostname.endsWith('.r2.cloudflarestorage.com') &&
      target.pathname.startsWith('/stoski-delivery-homolog/'), 'PUT deve ficar no bucket isolado.');
    const put = await fetch(target, { method: 'PUT', body: sample, headers: signed.value.data.headers, redirect: 'error' });
    assert.equal(put.status, 200, 'PUT assinado R2');
    const etag = put.headers.get('ETag');
    assert.ok(etag, 'R2 deve devolver ETag');
    const listed = await request(partPath + '?after=0', 200, { headers: admin });
    assert.equal(listed.value.data.parts[0].bytes, sample.length);
    const complete = await post(partPath + '/complete', { parts: [{ partNumber: 1, etag }] });
    assert.equal(complete.value.data.bytes, sample.length);
    const { value: { data: link } } = await post('/admin/events/' + first.id + '/links', { pin: '407619' });
    const exchanged = await post('/access/exchange', { token: link.token }, 200, {});
    const pending = sessionCookie(exchanged.response);
    await post('/access/verify-pin', { pin: '407618' }, 403, pending);
    const verified = await post('/access/verify-pin', { pin: '407619' }, 200, pending);
    const cookie = sessionCookie(verified.response);
    const media = '/files/' + complete.value.data.id;
    const range = await request(media + '/play', 206, { headers: { ...cookie, Range: 'bytes=1-5' } });
    assert.deepEqual(range.value, sample.subarray(1, 6));
    assert.equal(range.response.headers.get('Content-Range'), 'bytes 1-5/' + sample.length);
    assert.deepEqual((await request(media + '/download', 200, { headers: cookie })).value, sample);
    assert.equal((await request('/archive', 501, { headers: cookie })).value.error.code, 'ARCHIVE_DISABLED');
    const { value: { data: unrelated } } = await post('/admin/events/' + second.id + '/links', {});
    const other = sessionCookie((await post('/access/exchange', { token: unrelated.token }, 200, {})).response);
    await request(media + '/download', 404, { headers: other });
    await post('/admin/links/' + link.id + '/revoke', {});
    await request(media + '/download', 401, { headers: cookie });
    console.log('PASS R2 PUT assinado, retomada, integridade, cookie, PIN, Range, IDOR, revogação e ZIP desabilitado');
  } finally {
    for (const id of created) await request('/admin/events/' + id, 200, { method: 'DELETE', headers: admin });
  }
}
timing.sort((a,b) => a-b);
console.log(JSON.stringify({ workerRequests: timing.length, medianHttpMs: Math.round(timing[Math.floor(timing.length / 2)]),
  maxHttpMs: Math.round(timing.at(-1)) }));
