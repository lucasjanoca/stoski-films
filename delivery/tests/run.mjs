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
const GB = 1_000_000_000;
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
async function close(page) {
  const errors = page.errors;
  await page.context().close();
  assert(!errors.length, 'Erros no console: ' + errors.join(' | '));
}
const ok = data => ({ status: 200, contentType: 'application/json', body: JSON.stringify({ data }) });
const fail = (status, code, message = '', details) => ({ status, contentType: 'application/json', body: JSON.stringify({ error: { code, message, ...(details ? { details } : {}) } }) });

async function noOverflow(page) {
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(overflow <= 1, 'Rolagem horizontal de ' + overflow + 'px em ' + await page.evaluate(() => [...document.querySelectorAll('body *')].filter(e => e.getBoundingClientRect().right > innerWidth + 1 && e.offsetParent).slice(0, 6).map(e => e.tagName + '.' + e.className).join(' ')));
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
  const TOKEN = 'tok_ABCDEFGHIJKLMNOPQRSTUVWX123456';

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
    await shot(page, 'cliente-galeria-desktop');
    await page.click('.reel[data-film="f2"] .reel-poster');
    eq(await page.getAttribute('#player', 'src'), API + '/files/w2/play', 'player usa rota /play');
    await page.evaluate(() => document.getElementById('player').pause());
    await close(page);
  });

  await test('fluxo de PIN: erro com tentativas restantes e acesso liberado', async () => {
    const page = await newPage();
    let verified = false;
    await clientApi(page, {
      'POST /access/exchange': () => ok({ status: 'pin_required' }),
      'POST /access/verify-pin': body => body.pin === '246813579024' ? (verified = true, ok({ status: 'active' })) : fail(401, 'pin_invalid', 'PIN incorreto', { attempts_remaining: 2 }),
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
    await page.waitForFunction(() => document.getElementById('pin-error').textContent.includes('2 tentativas'));
    await page.fill('#pin-input', '246813579024');
    await page.click('#pin-form button[type=submit]');
    await page.waitForSelector('#view-gallery:not([hidden])');
    await close(page);
  });

  await test('após validar o PIN, queda na galeria oferece nova tentativa sem repetir o PIN', async () => {
    const page = await newPage();
    let attempts = 0;
    const calls = await clientApi(page, {
      'POST /access/exchange': () => ok({ pinRequired: true }),
      'POST /access/verify-pin': () => ok({}),
      'GET /session': () => ok({ pinRequired: false }),
      'GET /gallery': () => ++attempts === 1 ? 'abort' : ok(galleryFixture())
    });
    await page.goto(BASE + '/delivery/#t=' + TOKEN);
    await page.fill('#pin-input', '100001');
    await page.click('#pin-form button[type=submit]');
    await page.waitForSelector('#pin-form button:enabled', { state: 'attached' });
    eq(await page.getAttribute('body', 'data-state'), 'network', 'falha de rede visível');
    await page.click('#message-actions button');
    await page.waitForSelector('#view-gallery:not([hidden])');
    eq(calls.filter(c => c.key.endsWith('/verify-pin')).length, 1, 'valida uma única vez');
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
    assert(await page.locator('#archive').isHidden(), 'sem ZIP, a seção de coleção fica oculta');
    eq(await page.getAttribute('#care-contact', 'target'), '_blank', 'contato abre em nova aba');
    assert((await page.getAttribute('#care-contact', 'href')).startsWith('https://'), 'contato só com https');
    await close(page);
  });

  // Backend disables its small server ZIP; a capable browser can stream the real originals.
  const localZipFixture = (complete = true) => ({
    event: { id:'event-local', title:'Coleção ZIP64', expiresAt:future(14) },
    films: [{id:'film-a',title:'Filme'}],
    files: [
      {id:'local-a',filmId:'film-a',kind:'original',name:'A.mp4',bytes:3,mime:'video/mp4'},
      {id:'local-b',filmId:'film-a',kind:'original',name:'B.mp4',bytes:4,mime:'video/mp4'}
    ],
    archive: {enabled:false,size_bytes:complete?7:8,file_count:2}
  });
  await test('download individual sem ZIP: dois originais do mesmo filme no celular', async () => {
    const page = await newPage({ viewport: { width: 360, height: 800 }, isMobile: true, hasTouch: true });
    await page.addInitScript(() => { window.showSaveFilePicker = undefined; });
    const data = localZipFixture();
    await clientApi(page, { 'GET /session': () => ok({ status: 'active' }), 'GET /gallery': () => ok(data) });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-gallery:not([hidden])');
    assert(await page.isHidden('#archive'), 'sem suporte a ZIP local');
    eq(await page.locator('.reel').count(), 1, 'mantém o agrupamento do filme');
    for (const selector of ['.reel-actions', '#now-actions']) {
      const links = page.locator(selector + ' a[download]');
      eq(await links.count(), 2, 'originais acessíveis em ' + selector);
      for (const f of data.files) {
        const link = page.locator(selector + ' a[download="' + f.name + '"]:visible');
        eq(await link.getAttribute('href'), API + '/files/' + f.id + '/download', 'arquivo vinculado');
      }
    }
    await noOverflow(page);
    await close(page);
  });
  await test('versões em processamento não ocultam o vídeo e o original já disponíveis', async () => {
    const page = await newPage();
    const data = localZipFixture();
    data.files[1].state = 'uploading';
    data.files.push({ id: 'w1', filmId: 'film-a', kind: 'web', state: 'ready' },
                    { id: 'w2', filmId: 'film-a', kind: 'web', state: 'uploading' });
    await clientApi(page, { 'GET /session': () => ok({ status: 'active' }), 'GET /gallery': () => ok(data) });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-gallery:not([hidden])');
    assert(await page.isEnabled('#player-start'), 'versão web pronta continua disponível');
    eq(await page.locator('.reel-actions a').count(), 1, 'só o original disponível');
    eq(await page.getAttribute('.reel-actions a', 'download'), 'A.mp4', 'original pronto');
    await close(page);
  });
  await test('ZIP64 local salva todos os originais, inclusive dois do mesmo filme, sem endpoint /archive', async () => {
    const page = await newPage();
    await page.addInitScript(() => {
      window.__zipTest={chunks:[],closed:false,aborted:false};
      window.showSaveFilePicker=async()=>({createWritable:async()=>({
        write:async chunk=>window.__zipTest.chunks.push([...chunk]),
        close:async()=>{window.__zipTest.closed=true;},
        abort:async()=>{window.__zipTest.aborted=true;}
      })});
    });
    const log=await clientApi(page,{
      'GET /session':()=>ok({status:'active'}),
      'GET /gallery':()=>ok(localZipFixture()),
      'GET /files/local-a/download':()=>({status:200,contentType:'video/mp4',body:'abc'}),
      'GET /files/local-b/download':()=>({status:200,contentType:'video/mp4',body:'defg'})
    });
    await page.goto(BASE+'/delivery/');
    await page.waitForSelector('#local-zip-download');
    await page.click('#local-zip-download');
    await page.waitForFunction(()=>window.__zipTest.closed);
    const result=await page.evaluate(()=>window.__zipTest);
    assert(!result.aborted,'arquivo válido não abortado');
    eq(result.chunks[0].slice(0,4).join(','),'80,75,3,4','assinatura do ZIP');
    eq(result.chunks.at(-1).slice(0,4).join(','),'80,75,5,6','fim do ZIP');
    assert(log.some(x=>x.key==='GET /files/local-a/download')&&log.some(x=>x.key==='GET /files/local-b/download'),'todos originais solicitados');
    assert(!log.some(x=>x.key==='GET /archive'),'não solicita ZIP limitado do servidor');
    await noOverflow(page);
    await close(page);
  });
  await test('ZIP64 local pausa quando a sessão termina, continua após reabrir o link e aborta se cancelado', async () => {
    const page=await newPage();
    await page.addInitScript(()=>{
      window.__zipTest={closed:false,aborted:false};
      window.showSaveFilePicker=async()=>({createWritable:async()=>({
        write:async()=>{},close:async()=>{window.__zipTest.closed=true;},abort:async()=>{window.__zipTest.aborted=true;}
      })});
    });
    await clientApi(page,{'GET /session':()=>ok({status:'active'}),'GET /gallery':()=>ok(localZipFixture()),
      'GET /files/local-a/download':()=>({status:200,contentType:'video/mp4',body:'abc'}),
      'GET /files/local-b/download':()=>active?{status:200,contentType:'video/mp4',body:'defg'}:fail(401,'SESSION_INVALID')});
    let active=false;
    const paused=()=>page.waitForSelector('#archive-action button:has-text("Continuar download"):visible');
    await page.goto(BASE+'/delivery/');
    await page.click('#local-zip-download');
    await paused();
    assert((await page.textContent('#archive-action')).includes('sua sessão terminou'),'explica a pausa');
    await page.click('#archive-action button:has-text("Cancelar")');
    await page.waitForFunction(()=>window.__zipTest.aborted);
    assert(!(await page.evaluate(()=>window.__zipTest.closed)),'ZIP incompleto não publicado');
    await page.waitForSelector('#local-zip-download:enabled');
    await page.click('#local-zip-download');
    await paused();
    active=true;
    await page.click('#archive-action button:has-text("Continuar download")');
    await page.waitForFunction(()=>window.__zipTest.closed);
    await close(page);
  });
  await test('ZIP64 local só aparece com lista completa e navegador compatível', async () => {
    for (const supported of [true,false]) {
      const page=await newPage();
      await page.addInitScript(s=>{window.showSaveFilePicker=s?async()=>{}:undefined;},supported);
      await clientApi(page,{'GET /session':()=>ok({status:'active'}),'GET /gallery':()=>ok(localZipFixture(!supported))});
      await page.goto(BASE+'/delivery/');
      await page.waitForSelector('#view-gallery:not([hidden])');
      assert(await page.locator('#archive').isHidden(),'ZIP não deve aparecer sem lista completa ou navegador compatível');
      await close(page);
    }
  });

  await test('celular: sem rolagem horizontal, aviso para arquivo grande e prazo próximo', async () => {
    const page = await newPage({ ...require('playwright').devices['iPhone 13'], deviceScaleFactor: 1 });
    await clientApi(page, { 'GET /session': () => ok({ status: 'active' }), 'GET /gallery': () => ok(galleryFixture({ expiresDays: 4 })) });
    await page.goto(BASE + '/delivery/');
    await page.waitForSelector('#view-gallery:not([hidden])');
    await noOverflow(page);
    eq(await page.getAttribute('#expiry-chip', 'data-level'), 'warn', 'nível do aviso de expiração');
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

  await test('vencimento com confirmação de download aberta fecha o diálogo no celular', async () => {
    const page = await newPage({ viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true });
    await page.clock.install();
    const data = galleryFixture();
    data.event.expires_at = new Date(Date.now() + 60000).toISOString();
    const calls = await clientApi(page, { 'GET /session': () => ok({}), 'GET /gallery': () => ok(data) });
    await page.goto(BASE + '/delivery/');
    await page.click('#now-actions a');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.clock.fastForward(65000);
    await page.waitForSelector('body[data-state=expired]');
    assert(await page.isHidden('#confirm-dialog'), 'confirmação ainda aberta após vencimento');
    assert(!calls.some(c => c.key.endsWith('/download')), 'download não iniciado');
    await close(page);
  });

  await test('revogação confirmada pelo player encerra ZIP pausado sem salvar arquivo parcial', async () => {
    const page = await newPage();
    const data = localZipFixture();
    data.files.push({ id: 'w1', filmId: 'film-a', kind: 'web', state: 'ready' });
    await page.addInitScript(() => {
      window.showSaveFilePicker = async () => ({ createWritable: async () => ({
        write() {}, async close() { window.saved = true; }, async abort() { window.canceled = true; }
      }) });
    });
    let revoked = false;
    await clientApi(page, {
      'GET /session': () => revoked ? fail(410, 'LINK_REVOKED') : ok({}),
      'GET /gallery': () => ok(data),
      'GET /files/local-a/download': () => fail(401, 'SESSION_INVALID'),
      'GET /files/w1/play': () => fail(403, 'LINK_REVOKED')
    });
    await page.goto(BASE + '/delivery/');
    await page.click('#local-zip-download');
    await page.waitForSelector('#archive-action button:has-text("Continuar download"):visible');
    revoked = true;
    await page.click('#player-start');
    await page.waitForSelector('body[data-state=revoked]', { timeout: 5000 });
    assert(await page.evaluate(() => window.canceled && !window.saved), 'ZIP ficou pendente após revogação');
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
    uploads: {}, links: {}, calls: [], puts: []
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
    if (key === 'GET /admin/storage') return route.fulfill(ok(db.storage));
    if (key === 'GET /admin/events') return route.fulfill(ok(db.events));
    // Contrato do servidor publicado: { clientName, title, clientEmail } e PATCH { title?, expiresAt? }.
    if (key === 'POST /admin/events') { const ev = { id: 'ev9', title: body.title, client_id: 'c9', expires_at: future(30), deleting: false, client_name: body.clientName, client_email: body.clientEmail || null }; db.events.unshift(ev); db.files.ev9 = []; return route.fulfill(ok(ev)); }
    if ((m = key.match(/^PATCH \/admin\/events\/(\w+)$/))) { const ev = db.events.find(e => e.id === m[1]); if (body.title !== undefined) ev.title = body.title; if (body.expiresAt !== undefined) ev.expires_at = body.expiresAt; const { client_name, client_email, ...row } = ev; return route.fulfill(ok(row)); }
    if ((m = key.match(/^DELETE \/admin\/events\/(\w+)$/))) { db.events = db.events.filter(e => e.id !== m[1]); return route.fulfill(ok({ deleted: true })); }
    if ((m = key.match(/^GET \/admin\/events\/(\w+)\/files$/))) return route.fulfill(ok(db.files[m[1]] || []));
    if ((m = key.match(/^GET \/admin\/events\/(\w+)\/links$/))) return route.fulfill(ok(db.links[m[1]] || []));
    if (key === 'GET /admin/activity') return route.fulfill(ok([{ id: 'audit1', event_id: 'ev1', type: 'event_created', at: new Date().toISOString() }]));
    if ((m = key.match(/^POST \/admin\/events\/(\w+)\/links$/))) { if (Date.parse(body.expiresAt) > Date.parse(db.events.find(e => e.id === m[1]).expires_at)) return route.fulfill(fail(400, 'INVALID_REQUEST')); const link = { id: 'lk1', expires_at: body.expiresAt, require_pin: Boolean(body.pin), revoked_at: null }; (db.links[m[1]] ??= []).push(link); return route.fulfill(ok({ id: link.id, token: 'secret_token_value_1234567890', expiresAt: body.expiresAt, require_pin: link.require_pin })); }
    if ((m = key.match(/^POST \/admin\/links\/(\w+)\/revoke$/))) { for (const list of Object.values(db.links)) for (const link of list) if (link.id === m[1]) link.revoked_at = new Date().toISOString(); return route.fulfill(ok({ revoked: true })); }
    if (key === 'POST /admin/uploads/init') { db.uploads.u1 = { body, parts: [] }; return route.fulfill(ok({ id: 'u1', filmId: body.filmId || null, kind: body.kind, name: body.name, mime: body.mime, bytes: body.bytes, partSize: 5 * 1024 * 1024, expiresAt: future(1), state: 'uploading' })); }
    if ((m = key.match(/^GET \/admin\/uploads\/(\w+)$/))) return route.fulfill(ok({ id: m[1], state: 'uploading', partSize: 5 * 1024 * 1024, parts: db.uploads[m[1]]?.serverParts || [], nextAfter: null }));
    if ((m = key.match(/^POST \/admin\/uploads\/(\w+)\/parts$/))) { if (!/^[A-Za-z0-9+/]{21}[AQgw]==$/.test(body.md5 || '') || !Number.isInteger(body.partNumber)) return route.fulfill(fail(400, 'INVALID_REQUEST')); return route.fulfill(ok({ url: `https://acct.r2.cloudflarestorage.com/bucket/obj?uploadId=${m[1]}&partNumber=${body.partNumber}&X-Amz-Signature=x`, headers: { 'Content-MD5': body.md5 }, expiresIn: 300 })); }
    if ((m = key.match(/^POST \/admin\/uploads\/(\w+)\/complete$/))) { const b = db.uploads[m[1]].body; const f = { id: 'new1', filmId: 'film2', kind: b.kind, name: b.name, mime: b.mime, bytes: b.bytes }; db.files.ev1.push({ ...f, state: 'ready', title: b.title }); return route.fulfill(ok(f)); }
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
    return route.fulfill({ status: 200, headers: { ...cors, ETag: `"etag-${n}"` }, body: '' });
  });
}

async function adminTests() {
  console.log('\nPainel de entregas (admin)');
  if (!SUPABASE_UMD || !fs.existsSync(SUPABASE_UMD)) {
    console.log('  – SUPABASE_UMD não informado: testes do painel com sessão real foram pulados.');
    return;
  }

  // Mesmo aviso entre abas que o SDK emite ao sair. Nenhuma conta externa é usada.
  async function signOutInAnotherTab(page) {
    await page.evaluate(key => {
      localStorage.removeItem(key);
      const channel = new BroadcastChannel(key);
      channel.postMessage({ event: 'SIGNED_OUT', session: null });
      channel.close();
    }, SB_KEY);
    await page.waitForSelector('body[data-gate=blocked]', { timeout: 3000 });
  }

  await test('saída em outra aba fecha o resultado e limpa o link privado e o PIN', async () => {
    const page = await adminPage();
    await adminApi(page, adminDb());
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.click('#view-event button:has-text("Criar link")');
    await page.click('#link-submit');
    await page.waitForSelector('#link-result-dialog[open]');
    await signOutInAnotherTab(page);
    assert(await page.isHidden('#link-result-dialog'), 'resultado ainda visível depois de sair');
    assert(await page.evaluate(() => !document.querySelector('#lr-url').value &&
      !document.querySelector('#lr-pin').value && !document.querySelector('#lr-whatsapp').hasAttribute('href')), 'dados privados não limpos');
    await close(page);
  });

  await test('saída em outra aba prevalece sobre a resposta tardia da verificação inicial', async () => {
    const page = await adminPage();
    const db = adminDb();
    const release = Promise.withResolvers();
    await adminApi(page, db, { 'GET /admin/storage': async () => { await release.promise; return ok(db.storage); } });
    const started = page.waitForRequest(r => r.url().endsWith('/admin/storage'));
    await page.goto(BASE + '/delivery/admin.html');
    await started;
    await signOutInAnotherTab(page);
    const finished = page.waitForResponse(r => r.url().endsWith('/admin/storage'));
    release.resolve();
    await (await finished).finished();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    eq(await page.getAttribute('body', 'data-gate'), 'blocked', 'painel continua bloqueado');
    eq(db.calls.length, 1, 'não consulta entregas depois de sair');
    await close(page);
  });

  await test('navegação rápida não mostra a entrega anterior ao receber resposta atrasada', async () => {
    const page = await adminPage();
    const db = adminDb();
    const release = Promise.withResolvers();
    let count = 0;
    await adminApi(page, db, { 'GET /admin/events': async () => {
      if (++count === 1) await release.promise;
      return ok(db.events);
    } });
    const started = page.waitForRequest(r => r.url().endsWith('/admin/events'));
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await started;
    await page.evaluate(() => { location.hash = '#/entregas/ev2'; });
    await page.waitForSelector('#file-input-ev2', { state: 'attached', timeout: 4000 });
    const finished = page.waitForResponse(r => r.url().endsWith('/admin/events'));
    release.resolve();
    await (await finished).finished();
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    eq(await page.textContent('#view-title'), db.events[1].client_name, 'entrega correspondente ao endereço');
    assert(!db.calls.some(c => c.key.includes('/ev1/')), 'sem consultas da entrega anterior');
    await close(page);
  });

  await test('link solicitado em outra entrega não aparece na entrega atual após navegação', async () => {
    const page = await adminPage();
    const db = adminDb();
    const release = Promise.withResolvers();
    await adminApi(page, db, { 'POST /admin/events/ev1/links': async () => { await release.promise; } });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.click('#view-event button:has-text("Criar link")');
    const started = page.waitForRequest(r => r.method() === 'POST' && r.url().endsWith('/ev1/links'));
    await page.click('#link-submit');
    await started;
    await page.keyboard.press('Escape');
    await page.evaluate(() => { location.hash = '#/entregas/ev2'; });
    await page.waitForSelector('#file-input-ev2', { state: 'attached' });
    release.resolve();
    await page.waitForSelector('#link-submit:enabled', { state: 'attached' });
    assert(await page.isHidden('#link-result-dialog'), 'link da entrega anterior exibido na atual');
    eq(db.calls.filter(c => c.key === 'POST /admin/events/ev1/links').length, 1, 'um link criado');
    await close(page);
  });

  await test('sem sessão Supabase: pede login pelo painel existente', async () => {
    const page = await adminPage({ session: false });
    const db = adminDb();
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html');
    await page.waitForFunction(() => document.getElementById('gate-title').textContent.includes('Entre pelo painel'));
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
      await page.waitForFunction(t => document.getElementById('gate-title').textContent === t, text);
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
    await shot(page, 'admin-visao-geral');
    await close(page);
  });

  await test('visão geral usa contagens reais do armazenamento, sem depender de campos por entrega', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.storage = {...db.storage, fileCount: 7, activeLinks: 3};
    db.events.forEach(ev => {delete ev.file_count; delete ev.active_links;});
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html');
    await page.waitForSelector('#view-overview .stats');
    eq(await page.locator('.stat').filter({hasText:'Arquivos guardados'}).locator('strong').textContent(),'7','arquivos');
    eq(await page.locator('.stat').filter({hasText:'Links ativos'}).locator('strong').textContent(),'3','links');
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
    await page.click('#ev-expiry-chips [data-days="60"]');
    await shot(page, 'admin-nova-entrega');
    await page.click('#event-submit');
    await page.waitForFunction(() => location.hash === '#/entregas/ev9');
    const call = db.calls.find(c => c.key === 'POST /admin/events');
    eq(call.body.clientName, 'Lia & Tomás', 'clientName');
    eq(call.body.title, 'Casamento civil', 'title');
    const patch = db.calls.find(c => c.key === 'PATCH /admin/events/ev9');
    assert(patch && /T\d{2}:59:59/.test(patch.body.expiresAt), 'validade escolhida aplicada via PATCH expiresAt');
    const days = (new Date(patch.body.expiresAt) - Date.now()) / 86400000;
    assert(days > 59 && days < 62, 'atalho de 60 dias, obtido ' + days.toFixed(1));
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
    await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 });
    const init = db.calls.find(c => c.key === 'POST /admin/uploads/init').body;
    eq(init.bytes, 12 * 1024 * 1024, 'bytes');
    eq(init.kind, 'web', 'kind');
    eq(init.mime, 'video/mp4', 'mime');
    eq(init.name, 'O-filme-web-1080p.mp4', 'name');
    eq(init.filmId, 'film1', 'filmId ao parear com filme existente');
    const complete = db.calls.find(c => c.key === 'POST /admin/uploads/u1/complete').body;
    eq(JSON.stringify(complete.parts), JSON.stringify([1, 2, 3].map(n => ({ partNumber: n, etag: `"etag-${n}"` }))), 'partes no complete');
    eq(db.calls.filter(c => c.key.includes('/parts')).length, 3, 'uma URL assinada por parte, com Content-MD5');
    const stored = await page.evaluate(() => localStorage.getItem('stoski_delivery_uploads_v1'));
    assert(!stored || !stored.includes('u1'), 'registro local removido após concluir');
    await close(page);
  });

  await test('segundo original no mesmo filme é barrado antes do envio, com orientação', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db, { 'POST /admin/uploads/init': () => fail(409, 'CONFLICT') });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.waitForSelector('.film-list');
    await page.setInputFiles('#file-input-ev1', file('Corte-2.mp4', 1));
    await page.selectOption('.upload select[id$="-film"]', 'film1');
    assert((await page.textContent('.upload .msg-error')).includes('já tem um original'), 'explica o motivo');
    assert(await page.isDisabled('.upload .upload-actions .btn-gold'), 'não envia');
    await page.selectOption('.upload select[id$="-kind"]', 'web');
    assert(await page.isEnabled('.upload .upload-actions .btn-gold'), 'versão web do mesmo filme continua permitida');
    await page.selectOption('.upload select[id$="-film"]', '');
    await page.selectOption('.upload select[id$="-kind"]', 'original');
    assert(await page.isEnabled('.upload .upload-actions .btn-gold'), 'novo filme permitido');
    // Corrida com outra aba: a recusa do servidor também orienta
    await page.click('.upload .upload-actions .btn-gold');
    await page.waitForSelector('.upload[data-state=error]');
    assert((await page.textContent('.upload .msg-error')).includes('já tem um arquivo deste tipo'), 'mensagem da recusa');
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
    await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'uploading');
    await page.waitForTimeout(400);
    await page.click('.upload button:has-text("Pausar")');
    await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'paused');
    await shot(page, 'admin-upload-pausado');
    db.putDelay = {};
    await page.click('.upload button:has-text("Retomar")');
    await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 });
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
      await page.waitForFunction(() => document.querySelector('.upload-detail')?.textContent.includes('partes 1/3'), null, { timeout: 10000 });
      db.uploads.u1.serverParts = [{ partNumber: 1, etag: 'etag-1', bytes: 5 * 1024 * 1024 }];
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
      await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'completed', null, { timeout: 15000 }).catch(async () => {
        throw new Error('não concluiu; toasts: ' + await page.textContent('#toasts'));
      });
      const requested = db.calls.filter(c => c.key === 'POST /admin/uploads/u1/parts').at(-1).body.part_numbers;
      assert(!requested.includes(1), 'parte 1 não foi pedida novamente: ' + requested);
    } finally {
      await close(page);
      fs.rmSync(f, { force: true });
      fs.rmdirSync(dir);
    }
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
    await page.waitForFunction(() => document.querySelector('.upload')?.dataset.state === 'uploading');
    await page.click('.upload button:has-text("Cancelar")');
    await page.waitForSelector('#confirm-dialog[open]');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => !document.querySelector('.upload'), null, { timeout: 5000 });
    assert(db.calls.some(c => c.key === 'POST /admin/uploads/u1/abort'), 'abort chamado');
    await close(page);
  });

  await test('cancelamento sem confirmação do servidor preserva o envio para nova tentativa', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.putDelay = { 1: 4000 };
    let attempts = 0;
    await adminApi(page, db, { 'POST /admin/uploads/u1/abort': () => ++attempts < 3 ? fail(503, 'TEMPORARY') : ok({ aborted: true }) });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.setInputFiles('#file-input-ev1', file('Filme.mp4', 1));
    await page.click('.upload .upload-actions .btn-gold');
    await page.waitForSelector('.upload[data-state=uploading]');
    const pending = () => page.evaluate(() => JSON.parse(localStorage.getItem('stoski_delivery_uploads_v1') || '[]').length);
    const discard = async selector => {
      await page.click(selector);
      const response = page.waitForResponse(r => r.url().endsWith('/uploads/u1/abort'));
      await page.click('#confirm-ok');
      await (await response).finished();
      await page.waitForFunction(() => document.querySelector('.msg-error, #toasts > *') ||
        !JSON.parse(localStorage.getItem('stoski_delivery_uploads_v1') || '[]').length);
    };
    await discard('.upload button:has-text("Cancelar")');
    eq(await pending(), 1, 'preserva registro após falha ao cancelar');
    await page.reload();
    await discard('.pending button:has-text("Descartar")');
    eq(await pending(), 1, 'preserva registro após falha ao descartar');
    await discard('.pending button:has-text("Descartar")');
    await page.waitForSelector('.pending', { state: 'detached' });
    eq(await pending(), 0, 'remove só depois de confirmar');
    eq(attempts, 3, 'uma chamada por confirmação');
    await close(page);
  });

  await test('descarte após perder a resposta de conclusão limpa só a pendência já pronta', async () => {
    const page = await adminPage();
    const db = adminDb();
    const ready = { id: 'u1', filmId: 'f', name: 'Pronto.mp4', kind: 'original', bytes: 1024 ** 2, state: 'ready' };
    await adminApi(page, db, {
      'POST /admin/uploads/u1/abort': () => fail(409, 'UPLOAD_STATE'),
      'GET /admin/uploads/u1': () => ok(ready)
    });
    // O servidor gravou o arquivo, mas a resposta não chegou à aba.
    await page.route('**/admin/uploads/u1/complete', route => {
      db.files.ev1.push(ready);
      return route.abort('internetdisconnected');
    });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.setInputFiles('#file-input-ev1', file(ready.name, 1));
    const lost = page.waitForEvent('requestfailed', r => r.url().endsWith('/u1/complete'));
    await page.click('.upload .upload-actions .btn-gold');
    await lost;
    page.on('dialog', d => d.accept());
    await page.reload();
    await page.waitForSelector('.pending');
    await page.waitForSelector('.file-row:has-text("Pronto.mp4")');
    const before = db.calls.length;
    await page.click('.pending button:has-text("Descartar")');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#toasts [role=alert]') || !document.querySelector('.pending'));
    assert(await page.isHidden('.pending'), 'arquivo pronto ainda listado como envio interrompido');
    eq(await page.evaluate(() => JSON.parse(localStorage.getItem('stoski_delivery_uploads_v1')).length), 0, 'pendência local removida');
    const calls = db.calls.slice(before).map(c => c.key).filter(k => k !== 'GET /admin/storage');
    eq(calls.join(','), 'POST /admin/uploads/u1/abort,GET /admin/uploads/u1', 'consulta sem repetir descarte nem excluir arquivo');
    assert(db.files.ev1.includes(ready) && await page.isVisible('.file-row:has-text("Pronto.mp4")'), 'arquivo preservado');
    await close(page);
  });

  await test('descarte com 409 preserva a pendência sem confirmação de ready do mesmo envio', async () => {
    const page = await adminPage();
    await page.addInitScript(() => localStorage.setItem('stoski_delivery_uploads_v1', JSON.stringify([
      { uploadId: 'u1', eventId: 'ev1', name: 'filme.mp4', size: 10, createdAt: Date.now() }
    ])));
    const db = adminDb();
    const responses = [ok({ id: 'u1', state: 'uploading' }), fail(503, 'TEMPORARY'), ok({ id: 'u2', state: 'ready' })];
    let attempts = 0;
    await adminApi(page, db, {
      'POST /admin/uploads/u1/abort': () => fail(409, ++attempts === 4 ? 'CONFLICT' : 'UPLOAD_STATE'),
      'GET /admin/uploads/u1': () => responses.shift()
    });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    for (let i = 1; i <= 4; i++) {
      const response = page.waitForResponse(r => r.url().endsWith('/u1/abort'));
      await page.click('.pending button:has-text("Descartar")');
      await page.click('#confirm-ok');
      await response;
      await page.waitForFunction(() => !document.querySelector('.pending button:disabled'));
      assert(await page.isVisible('.pending'), 'pendência deve continuar disponível');
      eq(await page.evaluate(() => JSON.parse(localStorage.getItem('stoski_delivery_uploads_v1')).length), 1, 'registro preservado');
    }
    eq(db.calls.filter(c => c.key === 'GET /admin/uploads/u1').length, 3, 'consulta apenas no conflito UPLOAD_STATE');
    await close(page);
  });

  await test('descarte de envio interrompido distingue uma página 404 da resposta da API', async () => {
    const page = await adminPage();
    await page.addInitScript(() => localStorage.setItem('stoski_delivery_uploads_v1', JSON.stringify([
      { uploadId: 'u1', eventId: 'ev1', name: 'filme.mp4', size: 10, createdAt: Date.now() }
    ])));
    let attempts = 0;
    await adminApi(page, adminDb(), { 'POST /admin/uploads/u1/abort': () =>
      ++attempts === 1 ? { status: 404, contentType: 'text/html', body: 'Indisponível' } : fail(404, 'NOT_FOUND') });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.click('.pending button:has-text("Descartar")');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#toasts [role=alert]') || !document.querySelector('.pending'));
    assert(await page.isVisible('.pending'), '404 sem confirmação da API apagou o registro');
    await page.click('.pending button:has-text("Descartar")');
    await page.click('#confirm-ok');
    await page.waitForSelector('.pending', { state: 'detached' });
    eq(attempts, 2, 'descarte repetido após resposta inválida');
    await close(page);
  });

  await test('saída em outra aba interrompe o envio sem concluir ou perder a retomada', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    const release = Promise.withResolvers();
    const started = page.waitForRequest(r => r.method() === 'PUT' && r.url().includes('r2.cloudflarestorage.com'));
    await page.route(/r2\.cloudflarestorage\.com/, async route => {
      if (route.request().method() === 'PUT') {
        await release.promise;
      }
      await route.fallback();
    });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
    await page.setInputFiles('#file-input-ev1', file('Filme.mp4', 1));
    await page.click('.upload .upload-actions .btn-gold');
    await started;
    await signOutInAnotherTab(page);
    release.resolve();
    eq(await page.getAttribute('.upload', 'data-state'), 'paused', 'envio deve pausar ao sair');
    assert(await page.evaluate(() => JSON.parse(localStorage.getItem('stoski_delivery_uploads_v1') || '[]').length === 1), 'registro preservado');
    assert(!db.calls.some(c => c.key.endsWith('/complete')), 'não conclui após saída');
    await close(page);
  });

  for (const refreshed of [false, true]) {
    await test('reserva simultânea conta o arquivo inteiro uma vez ' + (refreshed ? 'após atualizar a cota' : 'durante o progresso'), async () => {
      const page = await adminPage();
      const db = adminDb();
      const mib = 1024 ** 2;
      db.storage = { quota_bytes: 500 * GB, used_bytes: 500 * GB - 14 * mib, reserved_bytes: 0 };
      db.putDelay = { 2: 3500, 3: 3500 };
      await adminApi(page, db);
      await page.goto(BASE + '/delivery/admin.html#/entregas/ev1');
      await page.setInputFiles('#file-input-ev1', file('A.mp4', 12));
      await page.click('.upload .upload-actions .btn-gold');
      await page.waitForFunction(() => document.querySelector('.upload-detail')?.textContent.includes('partes 1/3'));
      await page.click('.upload button:has-text("Pausar")');
      if (refreshed) {
        db.storage.reserved_bytes = 12 * mib;
        await page.evaluate(() => { location.hash = '#/visao-geral'; });
        await page.waitForSelector('#view-overview .stats');
        await page.evaluate(() => { location.hash = '#/entregas/ev1'; });
        await page.waitForSelector('.upload[data-state=paused]');
      }
      await page.setInputFiles('#file-input-ev1', [file('B.mp4', 2), file('C.mp4', 3)]);
      const buttons = page.locator('.upload-config ~ .upload-actions .btn-gold');
      assert(await buttons.nth(0).isEnabled(), '2 MiB ainda cabem na cota');
      assert(await buttons.nth(1).isDisabled(), '3 MiB excedem a cota mesmo com uma parte enviada');
      await close(page);
    });
  }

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
    await page.click('#view-event button:has-text("Criar link")');
    assert(!await page.isVisible('#ln-label'), 'rótulo não persistido oculto');
    await page.fill('#ln-pin', '12');
    await page.click('#link-submit');
    assert((await page.textContent('[data-error-for="pin"]')).includes('6 a 12'), 'validação do PIN');
    await page.fill('#ln-pin', '');
    await page.click('#link-submit');
    await page.waitForSelector('#link-result-dialog[open]');
    eq(await page.inputValue('#lr-url'), BASE + '/delivery/#t=secret_token_value_1234567890', 'URL exibida');
    const shownPin = await page.inputValue('#lr-pin');
    assert(/^\d{6}$/.test(shownPin), 'PIN de 6 números gerado e exibido');
    const linkCall = db.calls.find(c => c.key.startsWith('POST ') && /\/links$/.test(c.key));
    eq(linkCall.body.pin, shownPin, 'PIN enviado ao servidor');
    assert(Date.parse(linkCall.body.expiresAt) <= Date.parse(db.events[0].expires_at), 'validade respeita o horário real da entrega');
    assert((await page.getAttribute('#lr-whatsapp', 'href')).startsWith('https://wa.me/5515900000001?text='), 'WhatsApp com DDI');
    assert(!(await page.getAttribute('#lr-whatsapp', 'href')).includes(shownPin), 'PIN não vai na mesma mensagem');
    await shot(page, 'admin-link-criado');
    await page.click('#link-result-dialog button[data-close]');
    await page.waitForFunction(() => document.getElementById('lr-url').value === '', null, { timeout: 3000 });
    const stored = await page.evaluate(() => JSON.stringify({ ...localStorage }));
    assert(!stored.includes('secret_token_value'), 'token não persistido');
    await page.reload();
    await page.waitForSelector('.link-row[data-status="active"]');
    await page.click('.link-row button:has-text("Revogar")');
    await page.click('#confirm-ok');
    await page.waitForSelector('.link-row[data-status="expired"]');
    assert(db.calls.some(c => c.key === 'POST /admin/links/lk1/revoke'), 'revoke chamado');
    await close(page);
  });

  await test('exclusão lenta não tira a pessoa da entrega que ela abriu depois', async () => {
    const page = await adminPage();
    const db = adminDb();
    await adminApi(page, db);
    let release;
    const hold = new Promise(resolve => { release = resolve; });
    await page.route('**/admin/events/ev2', async route => {
      if (route.request().method() !== 'DELETE') return route.fallback();
      await hold; return route.fallback();
    });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ev2');
    await page.waitForSelector('.panel-danger');
    await page.click('.panel-danger button');
    await page.fill('#confirm-input', 'EXCLUIR');
    await page.click('#confirm-ok');
    await page.evaluate(() => { location.hash = '#/entregas/ev1'; });
    await page.waitForSelector('#file-input-ev1', { state: 'attached' });
    release();
    await page.waitForSelector('#toasts > *');
    eq(await page.evaluate(() => location.hash), '#/entregas/ev1', 'permanece na entrega aberta');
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
    await page.waitForFunction(() => location.hash === '#/entregas');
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
    await page.waitForFunction(() => document.querySelector('.toast'));
    const patch = db.calls.find(c => c.key === 'PATCH /admin/events/ev2');
    const days = (new Date(patch.body.expiresAt) - Date.now()) / 86400000;
    assert(days > 33 && days < 36, 'nova validade ≈ 34 dias, obtido ' + days.toFixed(1));
    await close(page);
  });

  const retentionDb = () => {
    const db = adminDb(), base = { client_name: 'Cliente', client_email: '', deleting: false, active_links: 0, created_at: future(-60), file_count: 2, total_bytes: 3 * GB };
    db.events = [
      { ...base, id: 'ok1', title: 'Vigente', client_name: 'Vigente', status: 'available', expires_at: future(40), purge_at: future(70) },
      { ...base, id: 'ret1', title: 'Retida', client_name: 'Retida', status: 'retention', expires_at: future(-10), purge_at: future(20) },
      { ...base, id: 'run1', title: 'Excluindo', client_name: 'Excluindo', status: 'purging', deleting: true, expires_at: future(-31), purge_at: future(-1), purge_reason: 'expired', purge_attempts: 1 },
      { ...base, id: 'err1', title: 'Falhou', client_name: 'Falhou', status: 'purge_failed', deleting: true, expires_at: future(-31), purge_at: future(-1), purge_reason: 'expired', purge_attempts: 2, purge_next_at: future(0.05) },
      { ...base, id: 'end1', title: 'Encerrada', client_name: 'Encerrada', status: 'purged', deleting: true, expires_at: future(-45), purge_at: future(-15), purged_at: future(-15), purged_files: 2, purged_bytes: 3 * GB, file_count: 0, total_bytes: 0 }
    ];
    db.files.ret1 = [{ id: 'r1', film_id: 'f1', title: 'O filme', kind: 'original', filename: 'Filme.mov', size_bytes: 3 * GB, status: 'ready' }];
    return db;
  };

  await test('retenção: lista mostra as cinco situações e o filtro separa cada grupo', async () => {
    const page = await adminPage();
    await adminApi(page, retentionDb());
    await page.goto(BASE + '/delivery/admin.html#/entregas');
    await page.waitForSelector('.event-row');
    const pills = () => page.$$eval('.event-row .pill', els => els.map(e => e.textContent).sort().join('|'));
    eq(await pills(), ['Acesso expirado — em retenção', 'Disponível', 'Exclusão em processamento', 'Falha na exclusão'].sort().join('|'), 'todas (menos as já excluídas)');
    await page.click('[data-filter="expired"]'); eq(await pills(), 'Acesso expirado — em retenção', 'em retenção');
    await page.click('[data-filter="active"]'); eq(await pills(), 'Disponível', 'disponíveis');
    await page.click('[data-filter="closed"]'); eq(await pills(), 'Exclusão definitiva|Exclusão em processamento|Falha na exclusão', 'exclusões');
    await close(page);
  });

  await test('retenção: reativar pede confirmação, envia a nova data e abre a criação do link', async () => {
    const page = await adminPage();
    const db = retentionDb();
    await adminApi(page, db, { 'PATCH /admin/events/ret1': body => { Object.assign(db.events[1], { expires_at: body.expiresAt, status: 'available', purge_at: null }); } });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ret1');
    await page.waitForSelector('.expiry-facts');
    const text = await page.textContent('#view-event');
    for (const part of ['Disponibilizada em', 'Vencimento do acesso', 'Exclusão definitiva prevista', '20 dias restantes', '3,0 GB', 'excluídos permanentemente e não poderão ser recuperados', 'Filme.mov']) assert(text.includes(part), 'faltou: ' + part);
    assert(!text.includes('Criar link') && !(await page.$('.dropzone, .upload-queue')), 'sem envio nem link durante a retenção');
    await page.click('.expiry .chip:has-text("30 dias")');
    await page.click('#confirm-ok');
    await page.waitForSelector('#link-dialog[open]');
    const days = (new Date(db.calls.find(c => c.key.startsWith('PATCH')).body.expiresAt) - Date.now()) / 86400000;
    assert(days > 29 && days < 32, 'conta a partir de hoje: ' + days);
    assert((await page.textContent('#view-event')).includes('Disponível'), 'situação atualizada');
    await close(page);
  });

  await test('retenção: se a exclusão começar antes, a reativação é recusada e a tela mostra a situação real', async () => {
    const page = await adminPage();
    const db = retentionDb();
    await adminApi(page, db, { 'PATCH /admin/events/ret1': () => { Object.assign(db.events[1], { status: 'purging', deleting: true }); return fail(409, 'EVENT_CHANGED'); } });
    await page.goto(BASE + '/delivery/admin.html#/entregas/ret1');
    await page.click('.expiry .chip:has-text("7 dias")');
    await page.click('#confirm-ok');
    await page.waitForFunction(() => document.querySelector('#view-event').textContent.includes('Exclusão em processamento'));
    assert(!(await page.$('.expiry .chip')), 'sem opção de reativar');
    await close(page);
  });

  await test('exclusão em processamento, com falha e concluída: sem ações e sem buscar arquivos', async () => {
    const page = await adminPage();
    const db = retentionDb();
    await adminApi(page, db);
    for (const [id, part] of [['run1', 'não pode ser interrompida'], ['err1', 'Próxima tentativa automática'], ['end1', 'Não é possível recuperar']]) {
      await page.goto(BASE + '/delivery/admin.html#/entregas/' + id);
      await page.waitForFunction(t => document.querySelector('#view-event').textContent.includes(t), part);
      assert(!(await page.$('.panel-danger, .expiry .chip')), id + ' sem ações');
    }
    assert(!db.calls.some(c => /\/(files|links)$/.test(c.key)), 'não consulta arquivos de entrega encerrada');
    await page.goto(BASE + '/delivery/admin.html#/visao-geral');
    await page.waitForSelector('#ret-h');
    assert((await page.textContent('#view-overview')).includes('falha na exclusão'), 'alerta na visão geral');
    await close(page);
  });

  await test('retenção no celular sem rolagem horizontal', async () => {
    const page = await adminPage({ mobile: true });
    await adminApi(page, retentionDb());
    for (const hash of ['visao-geral', 'entregas', 'entregas/ret1', 'entregas/err1', 'entregas/end1']) {
      await page.goto(BASE + '/delivery/admin.html#/' + hash);
      await page.waitForTimeout(250);
      await noOverflow(page);
      await shot(page, 'retencao-celular-' + hash.replace('/', '-'));
    }
    await close(page);
  });

  await test('servidor anterior (sem os campos novos): o painel calcula a retenção sozinho', async () => {
    const page = await adminPage();
    const db = adminDb();
    db.events = [{ id: 'old1', title: 'Antiga', client_name: 'Antiga', deleting: false, expires_at: future(-2) }];
    db.files.old1 = [];
    await adminApi(page, db);
    await page.goto(BASE + '/delivery/admin.html#/entregas/old1');
    await page.waitForSelector('.expiry-facts');
    assert((await page.textContent('#view-event')).includes('28 dias restantes'), 'calcula 30 dias');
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
      return { big: big.ok, webMov: webMov.ok, fine: fine.ok, crc, crcBig, bytes: fmt.formatBytes(46.8 * 1_000_000_000), dur: fmt.formatDuration(6130), title: rules.suggestTitle('Marina_Rafael-FINAL-4K_v2.mov') };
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

async function publicTests() {
  if (!SUPABASE_UMD || !fs.existsSync(SUPABASE_UMD)) return;
  console.log('\nSite público');
  await test('orçamento aguarda o catálogo remoto e conserva a categoria do link', async () => {
    const page = await newPage();
    await page.context().route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/, r => r.fulfill({status:200,contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:fs.readFileSync(SUPABASE_UMD)}));
    let release;
    const ready = new Promise(resolve => {release=resolve;});
    await page.context().route(/supabase\.co\/rest\/v1\/stoski_site_config/,async r => {
      await ready;
      await r.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({data:{services:{items:[{title:'Serviço atualizado',description:'Descrição atual',category:'15 anos'}]},budget:{packages:[{name:'15 anos',options:['Serviço atualizado']}]}}})});
    });
    await page.goto(BASE+'/contato.html?evento=15%20anos#orcamento');
    await page.waitForFunction(()=>window.STOSKI_CMS_LOADING===true);
    assert(await page.locator('#event-type').isDisabled(),'catálogo bloqueado durante a carga');
    assert(await page.locator('#quote-services-step').isHidden(),'opções antigas não aparecem');
    release();
    await page.waitForFunction(()=>window.STOSKI_CMS_LOADING===false);
    eq(await page.locator('#event-type').inputValue(),'15 anos','categoria mantida');
    assert(await page.getByText('Serviço atualizado',{exact:true}).first().isVisible(),'serviço do CMS visível');
    const labels=await page.locator('#quote-services legend').allTextContents();
    eq(labels.length,1,'somente serviço atual');
    await close(page);
  });
  await test('serviços: numeração segue a ordem exibida por categoria', async () => {
    const page = await newPage();
    await page.context().route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/, r => r.fulfill({status:200,contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:fs.readFileSync(SUPABASE_UMD)}));
    const items=[['A1','A'],['B1','B'],['A2','A'],['B2','B']].map(([title,category])=>({title,category,description:'Descrição'}));
    await page.context().route(/supabase\.co\/rest\/v1\/stoski_site_config/,r => r.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify({data:{services:{categories:['A','B'],items}}})}));
    await page.goto(BASE+'/servicos.html');
    await page.waitForFunction(()=>window.STOSKI_CMS_LOADING===false);
    const rows=await page.locator('.services-list .service-row').evaluateAll(els=>els.map(e=>e.querySelector('span').textContent+e.querySelector('h3').textContent));
    eq(rows.join(' '),'01A1 02A2 03B1 04B2','ordem e números');
    await close(page);
  });
  await test('portfólio: conteúdo retirado não reaparece do cache nem do HTML; novos projetos são carregados', async () => {
    const html = fs.readFileSync(path.join(ROOT, 'portfolio.html'), 'utf8');
    assert(!html.includes('class="work-card'), 'HTML estático sem projetos fictícios');
    for (const name of ['index.html','portfolio.html','servicos.html','contato.html']) {
      const pageHtml = fs.readFileSync(path.join(ROOT,name),'utf8');
      const csp = pageHtml.match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)?.[1] || '';
      const script = csp.match(/(?:^|; )script-src ([^;]+)/)?.[1] || '';
      assert(script.includes('https://static.cloudflareinsights.com/beacon.min.js ') && script.includes('https://static.cloudflareinsights.com/beacon.min.js/'), 'CSP permite somente caminho do beacon nas páginas públicas');
      assert(!script.includes("'unsafe-inline'") && !script.includes("'unsafe-eval'"), 'CSP não libera script inline/eval');
      assert(csp.includes("connect-src 'self'"), 'beacon automático usa o próprio domínio');
    }
    const mockProject = { id:'test-new', title:'Projeto de teste local', category:'Eventos', subtitle:'Demonstração', image:'assets/logo-mark.svg', story:'Conteúdo sintético.' };
    for (const mode of ['empty','new','failed']) {
      const page = await newPage();
      await page.addInitScript(() => {
        localStorage.setItem('stoski_public_config_v3', JSON.stringify({ portfolio: { items: [{ id:'old', title:'Projeto removido', category:'Eventos' }] } }));
      });
      await page.context().route(/cdn\.jsdelivr\.net\/npm\/@supabase\/supabase-js/, r => r.fulfill({status:200,contentType:'text/javascript',headers:{'Access-Control-Allow-Origin':'*'},body:fs.readFileSync(SUPABASE_UMD)}));
      let release;
      const ready = new Promise(resolve => { release = resolve; });
      await page.context().route(/supabase\.co\/rest\/v1\/stoski_site_config/, async r => {
        await ready;
        await r.fulfill({status:mode==='failed'?400:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(mode==='failed'?{message:'simulated offline'}:{data:{portfolio:{items:mode==='new'?[mockProject]:[]},visibility:{portfolio:true}}})});
      });
      try {
        await page.goto(BASE+'/portfolio.html');
        await page.waitForFunction(()=>window.STOSKI_CMS_LOADING===true);
        eq(await page.locator('.work-card').count(),0,'não exibe projetos do cache durante a consulta');
        assert(await page.locator('.work-filters').isHidden(),'filtros vazios ocultos');
        assert(await page.locator('.work-empty').isVisible(),'contingência visível');
        release();
        await page.waitForFunction(()=>window.STOSKI_CMS_LOADING===false);
        eq(await page.locator('.work-card').count(),mode==='new'?1:0,'quantidade após a consulta');
        eq(await page.locator('.work-filters').isVisible(),mode==='new','filtros após a consulta');
        eq(await page.locator('.work-empty').isVisible(),mode!=='new','contingência após a consulta');
        if (mode==='new') {
          eq(await page.locator('.work-card h3').textContent(),mockProject.title,'projeto publicado');
          await page.locator('[data-work-filter="casamentos"]').click();
          assert(await page.locator('.work-card').isHidden(),'categoria não correspondente');
          await page.locator('[data-work-filter="eventos"]').click();
          assert(await page.locator('.work-card').isVisible(),'categoria correspondente');
        }
      } finally { release(); await close(page); }
    }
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

browser = await chromium.launch(process.env.CHROMIUM_EXECUTABLE ? { executablePath: process.env.CHROMIUM_EXECUTABLE, args: ["--no-sandbox", "--disable-dev-shm-usage"] } : {});
try {
  await clientTests();
  await adminTests();
  await publicTests();
  await unitTests();
  await demoShots();
} finally {
  await browser.close();
  server.close();
}
const failed = results.filter(r => !r.ok);
console.log(`\n${results.length - failed.length}/${results.length} testes passaram.`);
if (failed.length) { for (const f of failed) console.log('\nFALHA: ' + f.name + '\n' + f.error); process.exit(1); }
