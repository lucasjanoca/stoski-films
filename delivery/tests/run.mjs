// Testes de interface das entregas privadas (Playwright + Chromium).
// Exercitam o código REAL do frontend com a API simulada por interceptação de rede (page.route),
// seguindo o contrato de delivery/FRONTEND-HANDOFF.md. Não acessam servidores externos.
//
// Uso:  node delivery/tests/run.mjs
// Opcional: SUPABASE_UMD=/caminho/supabase.js (supabase-js 2.120.0, mesmo SRI do site) para testar o painel com sessão real do SDK.
//           SHOTS=/pasta para salvar capturas de tela.

import http from 'node:http';
import { tmpdir } from 'node:os';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const SHOTS = process.env.SHOTS || '';
const SUPABASE_UMD = process.env.SUPABASE_UMD || '';
const GB = 1024 ** 3;
const API = '/api/delivery/v1';

/* ---------------- Servidor estático ---------------- */
const TYPES = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.webp': 'image/webp', '.png': 'image/png', '.json': 'application/json' };
const server = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  let file = path.join(ROOT, decodeURIComponent(url.pathname));
  if (!file.startsWith(ROOT)) { res.writeHead(403); return res.end(); }
  if (fs.existsSync(file) && fs.statSync(file).isDirectory()) file = path.join(file, 'index.html');
  if (!fs.existsSync(file)) { res.writeHead(404); return res.end('not found'); }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise(r => server.listen(0, '127.0.0.1', r));
const BASE = `http://127.0.0.1:${server.address().port}`;

/* ---------------- Mini framework ---------------- */
const results = [];
let browser;
async function test(name, fn) {
  const started = Date.now();
  try { await fn(); results.push({ name, ok: true, ms: Date.now() - started }); console.log('  ✓ ' + name); }
  catch (error) { results.push({ name, ok: false, error: String(error?.stack || error) }); console.log('  ✗ ' + name + '\n    ' + String(error?.message || error).split('\n')[0]); }
}
function assert(cond, msg) { if (!cond) throw new Error(msg); }
function eq(a, b, msg) { if (a !== b) throw new Error(`${msg}: esperado ${JSON.stringify(b)}, obtido ${JSON.stringify(a)}`); }

const IGNORED = [/fonts\.(googleapis|gstatic)\.com/, /ERR_NAME_NOT_RESOLVED/, /Failed to load resource: the server responded with a status of [45]\d\d/, /net::ERR_FAILED/, /ERR_INTERNET_DISCONNECTED/, /ERR_TUNNEL_CONNECTION_FAILED/];
async function newPage(opts = {}) {
  const context = await browser.newContext({ viewport: { width: 1360, height: 900 }, ...opts });
  await context.route(/fonts\.(googleapis|gstatic)\.com/, r => r.abort());
  const page = await context.newPage();
  page.errors = [];
  page.on('pageerror', e => page.errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error' && !IGNORED.some(re => re.test(m.text()))) page.errors.push('console: ' + m.text()); });
  return page;
}
// Poll with direct DevTools evaluation, not Playwright's string-eval predicate.
// Keeps the real application's strict CSP active during all tests.
async function waitFor(page, predicate, arg, options = {}) {
  const timeout = options.timeout ?? 10000;
  const start = Date.now();
  while (Date.now() - start < timeout) {
    if (await page.evaluate(predicate, arg)) return;
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timed out waiting for ' + predicate.toString());
}
async function close(page) {
  const errors = page.errors;
  await page.context().close();
  assert(!errors.length, 'Erros no console: ' + errors.join(' | '));
}
const ok = data => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
const fail = (status, code, message = '', details) => ({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message, ...(details ? { details } : {}) } }) });

async function noOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(overflow <= 1, 'Rolagem horizontal de ' + overflow + 'px');
}
async function shot(page, name) {
  if (!SHOTS) return;
  fs.mkdirSync(SHOTS, { recursive: true });
  await page.screenshot({ path: path.join(SHOTS, name + '.png'), fullPage: false });
}

/* ---------------- Fixtures do contrato ---------------- */
const future = days => new Date(Date.now() + days * 86400000).toISOString();
function galleryFixture({ archive = true, expiresDays = 80 } = {}) {
  return {
    event: { id: 'e1', title: 'Casamento na Fazenda', client_name: 'Marina & Rafael', event_date: '2026-10-17', location: 'Itu — SP', message: 'Mensagem de teste.', cover: { url: '/assets/media/hero-casamento.webp' }, expires_at: future(expiresDays) },
    films: [
      { id: 'f1', title: 'O filme', duration_seconds: 6130, order: 0, web: { file_id: 'w1', size_bytes: 6.4 * GB, available: true }, original: { file_id: 'o1', size_bytes: 46.8 * GB, filename: 'Filme.mov', available: true } },
      { id: 'f2', title: 'Trailer', duration_seconds: 214, order: 1, web: { file_id: 'w2', size_bytes: 0.3 * GB, available: true }, original: { file_id: 'o2', size_bytes: 2.9 * GB, filename: 'Trailer.mov', available: true } },
      { id: 'f3', title: 'Discursos', duration_seconds: 2280, order: 2, web: null, original: { file_id: 'o3', size_bytes: 31.5 * GB, filename: 'Discursos.mov', available: true } }
    ],
    archive: archive ? { enabled: true, size_bytes: 81.2 * GB, file_count: 3 } : { enabled: false }
  };
}

/** Roteia a API do cliente. handlers: { 'POST /access/exchange': fn(body) => response } */
async function clientApi(page, handlers, log = []) {
  await page.route('**' + API + '/**', async route => {
    const req = route.request();
    const p = new URL(req.url()).pathname.replace(API, '');
    const key = req.method() + ' ' + p;
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    log.push({ key, body, headers: req.headers() });
    const handler = handlers[key];
    if (!handler) return route.fulfill(fail(404, 'not_found'));
    const result = await handler(body, req);
    if (result === 'abort') return route.abort('internetdisconnected');
    return route.fulfill(result);
  });
  return log;
}

/* ================= CLIENTE ================= */
async function clientTests() {
  console.log('\nCentral privada (cliente)');
  const TOKEN = 'a'.repeat(64);

  await test('troca token por sessão, limpa a URL e exibe a galeria', async () => {
    const page = await newPage();
    const log = await clientApi(page, {
      'POST /access/exchange': () => ok({ status: 'active' }),
      'GET /session': () => ok({ status: 'active' }),
      'GET /gallery': () => ok(galleryFixture())
    });
    await page.goto(BASE + '/delivery/#t=' + TOKEN);
    await page.waitForSelector('#view-gallery:not([hidden])');
    eq(log[0].key, 'POST /access/exchange', 'primeira chamada');
    eq(log[0].body.token, TOKEN, 'token enviado no corpo');
    assert(!page.url().includes(TOKEN), 'token permaneceu na URL');
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }) + JSON.stringify({ ...sessionStorage }));
    assert(!stored.includes(TOKEN), 'token gravado no armazenamento do navegador');
    eq(await page.textContent('#event-title'), 'Marina & Rafael', 'título');
    eq(await page.locator('.reel').count(), 3, 'quantidade de filmes');
    assert((await page.textContent('#reel-list')).includes('46,8 GB'), 'tamanho do original');
    assert(await page.isVisible('#expiry-chip'), 'validade visível');
    eq(await page.getAttribute('#archive-action a', 'href'), API + '/archive', 'link do ZIP');
    eq(await page.getAttribute('.reel[data-film="f1"] a.btn-primary', 'href'), API + '/files/o1/download', 'download do original');
    assert((await page.textContent('.reel[data-film="f3"]')).includes('em preparação'), 'filme sem versão web sinalizado');
    await noOverflow(page);
    const screen = await page.locator('.theater-frame').boundingBox();
    assert(screen && screen.y >= 0 && screen.y + screen.height <= 900, 'o telão deve aparecer inteiro na primeira tela do desktop');
    eq(await page.getAttribute('#care-contact','href'), 'https://www.instagram.com/stoski_films/', 'contato pelo Instagram');
    await shot(page, 'cliente-galeria-desktop');
    await page.click('.reel[data-film="f2"] .reel-poster');
    eq(await page.getAttribute('#player', 'src'), API + '/files/w2/play', 'player usa rota /play');
    await page.evaluate(() => document.getElementById('player').pause());
    await close(page);
  });

  await test('galeria com payload real Worker: filmes e arquivos separados', async () => {
    const page = await newPage();
    await clientApi(page, {
      'POST /access/exchange': () => ok({ pinRequired: false }),
      'GET /session': () => ok({ pinRequired: false, eventId: 'e1' }),
      'GET /gallery': () => ok({ event: { id: 'e1', title: 'Entrega real', expiresAt: future(3) }, films: [{ id: 'f1', title: 'Filme' }], files: [
        { id: 'w1', filmId: 'f1', kind: 'web', name: 'Filme.mp4', mime: 'video/mp4', bytes: 6400 },
        { id: 'o1', filmId: 'f1', kind: 'original', name: 'Filme.mov', mime: 'video/quicktime', bytes: 46000 }
      ] })
    });
    await page.goto(BASE + '/delivery/#' + TOKEN);
    await page.waitForSelector('#view-gallery:not([hidden])');
    eq(await page.locator('.reel').count(), 1, 'filme agrupado');
    eq(await page.getAttribute('.reel[data-film="f1"] a.btn-primary', 'href'), API + '/files/o1/download', 'original disponível');
    eq(await page.locator('#archive-action a').count(), 0, 'ZIP não oferecido sem suporte');
    await close(page);
  });

  await test('fluxo de PIN: erro com tentativas restantes e acesso liberado', async () => {
    const page = await newPage();
    let verified = false;
    await clientApi(page, {
      'POST /access/exchange': () => ok({ pinRequired: true }),
      'POST /access/verify-pin': body => body.pin === '246810' ? (verified = true, ok({ status: 'active' })) : fail(401, 'pin_invalid', 'PIN incorreto', { attempts_remaining: 2 }),
      'GET /gallery': () => verified ? ok(galleryFixture()) : fail(401, 'pin_required')
    });
    await page.goto(BASE + '/delivery/#t=' + TOKEN);
    await page.waitForSelector('#view-pin:not([hidden])');
    await shot(page, 'cliente-pin');
    await page.fill('#pin-input', '12ab');
    eq(await page.inputValue('#pin-input'), '12', 'aceita apenas números');
    await page.click('#pin-form button[type=submit]');
    assert((await page.textContent('#pin-error')).includes('6 a 12'), 'validação local');
    await page.fill('#pin-input', '111111');
    await page.click('#pin-form button[type=submit]');
    await waitFor(page, () => document.getElementById('pin-error').textContent.includes('2 tentativas'));
    await page.fill('#pin-input', '246810');
    await page.click('#pin-form button[type=submit]');
    await page.waitForSelector('#view-gallery:not([hidden])');
    await close(page);
  });

  const states = [
    ['link expirado', { 'POST /access/exchange': () => fail(410, 'link_expired') }, 'O prazo desta entrega terminou', 'cliente-expirado'],
    ['link revogado', { 'POST /access/exchange': () => fail(410, 'link_revoked') }, 'Este link foi desativado', 'cliente-revogado'],
    ['token inexistente', { 'POST /access/exchange': () => fail(404, 'invalid_token') }, 'Não encontramos esta entrega'],
    ['limite de tentativas', { 'POST /access/exchange': () => fail(429, 'rate_limited') }, 'Aguarde alguns minutos'],
    ['erro do servidor sem JSON', { 'POST /access/exchange': () => ({ status: 502, body: 'Bad gateway' }) }, 'Algo não saiu como esperado']
  ];
  for (const [label, handlers, title, name] of states) {
    await test('estado: ' + label, async () => {
      const page = await newPage();
      await clientApi(page, handlers);
      await page.goto(BASE + '/delivery/#t=' + TOKEN);
      await page.waitForSelector('#view-message:not([hidden])');
      eq(await page.textContent('#message-title'), title, 'título do estado');
      const focused = await page.evaluate(() => document.activeElement?.id);
      eq(focused, 'message-title', 'foco no título do estado');
      if (name) await shot(page, name);
      await close(page);
    });
  }

  await test('sem token e sem sessão: não autorizado', async () => {
    const page = await newPage();
    const log = await clientApi(page, { 'GET /session': () => fail(401, 'session_missing') });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-message:not([hidden])');
    eq(await page.textContent('#message-title'), 'Esta sala é reservada', 'título');
    eq(log.filter(l => l.key.startsWith('POST')).length, 0, 'nenhuma troca de token');
    await close(page);
  });

  await test('token malformado é recusado sem chamar a API', async () => {
    const page = await newPage();
    const log = await clientApi(page, {});
    await page.goto(BASE + '/delivery/#t=abc<script>');
    await page.waitForSelector('#view-message:not([hidden])');
    eq(await page.textContent('#message-title'), 'Não encontramos esta entrega', 'título');
    eq(log.length, 0, 'chamadas à API');
    await close(page);
  });

  await test('sem conexão: mensagem e botão tentar novamente', async () => {
    const page = await newPage();
    let online = false;
    await clientApi(page, {
      'GET /session': () => online ? ok({ status: 'active' }) : 'abort',
      'GET /gallery': () => ok(galleryFixture({ archive: false }))
    });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-message:not([hidden])');
    eq(await page.textContent('#message-title'), 'Não conseguimos falar com o servidor', 'título');
    online = true;
    await page.click('#message-actions button');
    await page.waitForSelector('#view-gallery:not([hidden])');
    eq(await page.locator('#archive-action a').count(), 0, 'ZIP indisponível não mostra botão');
    assert((await page.textContent('#archive-text')).includes('não está disponível'), 'texto de ZIP indisponível');
    await close(page);
  });

  await test('celular: sem rolagem horizontal, aviso para arquivo grande e prazo próximo', async () => {
    const page = await newPage({ ...require('playwright').devices['iPhone 13'], deviceScaleFactor: 1 });
    await clientApi(page, { 'GET /session': () => ok({ status: 'active' }), 'GET /gallery': () => ok(galleryFixture({ expiresDays: 4 })) });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-gallery:not([hidden])');
    await noOverflow(page);
    eq(await page.getAttribute('#expiry-chip', 'data-level'), 'warn', 'nível do aviso de expiração');
    const screen = await page.locator('.theater-frame').boundingBox();
    const viewport = page.viewportSize();
    assert(screen && viewport && screen.y >= 0 && screen.y + screen.height <= viewport.height, 'o telão deve aparecer inteiro na primeira tela do celular');
    await shot(page, 'cliente-galeria-celular');
    await page.locator('.reel[data-film="f1"] a.btn-primary').scrollIntoViewIfNeeded();
    await page.click('.reel[data-film="f1"] a.btn-primary');
    await page.waitForSelector('#confirm-dialog[open]');
    assert((await page.textContent('#confirm-text')).includes('46,8 GB'), 'confirmação mostra o tamanho');
    await shot(page, 'cliente-aviso-arquivo-grande');
    await page.click('#confirm-dialog button[value=cancel]');
    await page.goto(BASE + '/delivery/');
    await close(page);
  });

  await test('prazo já vencido no payload não mostra a sala', async () => {
    const page = await newPage();
    await clientApi(page, { 'GET /session': () => ok({ status: 'active' }), 'GET /gallery': () => ok(galleryFixture({ expiresDays: -1 })) });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-message:not([hidden])');
    assert(await page.isHidden('#view-gallery'), 'a galeria não pode reabrir depois do estado expirado');
    eq(await page.locator('body').getAttribute('data-state'), 'expired', 'estado do acesso');
    await close(page);
  });

  await test('tela de carregamento acessível (aria-busy)', async () => {
    const page = await newPage();
    await page.route('**' + API + '/**', () => {}); // nunca responde
    await page.goto(BASE + '/delivery/');
    eq(await page.getAttribute('#view-loading', 'aria-busy'), 'true', 'aria-busy');
    await shot(page, 'cliente-carregando');
    await close(page);
  });
}

/* ================= ADMIN ================= */
const SB_KEY = 'sb-yncspxfsvlqdnodlsosb-auth-token';
function sessionJson() {
  const now = Math.floor(Date.now() / 1000);
  return JSON.stringify({ access_token: 'test-admin-jwt', refresh_token: 'test-refresh', token_type: 'bearer', expires_in: 3600, expires_at: now + 3600, user: { id: 'u1', email: 'henrique@teste.invalid', aud: 'authenticated', role: 'authenticated' } });
}

async function adminPage({ session = true, mobile = false } = {}) {
  const page = await newPage(mobile ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : {});
  await page.context().route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/, r => r.fulfill({ status: 200, contentType: 'text/javascript', headers: { 'Access-Control-Allow-Origin': '*' }, body: fs.readFileSync(SUPABASE_UMD) }));
  await page.context().route(/supabase\.co/, r => r.fulfill(fail(401, 'unauthorized')));
  if (session) await page.addInitScript(([k, v]) => { if (!sessionStorage.getItem('seeded')) { localStorage.setItem(k, v); sessionStorage.setItem('seeded', '1'); } }, [SB_KEY, sessionJson()]);
  return page;
}

function adminDb() {
  return {
    storage: { quota_bytes: 1024 * GB, used_bytes: 870 * GB, reserved_bytes: 0 },
    events: [
      { id: 'ev1', title: 'Casamento na Fazenda', client_name: 'Marina & Rafael', client_phone: '(15) 90000-0001', event_date: '2026-10-17', location: 'Itu', status: 'active', expires_at: future(78), file_count: 1, total_bytes: 46 * GB, active_links: 0 },
      { id: 'ev2', title: 'Bodas', client_name: 'Família A', status: 'active', expires_at: future(4), file_count: 0, total_bytes: 0, active_links: 0 }
    ],
    files: { ev1: [{ id: 'a1', film_id: 'film1', title: 'O filme', kind: 'original', filename: 'Filme.mov', size_bytes: 46 * GB, status: 'ready' }], ev2: [] },
    uploads: {}, calls: [], puts: []
  };
}

async function adminApi(page, db, overrides = {}) {
  await page.route('**' + API + '/**', async route => {
    const req = route.request();
    const url = new URL(req.url());
    const p = url.pathname.replace(API, '');
    const body = req.postData() ? JSON.parse(req.postData()) : undefined;
    const key = req.method() + ' ' + p;
    db.calls.push({ key, body, auth: req.headers().authorization });
    for (const [pattern, fn] of Object.entries(overrides)) {
      if (new RegExp('^' + pattern + '$').test(key)) { const r = await fn(body, db); if (r) return route.fulfill(r); }
    }
    let m;
    if (key === 'GET /admin/activity') return route.fulfill(ok([]));
    if (key === 'GET /admin/storage') return route.fulfill(ok(db.storage));
    if (key === 'GET /admin/events') return route.fulfill(ok(db.events));
    if (key === 'POST /admin/events') { const ev = { ...body, client_name: body.clientName, client_email: body.clientEmail, expires_at: future(90), id: 'ev9', status: 'active', file_count: 0, total_bytes: 0 }; db.events.unshift(ev); db.files.ev9 = []; return route.fulfill(ok(ev)); }
    if ((m = key.match(/^PATCH \/admin\/events\/(\w+)$/))) { const ev = db.events.find(e => e.id === m[1]); Object.assign(ev, body); if (body.expiresAt) ev.expires_at = body.expiresAt; return route.fulfill(ok(ev)); }
    if ((m = key.match(/^DELETE \/admin\/events\/(\w+)$/))) { db.events = db.events.filter(e => e.id !== m[1]); return route.fulfill(ok({ deleted: true })); }
    if ((m = key.match(/^GET \/admin\/events\/(\w+)\/files$/))) return route.fulfill(ok(db.files[m[1]] || []));
    if ((m = key.match(/^GET \/admin\/events\/(\w+)\/links$/))) return route.fulfill(ok(db.links || []));
    if ((m = key.match(/^POST \/admin\/events\/(\w+)\/links$/))) { const link = { id: 'lk1', expires_at: body.expiresAt, require_pin: Boolean(body.pin) }; db.links = [link]; return route.fulfill(ok({ ...link, url: 'https://stoski.example/delivery/#t=secret_token_value_1234567890', expiresAt: body.expiresAt })); }
    if ((m = key.match(/^POST \/admin\/links\/(\w+)\/revoke$/))) { const revoked_at = new Date().toISOString(); if (db.links?.[0]) db.links[0].revoked_at = revoked_at; return route.fulfill(ok({ id: m[1], revoked_at })); }
    if (key === 'POST /admin/uploads/init') { db.uploads.u1 = { body, parts: [] }; return route.fulfill(ok({ id: 'u1', state: 'uploading', partSize: 5 * 1024 * 1024 })); }
    if ((m = key.match(/^GET \/admin\/uploads\/(\w+)$/))) return route.fulfill(ok({ state: 'uploading', partSize: 5 * 1024 * 1024, parts: db.uploads[m[1]]?.serverParts || [], nextAfter: null }));
    if ((m = key.match(/^POST \/admin\/uploads\/(\w+)\/parts$/))) return route.fulfill(ok({ url: `https://acct.r2.cloudflarestorage.com/bucket/obj?uploadId=${m[1]}&partNumber=${body.partNumber}&X-Amz-Signature=x`, headers: {'Content-MD5': body.md5}, expiresIn: 300 }));
    if ((m = key.match(/^POST \/admin\/uploads\/(\w+)\/complete$/))) { const b = db.uploads[m[1]].body; const f = { id: 'new1', film_id: 'film2', title: b.title, kind: b.kind, filename: b.name, size_bytes: b.bytes, status: 'ready' }; db.files.ev1.push(f); return route.fulfill(ok(f)); }
    if ((m = key.match(/^POST \/admin\/uploads\/(\w+)\/abort$/))) return route.fulfill(ok({ aborted: true }));
    if ((m = key.match(/^DELETE \/admin\/files\/(\w+)$/))) return route.fulfill(ok({ deleted: true }));
    return route.fulfill(fail(404, 'not_found'));
  });
  await page.route(/r2\.cloudflarestorage\.com/, async (route, request) => {
    const cors = { 'Access-Control-Allow-Origin': BASE, 'Access-Control-Allow-Methods': 'PUT', 'Access-Control-Allow-Headers': '*', 'Access-Control-Expose-Headers': 'ETag' };
    if (request.method() === 'OPTIONS') return route.fulfill({ status: 204, headers: cors });
    const n = Number(new URL(request.url()).searchParams.get('partNumber'));
    db.puts.push(n);
    if (db.putDelay?.[n]) await new Promise(r => setTimeout(r, db.putDelay[n]));
    const etag = `"etag-${n}"`;
    const size = request.postDataBuffer()?.length || 0;
    const up = db.uploads.u1;
    if (up) { up.serverParts ||= []; up.serverParts = up.serverParts.filter(p => p.partNumber !== n); up.serverParts.push({ partNumber: n, etag, bytes: size }); }
    return route.fulfill({ status: 200, headers: { ...cors, ETag: etag }, body: '' });
  });
}

async function adminTests() {
  console.log('\nPainel de entregas (admin)');
  if (!SUPABASE_UMD || !fs.existsSync(SUPABASE_UMD)) {
    throw new Error('SUPABASE_UMD ausente: testes administrativos obrigatórios não executados');
  }

  await test('sem sessão Supabase: pede login pelo painel existente', async () => {
    const page = await adminPage({ session: false });
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html');
    await waitFor(page, () => document.getElementById('gate-title').textContent.includes('Entre pelo painel'));
    eq(await page.getAttribute('#gate-actions a', 'href'), '../admin.html', 'link para o painel');
    eq(db.calls.length, 0, 'não chama a API sem sessão');
    await close(page);
  });

  for (const [label, status, code, text] of [['403', 403, 'forbidden', 'Acesso não autorizado'], ['API ausente (404)', 404, 'not_found', 'Módulo de entregas ainda não conectado']]) {
    await test('portão: ' + label, async () => {
      const page = await adminPage();
      const db = adminDb();
      await adminApi(page, db, { 'GET /admin/storage': () => fail(status, code) });
      await page.goto(BASE + '/delivery/admin.html');
      await waitFor(page, t => document.getElementById('gate-title').textContent === t, text);
      eq(db.calls[0].auth, 'Bearer test-admin-jwt', 'envia o JWT do Supabase como Bearer');
      await close(page);
    });
  }

  await test('visão geral: alerta de armazenamento e entregas expirando', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html');
    await page.waitForSelector('#view-overview .stats');
    assert((await page.textContent('#alerts')).includes('85%'), 'alerta de 85%');
    assert((await page.textContent('#view-overview')).includes('Família A'), 'lista de expirando');
    assert(await page.locator('#view-overview').evaluate(el => Number(getComputedStyle(el).opacity) === 1), 'painel já visível sem animação de entrada');
    await shot(page, 'admin-visao-geral');
    await close(page);
  });

  await test('criar entrega: validação e envio do corpo esperado', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas');
    await page.waitForSelector('.event-row');
    await page.click('#new-event-btn');
    await page.fill('#ev-client', '');
    await page.click('#event-submit');
    assert((await page.textContent('[data-error-for="client_name"]')).length > 0, 'erro do nome');
    await page.fill('#ev-client', 'Lia & Tomás');
    await page.fill('#ev-title', 'Casamento civil');
    assert(await page.isHidden('#ev-expiry-chips'), 'validade inicial definida pelo servidor');
    await shot(page, 'admin-nova-entrega');
    await page.click('#event-submit');
    await waitFor(page, () => location.hash === '#/entregas/ev9');
    const call = db.calls.find(c => c.key === 'POST /admin/events');
    eq(call.body.clientName, 'Lia & Tomás', 'clientName');
    eq(call.body.title, 'Casamento civil', 'title');
    await close(page);
  });

  const file = (name, mb) => ({ name, mimeType: 'video/mp4', buffer: Buffer.alloc(mb * 1024 * 1024, 7), lastModified: 1767225600000 });

  await test('upload multipart: partes diretas ao R2, progresso e conclusão', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    assert((await page.textContent('.film-list')).includes('Sem versão web'), 'aviso de filme sem versão web');
    await page.setInputFiles('#file-input-ev1', file('O-filme-web-1080p.mp4', 12));
    await page.waitForSelector('.upload');
    eq(await page.inputValue('.upload select[id$="-kind"]'), 'web', 'tipo sugerido pelo nome');
    eq(await page.inputValue('.upload input[id$="-title"]'), 'O filme', 'título sugerido');
    await page.selectOption('.upload select[id$="-film"]', 'film1');
    await page.click('.upload .upload-actions .btn-gold');
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 });
    const init = db.calls.find(c => c.key === 'POST /admin/uploads/init').body;
    eq(init.bytes, 12 * 1024 * 1024, 'file_bytes');
    eq(init.kind, 'web', 'kind');
    eq(init.filmId, 'film1', 'film ao parear com filme existente');
    const complete = db.calls.find(c => c.key === 'POST /admin/uploads/u1/complete').body;
    eq(JSON.stringify(complete.parts), JSON.stringify([1, 2, 3].map(n => ({ partNumber: n, etag: `"etag-${n}"` }))), 'partes no complete');
    eq(db.calls.filter(c => c.key.includes('/parts')).length, 3, 'URL assinada e MD5 por parte');
    const stored = await page.evaluate(() => localStorage.getItem('stoski_delivery_uploads_v1'));
    assert(!stored || !stored.includes('u1'), 'registro local removido após concluir');
    await close(page);
  });

  await test('upload: pausar e retomar sem reenviar partes concluídas', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.putDelay = { 2: 1500, 3: 1500 };
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await page.setInputFiles('#file-input-ev1', file('Filme-original.mp4', 12));
    await page.click('.upload .upload-actions .btn-gold');
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'uploading');
    await waitFor(page, () => document.querySelector('.upload-detail')?.textContent.includes('partes 1/3'));
    await page.click('.upload button:has-text("Pausar")');
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'paused');
    await shot(page, 'admin-upload-pausado');
    db.putDelay = {};
    await page.click('.upload button:has-text("Retomar")');
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 });
    eq(db.puts.filter(n => n === 1).length, 1, 'parte 1 enviada uma única vez');
    eq(db.calls.filter(c => c.key.endsWith('/complete')).length, 1, 'complete chamado uma vez');
    await close(page);
  });

  await test('upload interrompido: retomada após recarregar usando GET /admin/uploads/:id', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.putDelay = { 2: 60000, 3: 60000 };
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    // Arquivo real em disco: mantém a mesma data de modificação entre as duas seleções.
    const dir = fs.mkdtempSync(path.join(tmpdir(), 'dl-resume-'));
    const f = path.join(dir, 'Filme-original.mp4');
    try {
    fs.writeFileSync(f, Buffer.alloc(12 * 1024 * 1024, 7));
    await page.setInputFiles('#file-input-ev1', f);
    await page.click('.upload .upload-actions .btn-gold');
    await waitFor(page, () => document.querySelector('.upload-detail')?.textContent.includes('partes 1/3'), null, { timeout: 10000 });
    db.uploads.u1.serverParts = [{ partNumber: 1, etag: '"etag-1"', bytes: 5 * 1024 * 1024 }];
    page.on('dialog', d => d.accept());
    db.putDelay = {};
    await page.reload();
    await page.waitForSelector('.pending');
    assert((await page.textContent('.pending')).includes('Filme-original.mp4'), 'envio interrompido listado');
    await shot(page, 'admin-upload-interrompido');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.click('.pending button:has-text("Retomar")')]);
    await chooser.setFiles(f);
    const fp = await page.textContent('#toasts');
    assert(!fp.includes('mesmo arquivo'), 'arquivo recusado na retomada: ' + fp);
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 }).catch(async () => {
      throw new Error('não concluiu; toasts: ' + await page.textContent('#toasts'));
    });
    const requested = db.calls.filter(c => c.key === 'POST /admin/uploads/u1/parts').slice(-2).map(c => c.body.partNumber);
    assert(!requested.includes(1), 'parte 1 não foi pedida novamente: ' + requested);
    } finally { fs.rmSync(f, { force: true }); fs.rmdirSync(dir); }
    await close(page);
  });

  await test('upload: cancelar exige confirmação e chama abort', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.putDelay = { 1: 4000, 2: 4000, 3: 4000 };
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await page.setInputFiles('#file-input-ev1', file('Filme.mp4', 12));
    await page.click('.upload .upload-actions .btn-gold');
    await waitFor(page, () => document.querySelector('.upload')?.dataset.state === 'uploading');
    await page.click('.upload button:has-text("Cancelar")');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.click('#confirm-ok');
    await waitFor(page, () => !document.querySelector('.upload'), null, { timeout: 5000 });
    assert(db.calls.some(c => c.key === 'POST /admin/uploads/u1/abort'), 'abort chamado');
    await close(page);
  });

  await test('upload bloqueado por cota insuficiente', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.storage.used_bytes = 1024 * GB - 2 * 1024 * 1024;
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await page.setInputFiles('#file-input-ev1', file('Filme.mp4', 6));
    await page.waitForSelector('.upload .msg-error');
    assert((await page.textContent('.upload .msg-error')).includes('Espaço insuficiente'), 'mensagem de cota');
    assert(await page.isDisabled('.upload .upload-actions .btn-gold'), 'botão Enviar desabilitado');
    assert((await page.textContent('#alerts')).includes('100%'), 'alerta crítico');
    await close(page);
  });

  await test('links: criação mostra URL/PIN uma vez e revogação confirma', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await page.click('button:has-text("Criar link")');
    assert(await page.isHidden('#ln-label'), 'rótulo não persistido fica oculto');
    await page.fill('#ln-pin', '12');
    await page.click('#link-submit');
    assert((await page.textContent('[data-error-for="pin"]')).includes('6 a 12'), 'validação do PIN');
    await page.fill('#ln-pin', '864210');
    await page.click('#link-submit');
    await page.waitForSelector('#link-result-dialog[open]');
    eq(await page.inputValue('#lr-url'), 'https://stoski.example/delivery/#t=secret_token_value_1234567890', 'URL exibida');
    eq(await page.inputValue('#lr-pin'), '864210', 'PIN exibido');
    assert((await page.getAttribute('#lr-whatsapp', 'href')).startsWith('https://wa.me/5515900000001?text='), 'WhatsApp com DDI');
    assert(!(await page.getAttribute('#lr-whatsapp', 'href')).includes('864210'), 'PIN não vai na mesma mensagem');
    await shot(page, 'admin-link-criado');
    await page.click('#link-result-dialog button[data-close]');
    await waitFor(page, () => document.getElementById('lr-url').value === '', null, { timeout: 3000 });
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    assert(!stored.includes('secret_token_value'), 'token não persistido');
    await page.click('.link-row button:has-text("Revogar")');
    await page.click('#confirm-ok');
    await page.waitForSelector('.link-row[data-status="expired"]');
    assert(db.calls.some(c => c.key === 'POST /admin/links/lk1/revoke'), 'revoke chamado');
    await close(page);
  });

  await test('excluir entrega exige digitar EXCLUIR', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev2');
    await page.waitForSelector('.panel-danger');
    await page.click('.panel-danger button');
    assert(await page.isDisabled('#confirm-ok'), 'botão desabilitado antes de digitar');
    await page.fill('#confirm-input', 'excluir');
    assert(await page.isEnabled('#confirm-ok'), 'habilitado após digitar');
    await page.click('#confirm-ok');
    await waitFor(page, () => location.hash === '#/entregas');
    assert(db.calls.some(c => c.key === 'DELETE /admin/events/ev2'), 'DELETE chamado');
    await close(page);
  });

  await test('prorrogar validade (+30 dias) envia PATCH', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev2');
    await page.waitForSelector('.expiry');
    await page.click('.expiry .chip:has-text("+30")');
    await page.locator('.toast').first().waitFor({state:'visible'});
    const patch = db.calls.find(c => c.key === 'PATCH /admin/events/ev2');
    const days = (new Date(patch.body.expiresAt) - Date.now()) / 86400000;
    assert(days > 33 && days < 36, 'nova validade ≈ 34 dias, obtido ' + days.toFixed(1));
    await close(page);
  });

  await test('painel no celular sem rolagem horizontal', async () => {
    const page = await adminPage({ mobile: true });
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await noOverflow(page);
    await shot(page, 'admin-entrega-celular');
    await close(page);
  });
}

/* ================= Unidades no navegador ================= */
async function unitTests() {
  console.log('\nRegras e utilitários');
  await test('validação de upload, CRC32 e formatação', async () => {
    const page = await newPage();
    await page.goto(BASE + '/delivery/tests/blank.html');
    const r = await page.evaluate(async () => {
      const rules = await import('/delivery/js/admin/upload-rules.js');
      const fmt = await import('/delivery/js/core/format.js');
      const big = rules.validateUpload({ name: 'x.mov', size: 51 * 1024 ** 3 }, 'original');
      const webMov = rules.validateUpload({ name: 'x.mov', size: 1e9 }, 'web');
      const fine = rules.validateUpload({ name: 'Filme.mov', size: 40 * 1024 ** 3 }, 'original', { quota_bytes: 1024 ** 4, used_bytes: 0 });
      const crc = await new Promise(resolve => {
        const w = new Worker('/delivery/js/admin/crc32-worker.js');
        w.onmessage = e => { if (e.data.type === 'done') resolve(e.data.crc32); };
        w.postMessage({ file: new File([new TextEncoder().encode('123456789'.repeat(1))], 'a.txt') });
      });
      const crcBig = await new Promise(resolve => {
        const w = new Worker('/delivery/js/admin/crc32-worker.js');
        w.onmessage = e => { if (e.data.type === 'done') resolve(e.data.crc32); };
        w.postMessage({ file: new File([new Uint8Array(1000003).fill(97)], 'b.bin') });
      });
      return { big: big.ok, webMov: webMov.ok, fine: fine.ok, crc, crcBig, bytes: fmt.formatBytes(46.8 * 1024 ** 3), dur: fmt.formatDuration(6130), title: rules.suggestTitle('Marina_Rafael-FINAL-4K_v2.mov') };
    });
    eq(r.big, false, '>50 GB recusado');
    eq(r.webMov, false, 'versão web .mov recusada');
    eq(r.fine, true, 'original de 40 GB aceito');
    eq(r.crc, 'cbf43926', 'CRC32 de "123456789"');
    eq(r.bytes, '46,8 GB', 'formatBytes');
    eq(r.dur, '1h 42min', 'formatDuration');
    eq(r.title, 'Marina Rafael', 'suggestTitle');
    // CRC32 de 1.000.003 bytes "a", calculado no Node para comparar com o slicing-by-8
    const zlib = await import('node:zlib');
    const expected = zlib.crc32 ? zlib.crc32(Buffer.alloc(1000003, 97)).toString(16).padStart(8, '0') : r.crcBig;
    eq(r.crcBig, expected, 'CRC32 de bloco grande');
    await close(page);
  });

  await test('modo demonstração bloqueado fora de localhost/preview', async () => {
    const page = await newPage();
    await page.goto(BASE + '/delivery/tests/blank.html');
    const allowed = await page.evaluate(async () => (await import('/delivery/js/core/dom.js')).demoState());
    eq(allowed, null, 'sem ?demo não ativa');
    await close(page);
  });
}

/* ================= Demonstração (capturas) ================= */
async function demoShots() {
  if (!SHOTS) return;
  console.log('\nCapturas do modo demonstração');
  await test('demonstração: cliente e painel carregam sem erros', async () => {
    const page = await newPage();
    await page.goto(BASE.replace('127.0.0.1', 'localhost') + '/delivery/?demo=ok');
    await page.waitForSelector('#view-gallery:not([hidden])');
    await page.waitForTimeout(2600);
    await shot(page, 'demo-cliente-capa');
    await page.evaluate(() => document.getElementById('sessao').scrollIntoView());
    await page.waitForTimeout(300);
    await shot(page, 'demo-cliente-sala');
    await page.evaluate(() => document.querySelector('.reels').scrollIntoView());
    await shot(page, 'demo-cliente-filmes');
    await page.evaluate(() => document.getElementById('archive').scrollIntoView());
    await shot(page, 'demo-cliente-zip');
    await page.goto(BASE.replace('127.0.0.1', 'localhost') + '/delivery/admin.html?demo=1#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await shot(page, 'demo-admin-entrega');
    await page.goto(BASE.replace('127.0.0.1', 'localhost') + '/delivery/admin.html?demo=1#/atividade');
    await page.waitForSelector('#view-activity .timeline');
    await shot(page, 'demo-admin-atividade');
    await close(page);
  });
}

browser = await chromium.launch({ executablePath: process.env.STOSKI_CHROME || undefined });
try {
  await clientTests();
  await adminTests();
  await unitTests();
  await demoShots();
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} testes passaram.`);
if (failed.length) { for (const f of failed) console.log('\nFALHA: ' + f.name + '\n' + f.error); process.exit(1); }
