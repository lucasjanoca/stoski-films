import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './index.mjs';

test('multipart interrompido pode listar partes, retomar, concluir e cancelar', async t => {
  const id = '00000000-0000-4000-8000-000000000010';
  const eventId = '00000000-0000-4000-8000-000000000011';
  const etag = 'f'.repeat(32);
  const admin = 'https://preview.example/api/delivery/v1/admin/uploads/';
  const status = { id, event_id: eventId, name: 'test.mp4', kind: 'web', bytes: 4, mime: 'video/mp4',
    object_key: 'delivery/v1/' + eventId + '/' + id, expires_at: new Date(Date.now() + 3600000).toISOString() };
  let file;
  let object;
  let partStored = false;
  let aborted = false;
  const env = { SUPABASE_URL: 'https://db.example', SUPABASE_PUBLISHABLE_KEY:'fixture', SUPABASE_SERVICE_KEY:'fixture', R2_ACCOUNT_ID: 'preview-account', R2_BUCKET_NAME: 'private-test',
    R2_ACCESS_KEY_ID: 'example-id', R2_SECRET_ACCESS_KEY: 'example-secret',
    MEDIA: {
      async createMultipartUpload(key) {
        assert.equal(key, status.object_key);
        return { uploadId: 'fake-upload-id', async abort() { aborted = true; } };
      },
      async head() { return object; },
      resumeMultipartUpload(key, uploadId) {
        assert.equal(key, status.object_key);
        assert.equal(uploadId, 'fake-upload-id');
        return {
          async complete(parts) {
            assert.deepEqual(parts, [{ partNumber: 1, etag }]);
            if (!partStored) throw new Error('Missing part');
            object = { size: 4 };
            return object;
          },
          async abort() { aborted = true; },
        };
      },
      async delete(key) { assert.equal(key, status.object_key); object = null; },
    },
  };
  t.mock.method(globalThis, 'fetch', async (input, options) => {
    const url = new URL(input);
    if (url.hostname.endsWith('.r2.cloudflarestorage.com')) {
      assert.equal(url.searchParams.get('uploadId'), 'fake-upload-id');
      assert.equal(url.searchParams.get('part-number-marker'), '0');
      return new Response(`<ListPartsResult>${partStored ? `<Part><PartNumber>1</PartNumber><ETag>"${etag}"</ETag><Size>4</Size></Part>` : ''}</ListPartsResult>`);
    }
    const resource = url.pathname.split('/').at(-1);
    if (resource === 'stoski_delivery_admin') return Response.json('editor');
    if (resource === 'stoski_delivery_reserve') {
      file = { ...status, state: 'reserved' };
      return Response.json(file);
    }
    if (resource === 'stoski_delivery_events') return Response.json([{ expires_at: status.expires_at, deleting: false }]);
    if (resource === 'stoski_delivery_files') {
      if (options.method === 'DELETE') {
        file = null;
        return Response.json([]);
      }
      if (options.method === 'PATCH') {
        if (url.searchParams.get('state') !== 'eq.' + file.state) return Response.json([]);
        Object.assign(file, JSON.parse(options.body));
      }
      return Response.json(file ? [file] : []);
    }
    if (resource === 'stoski_delivery_audit') return Response.json([]);
    throw new Error('Unexpected API call ' + resource);
  });
  async function call(path, data, method = data === undefined ? 'GET' : 'POST') {
    const response = await worker.fetch(new Request(admin + path, {
      method, headers: { Authorization: 'Bearer fake.jwt', 'Content-Type': 'application/json' },
      body: data === undefined ? undefined : JSON.stringify(data),
    }), env);
    return { status: response.status, body: await response.json() };
  }
  const init = { eventId, title: 'Teste', kind: 'web', name: 'test.mp4', mime: 'video/mp4', bytes: 4 };
  assert.equal((await call('init', init)).body.data.state, 'uploading');
  const urlResponse = await call(id + '/parts', { partNumber: 1, md5: 'CYiQ3eBp6autY/GaDZ4fMg==' });
  assert.equal(urlResponse.status, 200);
  const signed = new URL(urlResponse.body.data.url);
  assert.equal(signed.searchParams.get('X-Amz-SignedHeaders'), 'content-length;content-md5;host');
  assert.equal(signed.searchParams.get('X-Amz-Expires'), '300');
  assert.deepEqual((await call(id + '?after=0')).body.data.parts, []);
  partStored = true;
  assert.deepEqual((await call(id + '?after=0')).body.data.parts, [{ partNumber: 1, etag, bytes: 4 }]);
  const complete = { parts: [{ partNumber: 1, etag }] };
  assert.equal((await call(id + '/complete', complete)).status, 200);
  assert.equal((await call(id + '/complete', complete)).status, 200);
  assert.equal((await call(id)).body.data.state, 'ready');
  assert.equal((await call(id + '/abort', undefined, 'POST')).status, 409);
  assert.equal((await call('init', init)).status, 200);
  assert.equal((await call(id + '/abort', undefined, 'POST')).status, 200);
  assert.equal(aborted, true);
  assert.equal((await call(id)).status, 404);
  env.MEDIA.createMultipartUpload = async () => { throw Error('offline'); };
  assert.equal((await call('init', init)).status, 503);
  assert.equal(file, null, 'falha inicial do R2 libera a reserva');
});
