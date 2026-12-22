// Node 24. Arquivo local, sem rede. AUDIT_MEDIA aponta para a pasta das amostras.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { MultipartUpload, PartError, xhrPut } from '../js/admin/uploader.js';
import { createApi } from '../js/core/api.js';
import { writeZip64 } from '../js/core/zip64.js';

globalThis.window = new EventTarget();
const store = new Map();
globalThis.localStorage = { getItem: (k) => store.get(k), setItem: (k, v) => store.set(k, v) };
const part = 5 * 1024 ** 2;
const file = new File(['teste'], 'local.mp4');
const digest = (data, alg = 'sha256', encoding = 'hex') => createHash(alg).update(data).digest(encoding);
const media = process.env.AUDIT_MEDIA;
const fromMedia = (name) => readFileSync(join(media, name + '.mp4'));

test('retomada ignora parte sem ETag e confirmação de zero bytes', async () => {
  const sent = [];
  const up = new MultipartUpload({
    file,
    eventId: 'e',
    kind: 'original',
    resume: { uploadId: 'qa' },
    api: {
      get: async () => ({
        part_size_bytes: part,
        uploaded_parts: [
          { part_number: 1, size_bytes: file.size, etag: '' },
          { part_number: 1, size_bytes: 0, etag: 'vazio' }
        ]
      }),
      post: async (path) => (path.endsWith('/parts') ? { url: '1' } : {})
    },
    putPart: async (url) => {
      sent.push(url);
      return { etag: 'valido' };
    }
  });
  await up.start();
  assert.deepEqual(sent, ['1']);
  assert.equal(up.state, 'completed');
});

test('cancelamento é terminal mesmo com uma resposta de PUT atrasada', async () => {
  let finish, started;
  const ready = new Promise((r) => {
    started = r;
  });
  const up = new MultipartUpload({
    file,
    eventId: 'e',
    kind: 'original',
    api: {
      post: async (path) => (path.endsWith('/init') ? { upload_id: 'id', part_size_bytes: part } : { url: '1' })
    },
    putPart: () =>
      new Promise((r) => {
        finish = r;
        started();
      })
  });
  const run = up.start();
  await ready;
  await up.cancel();
  finish({ etag: 'atrasado' });
  await run;
  assert.equal(up.snapshot().bytes, 0);
  await up.start();
  assert.equal(up.state, 'canceled');
});

test('API respeita cancelamento anterior à requisição', async (t) => {
  let hits = 0;
  t.mock.method(globalThis, 'fetch', async () => {
    hits++;
    return Response.json({ data: 1 });
  });
  await assert.rejects(createApi().get('/session', { signal: AbortSignal.abort() }), { code: 'aborted' });
  assert.equal(hits, 0);
});

test('prazo da API inclui o recebimento do JSON depois dos cabeçalhos', async (t) => {
  t.mock.method(
    globalThis,
    'fetch',
    async (_, { signal }) =>
      new Response(
        new ReadableStream({
          start(c) {
            const timer = setTimeout(() => {
              c.enqueue(new TextEncoder().encode('{"data":1}'));
              c.close();
            }, 100);
            signal.addEventListener('abort', () => {
              clearTimeout(timer);
              c.error(signal.reason);
            });
          }
        }),
        { headers: { 'Content-Type': 'application/json' } }
      )
  );
  await assert.rejects(createApi().get('/session', { timeout: 20 }), { code: 'timeout' });
});

test(
  'MP4 multipart, resposta expirada, reconexão e integridade por parte e do conjunto',
  { skip: !media },
  async () => {
    const src = fromMedia('multipart'),
      saved = new Map(),
      calls = [];
    assert(src.length > part * 2);
    let completed;
    const up = new MultipartUpload({
      eventId: 'e',
      file: new File([src], 'qa.mp4'),
      kind: 'original',
      api: {
        async post(path, body) {
          if (path.endsWith('/init')) return { upload_id: 'id', part_size_bytes: part };
          if (path.endsWith('/parts')) return { url: body.partNumber, headers: { 'Content-MD5': body.md5 } };
          completed = body.parts;
          return {};
        }
      },
      async putPart(n, blob, { headers }) {
        const bytes = Buffer.from(await blob.arrayBuffer());
        assert.equal(digest(bytes, 'md5', 'base64'), headers['Content-MD5']);
        calls.push(n);
        if (!saved.has(n) && calls.filter((i) => i === n).length === 1) {
          if (n === 2) throw new PartError('network_error');
          if (n === 3) throw new PartError('url_expired', 403);
        }
        saved.set(n, bytes);
        return { etag: digest(bytes, 'md5') };
      }
    });
    await up.start();
    assert.equal(up.state, 'completed');
    assert.equal(calls.length, Math.ceil(src.length / part) + 2);
    const result = Buffer.concat(completed.map((p) => saved.get(p.part_number)));
    assert.equal(digest(result), digest(src));
    console.log({ parts: completed.length, puts: calls.length, bytes: src.length, sha256: digest(result) });
  }
);

test('ZIP64 local com dois MP4 e retomada no byte 123457', { skip: !media }, async () => {
  const files = ['curto', 'medio'].map((id) => {
    const bytes = fromMedia(id);
    return { id, bytes, size: bytes.length, filename: id + '.mp4' };
  });
  const chunks = [],
    offsets = [];
  const result = await writeZip64(files, {
    open(f, signal, start) {
      offsets.push(start);
      const end = f.id === 'medio' && !start ? 123457 : f.size;
      return new Blob([f.bytes.subarray(start, end)]).stream();
    },
    recover: async (_, ctx) => {
      assert.equal(ctx.attempt, 1);
      assert.equal(ctx.offset, 123457);
    },
    write: async (b) => chunks.push(b)
  });
  assert.deepEqual(offsets, [0, 0, 123457]);
  const zip = Buffer.concat(chunks);
  assert.equal(result.archiveBytes, BigInt(zip.length));
  assert(zip.includes(Buffer.from('504b0606', 'hex')));
  for (const f of files) assert(zip.includes(f.bytes));
  if (process.env.AUDIT_ZIP) writeFileSync(process.env.AUDIT_ZIP, zip, { flag: 'wx' });
  console.log({ offsets, zipBytes: zip.length });
});

test('PUT parado expira por inatividade, progresso renova o prazo', async (t) => {
  const prior = globalThis.XMLHttpRequest;
  t.after(() => {
    globalThis.XMLHttpRequest = prior;
  });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  let xhr,
    aborts = 0;
  globalThis.XMLHttpRequest = class {
    upload = {};
    open() {}
    send() {
      xhr = this;
    }
    abort() {
      aborts++;
      this.onabort();
      this.onloadend();
    }
  };
  const result = assert.rejects(xhrPut('local', new Blob(['qa']), { idleMs: 100 }), { code: 'timeout' });
  t.mock.timers.tick(90);
  xhr.upload.onprogress({ lengthComputable: true, loaded: 1 });
  t.mock.timers.tick(90);
  assert.equal(aborts, 0);
  t.mock.timers.tick(11);
  await result;
  assert.equal(aborts, 1);
});
