// Targeted large-file regression; Node.js 22+; no network, credentials or R2 writes.
// Run: node --test delivery/tests/large-upload.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, closeSync, openSync, readSync, truncateSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MultipartUpload, PartError, pendingStore, xhrPut } from '../js/admin/uploader.js';
import { UPLOAD } from '../js/admin/config.js?v=20261221-retomada';
import { MAX_FILE_BYTES, validateUpload } from '../js/admin/upload-rules.js';

const SIZE = 49_900_000_000; // 49.9 decimal GB
const PART = 64 * 1024 * 1024; // example part size from the frontend contract
const COUNT = Math.ceil(SIZE / PART);
const storage = new Map();
globalThis.window = new EventTarget();
globalThis.localStorage = {
  getItem: key => storage.get(key) ?? null,
  setItem: (key, value) => storage.set(key, value)
};

test('decimal 50 GB file and 500 GB quota boundaries', () => {
  const file = size => ({ name: 'fixture.mov', size });
  const quota = { quota_bytes: 500_000_000_000, used_bytes: 450_000_000_000, reserved_bytes: 0 };
  assert.equal(MAX_FILE_BYTES, 50_000_000_000);
  assert.equal(validateUpload(file(SIZE), 'original', quota).ok, true);
  assert.equal(validateUpload(file(MAX_FILE_BYTES), 'original', quota).ok, true);
  assert.equal(validateUpload(file(MAX_FILE_BYTES + 1), 'original', quota).ok, false);
  assert.equal(validateUpload(file(MAX_FILE_BYTES), 'original', { ...quota, reserved_bytes: 1 }).ok, false);
});

test('49.9 GB initialization, resume from server parts, renewed signed URL and ordered completion (mock API)', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'stoski-large-upload-'));
  const filename = join(dir, 'fixture.mov');
  let first, resumed;
  try {
    // Sparse file: real logical length, without allocating 49.9 GB of physical storage.
    closeSync(openSync(filename, 'w'));
    truncateSync(filename, SIZE);
    assert.equal(statSync(filename).size, SIZE);
    // Read selected file ranges explicitly: no full-file allocation and no Node
    // openAsBlob size truncation on sparse files larger than 4 GiB.
    const file = {
      name: 'fixture.mov', type: 'video/quicktime', size: statSync(filename).size,
      lastModified: 1767225600000,
      slice(start, end) {
        const buf = Buffer.alloc(end - start);
        const fd = openSync(filename, 'r');
        try { assert.equal(readSync(fd, buf, 0, buf.length, start), buf.length); }
        finally { closeSync(fd); }
        return new Blob([buf]);
      }
    };
    const initPayloads = [];
    first = new MultipartUpload({
      file, eventId: 'synthetic', kind: 'original', title: 'Synthetic fixture',
      api: { post: async (path, body) => {
        assert.equal(path, '/admin/uploads/init');
        initPayloads.push(body);
        return { upload_id: 'synthetic-upload', part_size_bytes: PART, part_count: COUNT };
      }},
      putPart: async () => { throw new Error('Unexpected transfer during initialization'); }
    });
    first.addEventListener('change', ({ detail }) => {
      if (detail.state === 'uploading') first.pause();
    });
    await first.start();
    assert.equal(first.state, 'paused');
    assert.equal(first.partCount, COUNT);
    assert.equal(initPayloads.length, 1);
    assert.equal(initPayloads[0].size_bytes, SIZE);
    const record = pendingStore.all().find(x => x.uploadId === 'synthetic-upload');
    assert.equal(record.size, SIZE);
    first._cleanup();

    const missing = [Math.floor(COUNT / 2), COUNT];
    const length = n => Math.min(PART, SIZE - (n - 1) * PART);
    const serverParts = Array.from({ length: COUNT }, (_, i) => i + 1)
      .filter(n => !missing.includes(n))
      .map(n => ({ part_number: n, etag: 'fixture-' + n, size_bytes: length(n) }));
    const signatures = [], puts = [], completed = [];
    const api = {
      get: async path => {
        assert.equal(path, '/admin/uploads/synthetic-upload');
        return { status: 'in_progress', part_size_bytes: PART, uploaded_parts: serverParts };
      },
      post: async (path, body) => {
        if (path.endsWith('/parts')) {
          assert.ok(missing.includes(body.partNumber));
          assert.deepEqual(body.part_numbers, [body.partNumber]);
          signatures.push(body.partNumber);
          return { url: 'https://fixture.invalid/' + body.partNumber, headers: { 'Content-MD5': body.md5 } };
        }
        assert.equal(path, '/admin/uploads/synthetic-upload/complete');
        completed.push(body.parts);
        return { id: 'synthetic-result' };
      }
    };
    let expireOnce = true;
    resumed = new MultipartUpload({
      api, file, eventId: 'synthetic', kind: 'original', title: 'Synthetic fixture',
      resume: { uploadId: record.uploadId, partSize: record.partSize }, concurrency: 2,
      putPart: async (url, partBlob, { headers }) => {
        const n = Number(new URL(url).pathname.slice(1));
        assert.ok(missing.includes(n));
        assert.equal(partBlob.size, length(n));
        const digest = createHash('md5').update(Buffer.from(await partBlob.arrayBuffer())).digest('base64');
        assert.equal(headers['Content-MD5'], digest);
        puts.push(n);
        if (n === COUNT && expireOnce) { expireOnce = false; throw new PartError('url_expired', 403); }
        return { etag: 'fixture-' + n };
      }
    });
    await resumed.start();
    assert.equal(resumed.state, 'completed', resumed.error);
    assert.equal(resumed.snapshot().bytes, SIZE);
    assert.equal(resumed.snapshot().ratio, 1);
    assert.equal(resumed.snapshot().partsDone, COUNT);
    assert.deepEqual([...puts].sort((a,b) => a-b), [missing[0], COUNT, COUNT]);
    assert.deepEqual([...signatures].sort((a,b) => a-b), [missing[0], COUNT, COUNT]);
    assert.equal(completed.length, 1);
    assert.deepEqual(completed[0], Array.from({ length: COUNT }, (_, i) => ({ part_number: i + 1, etag: 'fixture-' + (i + 1) })));
    assert.equal(pendingStore.all().length, 0);
  } finally {
    first?._cleanup();
    resumed?._cleanup();
    storage.clear();
    rmSync(dir, { recursive: true, force: true });
  }
});

/* ---------- Regressões de 21/12/2026: contrato real do Worker (16 MiB, listagem de 100 em 100) ---------- */

const REAL_PART = 16 * 1024 * 1024;
const tiny = { name: 'a.mov', type: 'video/quicktime', lastModified: 1, slice: () => new Blob([new Uint8Array(8)]) };

test('resume walks every page of server parts: 2.970 of 2.975 parts are not sent again', async () => {
  const count = Math.ceil(SIZE / REAL_PART);
  const missing = [7, 101, 1500, 2900, count];
  const len = n => Math.min(REAL_PART, SIZE - (n - 1) * REAL_PART);
  const stored = Array.from({ length: count }, (_, i) => i + 1).filter(n => !missing.includes(n));
  const puts = []; let pages = 0;
  const upload = new MultipartUpload({
    file: { ...tiny, size: SIZE }, eventId: 'e', kind: 'original', title: 't', resume: { uploadId: 'u', partSize: REAL_PART },
    api: {
      get: async path => {
        pages++;
        const after = Number(new URL(path, 'http://x').searchParams.get('after')) || 0;
        const page = stored.filter(n => n > after).slice(0, 100);
        return { status: 'in_progress', part_size_bytes: REAL_PART, nextAfter: page.at(-1) ?? null, uploaded_parts: page.map(n => ({ part_number: n, etag: 'e' + n, size_bytes: len(n) })) };
      },
      post: async path => path.endsWith('/parts') ? { url: 'http://x' } : { id: 'ok' }
    },
    putPart: async () => { puts.push(1); return { etag: 'novo' }; }
  });
  await upload.start();
  assert.equal(upload.state, 'completed', upload.error);
  assert.equal(puts.length, missing.length);
  assert.ok(pages >= 30);
});

test('cancelamento durante a reserva aguarda o ID e permite repetir somente o descarte', async () => {
  const init = Promise.withResolvers();
  const calls = [];
  const up = new MultipartUpload({
    file: { ...tiny, size: 8 }, eventId: 'race', kind: 'original',
    api: { post: async path => {
      calls.push(path);
      if (path.endsWith('/init')) return init.promise;
      if (calls.length === 2) throw new PartError('network_error');
      return { aborted: true };
    } }
  });
  const started = up.start();
  const canceled = up.cancel();
  init.resolve({ upload_id: 'race1', part_size_bytes: REAL_PART });
  await started;
  const confirmed = await canceled;
  assert.equal(pendingStore.forEvent('race').length, 1, 'reserva continua registrada se o descarte falhou');
  assert.equal(up.state, 'cancel_failed');
  assert.equal(confirmed, false);
  await up.start();
  assert.equal(await up.cancel(), true);
  assert.equal(up.state, 'canceled');
  assert.equal(pendingStore.forEvent('race').length, 0);
  assert.deepEqual(calls, ['/admin/uploads/init', '/admin/uploads/race1/abort', '/admin/uploads/race1/abort']);
});

test('xhrPut with an already aborted signal rejects instead of hanging', async () => {
  globalThis.XMLHttpRequest = class { upload = {}; open() {} setRequestHeader() {} abort() {} send() { throw new Error('must not send'); } };
  const c = new AbortController(); c.abort();
  await assert.rejects(Promise.race([xhrPut('http://x', new Blob(), { signal: c.signal }), new Promise(r => setTimeout(r, 200))]), { code: 'aborted' });
});

test('long outage waits and resumes alone; slow completion is retried; permanent refusal stops', async () => {
  const saved = { ...UPLOAD };
  UPLOAD.maxAttempts = 1; UPLOAD.offlineRetryMs = 20;
  let puts = 0, completes = 0;
  const make = putPart => new MultipartUpload({
    file: { ...tiny, size: 8 }, eventId: 'e', kind: 'original', title: 't', putPart,
    api: { post: async path => {
      if (path.endsWith('/init')) return { upload_id: 'u', part_size_bytes: REAL_PART };
      if (path.endsWith('/parts')) return { url: 'http://x' };
      if (++completes === 1) throw Object.assign(new Error(), { code: 'timeout' });
      return { id: 'ok' };
    } }
  });
  try {
    const up = make(async () => { if (++puts < 3) throw new PartError('network_error'); return { etag: 'e' }; });
    const seen = [];
    const done = new Promise(r => up.addEventListener('change', ({ detail }) => { seen.push(detail.state); if (['completed', 'error'].includes(detail.state)) r(); }));
    up.start(); await done;
    assert.equal(up.state, 'completed', up.error);
    assert.ok(seen.includes('offline'));
    assert.equal(completes, 2);
    const refused = make(async () => { throw new PartError('http_error', 400); });
    await refused.start();
    assert.equal(refused.state, 'error');
    refused._cleanup();
  } finally { Object.assign(UPLOAD, saved); storage.clear(); }
});
