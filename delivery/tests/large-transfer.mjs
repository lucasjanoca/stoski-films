// Transferência REAL de bytes no Chromium contra um servidor local que segue o contrato do Worker:
// partes de 16 MiB, Content-MD5 conferido, listagem de 100 partes por página, URLs expiráveis, Range/206.
// NÃO usa Cloudflare, Supabase nem credenciais. Não é um teste do R2.
//
//   node delivery/tests/large-transfer.mjs upload   (UPLOAD_GB=49.9 por padrão; arquivo esparso, bytes recebidos são conferidos e descartados)
//   node delivery/tests/large-transfer.mjs zip      (ZIP_GB=4.6 por padrão; grava em disco e confere com Python zipfile)
// Requer CHROMIUM_EXECUTABLE ou o navegador do Playwright.
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const { chromium } = createRequire(import.meta.url)('playwright');
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const MODE = process.argv[2] || 'upload';
const PART = 16 * 1024 * 1024;
const API = '/api/delivery/v1';
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'stoski-transfer-'));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const md5 = b => createHash('md5').update(b).digest();

const uploads = new Map();
const stats = { puts: 0, putBytes: 0, resent: 0, dropped: 0, expired: 0, badMd5: 0, pages: 0, aborts: 0, ranges: [] };
let outageUntil = 0, authorized = true, media = null;
const json = (res, status, body) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
const readBody = async req => { const c = []; for await (const x of req) c.push(x); return Buffer.concat(c); };

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (Date.now() < outageUntil) return req.socket.destroy();
  try {
    if (url.pathname.startsWith('/r2/')) {
      const [, , id, n] = url.pathname.split('/'); const up = uploads.get(id), part = Number(n);
      if (!up) return json(res, 404, {});
      stats.puts++;
      if (Number(url.searchParams.get('exp')) < Date.now()) { stats.expired++; req.resume(); return req.on('end', () => { res.writeHead(403); res.end(); }); }
      if (up.drop.delete(part)) { stats.dropped++; let got = 0; req.on('data', c => { got += c.length; if (got > 4e6) req.socket.destroy(); }); return; }
      const hash = createHash('md5'); let size = 0;
      for await (const c of req) { hash.update(c); size += c.length; }
      const digest = hash.digest();
      if (digest.toString('base64') !== req.headers['content-md5']) { stats.badMd5++; res.writeHead(400); return res.end(); }
      assert.equal(size, Math.min(PART, up.bytes - (part - 1) * PART));
      if (up.parts.has(part)) stats.resent++;
      stats.putBytes += size; up.parts.set(part, { digest, size });
      res.writeHead(200, { ETag: '"' + digest.toString('hex') + '"' }); return res.end();
    }
    if (url.pathname.startsWith(API)) {
      const p = url.pathname.slice(API.length);
      if (p === '/admin/uploads/init') {
        const b = JSON.parse(await readBody(req)); const id = randomBytes(8).toString('hex');
        uploads.set(id, { bytes: b.bytes, parts: new Map(), drop: new Set([5, 777, 1501]), expireOnce: new Set([3, 900, 2000]), state: 'uploading' });
        return json(res, 200, { data: { id, partSize: PART, state: 'uploading', bytes: b.bytes } });
      }
      const m = /^\/admin\/uploads\/(\w+)(?:\/(\w+))?$/.exec(p);
      if (m) {
        const up = uploads.get(m[1]); if (!up) return json(res, 404, { error: { code: 'NOT_FOUND' } });
        if (req.method === 'GET') {
          stats.pages++;
          const after = Number(url.searchParams.get('after')) || 0;
          const list = [...up.parts].filter(([n]) => n > after).sort((a, b) => a[0] - b[0]).slice(0, 100);
          return json(res, 200, { data: { id: m[1], partSize: PART, state: up.state, bytes: up.bytes, nextAfter: list.at(-1)?.[0] ?? null, parts: list.map(([n, x]) => ({ partNumber: n, bytes: x.size, etag: x.digest.toString('hex') })) } });
        }
        const b = JSON.parse(await readBody(req) || '{}');
        if (m[2] === 'parts') return json(res, 200, { data: { url: `/r2/${m[1]}/${b.partNumber}?exp=${Date.now() + (up.expireOnce.delete(b.partNumber) ? -1 : 300000)}`, headers: { 'Content-MD5': b.md5 } } });
        if (m[2] === 'abort') { stats.aborts++; uploads.delete(m[1]); return json(res, 200, { data: { aborted: true } }); }
        const count = Math.ceil(up.bytes / PART);
        if (b.parts.length !== count || b.parts.some((x, i) => x.partNumber !== i + 1 || x.etag.replaceAll('"', '') !== up.parts.get(i + 1)?.digest.toString('hex'))) return json(res, 409, { error: { code: 'PARTS_NOT_COMPLETE' } });
        up.state = 'ready'; return json(res, 200, { data: { id: m[1] } });
      }
      if (p === '/session') return json(res, 200, { data: { status: 'active' } });
      if (p === '/gallery') return json(res, 200, { data: { event: { id: 'e', title: 'Teste', expiresAt: new Date(Date.now() + 864e5).toISOString() }, films: media.map(f => ({ id: f.id, title: f.id })), files: media.map(f => ({ id: f.id, filmId: f.id, kind: 'original', name: f.name, bytes: f.size, mime: 'video/mp4' })), archive: { enabled: false, size_bytes: media.reduce((s, f) => s + f.size, 0), file_count: media.length } } });
      const d = /^\/files\/([\w-]+)\/download$/.exec(p);
      if (d) {
        if (!authorized) return json(res, 401, { error: { code: 'SESSION_INVALID' } });
        const f = media.find(x => x.id === d[1]); const start = Number(/^bytes=(\d+)-$/.exec(req.headers.range || '')?.[1] || 0);
        if (req.headers.range) stats.ranges.push([f.id, start]);
        const stop = f.cuts[0] > start ? f.cuts.shift() : undefined; // corta a conexão uma vez em cada byte marcado
        res.writeHead(start ? 206 : 200, { 'Content-Type': 'application/octet-stream', 'Content-Length': f.size - start, ...(start ? { 'Content-Range': `bytes ${start}-${f.size - 1}/${f.size}` } : {}) });
        const s = fs.createReadStream(f.path, { start, end: (stop ?? f.size) - 1, highWaterMark: 1 << 20 });
        for await (const c of s) if (!res.write(c)) await new Promise((r, j) => { const ok = () => { res.off('close', no); r(); }, no = () => { res.off('drain', ok); j(new Error('fechado')); }; res.once('drain', ok); res.once('close', no); });
        if (stop) { stats.dropped++; f.onCut?.(stop); return setTimeout(() => res.destroy(), 50); }
        return res.end();
      }
      return json(res, 404, { error: { code: 'NOT_FOUND' } });
    }
    if (url.pathname === '/sink') { const out = fs.createWriteStream(path.join(dir, 'out.zip')); for await (const c of req) if (!out.write(c)) await new Promise(r => out.once('drain', r)); await new Promise(r => out.end(r)); return res.end('ok'); }
    let file = path.join(ROOT, url.pathname); if (url.pathname.endsWith('/')) file += 'index.html';
    if (!file.startsWith(ROOT) || !fs.existsSync(file)) { res.writeHead(404); return res.end(); }
    res.writeHead(200, { 'Content-Type': { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml' }[path.extname(file)] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  } catch (e) { if (!/aborted|fechado|ECONNRESET/.test(String(e))) log('servidor:', e); req.socket.destroy(); }
});
server.requestTimeout = 0;
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = 'http://127.0.0.1:' + server.address().port;
const context = await chromium.launchPersistentContext(path.join(dir, 'perfil'), process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE, args: ['--no-sandbox', '--disable-dev-shm-usage'] } : {});

let peakMB = 0;
const rss = setInterval(() => { // soma da memória residente dos processos do navegador
  try { peakMB = Math.max(peakMB, execFileSync('ps', ['-eo', 'rss,args']).toString().split('\n').filter(l => l.includes(dir) || l.includes('--type=renderer') || l.includes('--type=utility')).reduce((s, l) => s + Number(l.trim().split(/\s+/)[0]) / 1024, 0)); } catch {}
}, 2000);

async function uploadTest() {
  const SIZE = Math.round(Number(process.env.UPLOAD_GB || 49.9) * 1e9), COUNT = Math.ceil(SIZE / PART);
  const source = path.join(dir, 'sintetico.mov');
  const fd = fs.openSync(source, 'w'); fs.ftruncateSync(fd, SIZE);
  for (let n = 0; n < COUNT; n++) fs.writeSync(fd, randomBytes(Math.min(4096, SIZE - n * PART)), 0, undefined, n * PART); // cada parte é única
  fs.closeSync(fd);
  const open = async resume => {
    const page = await context.newPage();
    await page.goto(BASE + '/delivery/tests/blank.html');
    await page.evaluate(() => { document.body.innerHTML = '<input type=file id=f>'; });
    await page.setInputFiles('#f', source);
    await page.evaluate(async resume => {
      const { MultipartUpload, pendingStore } = await import('/delivery/js/admin/uploader.js');
      const { createApi } = await import('/delivery/js/core/api.js');
      const entry = resume ? pendingStore.forEvent('ev')[0] : null;
      if (resume && !entry) throw new Error('registro local ausente');
      window.states = [];
      window.up = new MultipartUpload({ api: createApi(), file: document.querySelector('#f').files[0], eventId: 'ev', kind: 'original', title: 'Sintético', resume: entry });
      up.addEventListener('change', e => { if (states.at(-1) !== e.detail.state) states.push(e.detail.state); });
      up.start();
    }, resume);
    return page;
  };
  const until = async (page, ratio) => { for (;;) { const s = await page.evaluate(() => ({ ...up.snapshot(), states })); if (s.state === 'error') throw new Error('erro no envio: ' + s.error); if (s.ratio >= ratio || s.state === 'completed') return s; await new Promise(r => setTimeout(r, 500)); } };
  const t0 = Date.now();
  let page = await open(false);
  await until(page, 0.2);
  log('20%: pausa e retomada'); await page.evaluate(() => { up.pause(); up.resume(); });
  await until(page, 0.4);
  log('40%: servidor fora do ar por 40 s'); outageUntil = Date.now() + 40000;
  await until(page, 0.6);
  const states = await page.evaluate(() => states);
  assert.ok(states.includes('offline'), 'a queda longa deveria passar por offline: ' + states);
  const [id, up] = [...uploads][0]; const before = up.parts.size, putsBefore = stats.puts;
  log(`60%: aba fechada com ${before} partes no servidor`); await page.close();
  page = await open(true);
  const s = await until(page, 2);
  const seconds = (Date.now() - t0) / 1000;
  assert.equal(s.state, 'completed'); assert.equal(up.state, 'ready'); assert.equal(up.parts.size, COUNT);
  const sentAfter = stats.puts - putsBefore;
  // Integridade do todo: relê a origem fora do navegador e compara o MD5 de cada parte e o composto (formato do ETag multipart).
  const h = fs.openSync(source, 'r'), buf = Buffer.alloc(PART), all = createHash('md5'), got = createHash('md5');
  for (let n = 1; n <= COUNT; n++) { const len = fs.readSync(h, buf, 0, PART, (n - 1) * PART); const e = md5(buf.subarray(0, len)); assert.ok(e.equals(up.parts.get(n).digest), 'parte ' + n); all.update(e); got.update(up.parts.get(n).digest); }
  fs.closeSync(h); const composite = all.digest('hex'); assert.equal(got.digest('hex'), composite);
  // Cancelamento
  await page.evaluate(async () => { const { MultipartUpload, pendingStore } = await import('/delivery/js/admin/uploader.js'); const { createApi } = await import('/delivery/js/core/api.js');
    const c = new MultipartUpload({ api: createApi(), file: document.querySelector('#f').files[0], eventId: 'cancel', kind: 'original', title: 'x' }); c.start();
    while (c.done.size < 3) await new Promise(r => setTimeout(r, 50)); await c.cancel(); if (pendingStore.forEvent('cancel').length) throw new Error('registro local restante'); });
  assert.equal(stats.aborts, 1); assert.equal(uploads.size, 1);
  console.log(JSON.stringify({ teste: 'upload', bytes: SIZE, partes: COUNT, segundos: Math.round(seconds), MBps: Math.round(SIZE / 1e6 / seconds), partesNoServidorAntesDeFechar: before, enviadasDepois: sentAfter, reenviadas: stats.resent, conexoesCortadas: stats.dropped, urlsExpiradas: stats.expired, md5Invalidos: stats.badMd5, paginasListadas: stats.pages, md5Composto: `${composite}-${COUNT}`, picoMemoriaNavegadorMB: Math.round(peakMB) }, null, 1));
}

async function zipTest() {
  const total = Math.round(Number(process.env.ZIP_GB || 4.6) * 1e9);
  const sizes = [Math.round(total * 0.94), ...Array(24).fill(Math.floor(total * 0.06 / 24))];
  media = sizes.map((size, i) => { const p = path.join(dir, `m${i}.mp4`), fd = fs.openSync(p, 'w'), b = randomBytes(1 << 24);
    for (let o = 0; o < size; o += b.length) { b.writeUInt32LE(o >>> 24, 0); fs.writeSync(fd, b, 0, Math.min(b.length, size - o)); } fs.closeSync(fd);
    return { id: `f-${i}`, name: i % 2 ? 'Cerimônia.mp4' : 'Making of: João & Ana.mp4', size, path: p, cuts: i === 0 ? [7e8, 21e8, 40e8].filter(c => c < size) : [] }; });
  const planned = media[0].cuts.length, last = media[0].cuts.at(-1);
  media[0].onCut = c => { if (c === last) { authorized = false; log('sessão encerrada no meio do filme 1'); } };
  const page = await context.newPage();
  // O seletor nativo exige interação humana; aqui o destino é um arquivo real do navegador (OPFS), com o mesmo FileSystemWritableFileStream.
  await page.addInitScript(() => { window.showSaveFilePicker = async o => { const root = await navigator.storage.getDirectory(); return window.__h = await root.getFileHandle(o.suggestedName, { create: true }); }; });
  await page.goto(BASE + '/delivery/');
  const t0 = Date.now();
  await page.click('#local-zip-download');
  const go = page.locator('#archive-action button', { hasText: 'Continuar download' });
  await go.waitFor({ state: 'visible', timeout: 0 });
  log('pausado:', (await page.textContent('#archive-action [role=status]')).slice(0, 60)); authorized = true; await go.click();
  await page.waitForFunction(() => /sucesso|Não|cancelado/.test(document.querySelector('#archive-action [role=status]').textContent), null, { timeout: 0 });
  const text = await page.textContent('#archive-action [role=status]'); assert.match(text, /sucesso/, text);
  const seconds = (Date.now() - t0) / 1000, peak = Math.round(peakMB);
  await page.evaluate(async () => { const f = await window.__h.getFile(); await fetch('/sink', { method: 'POST', body: f }); });
  fs.writeFileSync(path.join(dir, 'm.json'), JSON.stringify(media.map(f => [f.path, f.size])));
  const report = execFileSync('python3', ['-I', '-c', `
import sys,json,zipfile,hashlib
def h(f):
    d=hashlib.sha256()
    while (b:=f.read(1<<22)): d.update(b)
    return d.hexdigest()
z=zipfile.ZipFile(sys.argv[1]); m=json.load(open(sys.argv[2])); i=z.infolist()
assert len(i)==len(m) and len(set(z.namelist()))==len(m)
for e,(p,s) in zip(i,m):
    assert e.file_size==s
    assert h(z.open(e))==h(open(p,'rb')), e.filename   # a leitura do zipfile também confere o CRC
print(json.dumps({'arquivos':len(i),'maiorArquivo':max(e.file_size for e in i),'offsetFinal':i[-1].header_offset,'nome':i[0].filename}))`, path.join(dir, 'out.zip'), path.join(dir, 'm.json')], { maxBuffer: 1e7 }).toString();
  assert.ok(planned && stats.ranges.length >= planned);
  console.log(JSON.stringify({ teste: 'zip', bytesZip: fs.statSync(path.join(dir, 'out.zip')).size, segundos: Math.round(seconds), conexoesCortadas: stats.dropped, retomadasRange: stats.ranges, verificacao: JSON.parse(report), picoMemoriaNavegadorMB: peak }, null, 1));
}

try { await (MODE === 'zip' ? zipTest() : uploadTest()); }
catch (e) { console.error('FALHA', e); process.exitCode = 1; }
finally { clearInterval(rss); await context.close().catch(() => {}); server.closeAllConnections(); server.close(); fs.rmSync(dir, { recursive: true, force: true }); }
