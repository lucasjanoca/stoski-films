// Targeted large-file regression; Node.js 22+; no network, credentials or R2 writes.
// Run: node --test delivery/tests/large-upload.mjs
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, closeSync, openSync, readSync, truncateSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { MultipartUpload, PartError, pendingStore } from '../js/admin/uploader.js';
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
