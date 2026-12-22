// Node 24 + Playwright, Chrome com H.264. Apenas o download acessa HTTP local. As demais requisições são interceptadas.
import { createServer } from 'node:http';
import { createRequire } from 'node:module';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, resolve, sep, extname } from 'node:path';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
const { chromium } = createRequire(import.meta.url)('playwright');
const root = resolve(import.meta.dirname, '../..');
const { AUDIT_MEDIA: media, AUDIT_AXE: axe, AUDIT_CHROME: chrome, AUDIT_OUT: out } = process.env;
const film = readFileSync(join(media, 'curto.mp4'));
const cover = readFileSync(join(media, 'capa.webp'));
const sha = (b) => createHash('sha256').update(b).digest('hex');
const browser = await chromium.launch({
  executablePath: chrome,
  headless: true,
  args: ['--disable-background-networking', '--disable-quic']
});
console.log(browser.version());
const server = createServer((req, res) => {
  if (req.url !== '/api/delivery/v1/files/original/download') {
    res.writeHead(404).end();
    return;
  }
  res.writeHead(200, {
    'Content-Length': film.length,
    'Content-Type': 'video/mp4',
    'Content-Disposition': 'attachment; filename=teste.mp4'
  });
  res.end(film);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const base = 'http://127.0.0.1:' + server.address().port;
const results = [],
  matrix = [];
if (out) mkdirSync(out, { recursive: true });
const modes = new Set(process.argv.slice(2));
const wanted = (mode) => !modes.size || modes.has(mode);
const future = new Date(Date.now() + 90 * 86400000).toISOString();
const types = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css',
  '.js': 'text/javascript',
  '.svg': 'image/svg+xml',
  '.webmanifest': 'application/manifest+json'
};
const event = { id: 'e', title: 'Exibição de teste', client_name: 'Cliente fictício', expires_at: future };
function fakeClient(base) {
  if (location.search.includes('sem-sdk')) return;
  const data = {
    portfolio: {
      items: ['A', 'B'].map((id) => ({
        id,
        title: 'Cena ' + id,
        category: 'Eventos',
        image: base + '/capa.webp',
        video: base + '/curto.mp4'
      }))
    },
    services: { items: [{ title: 'Filme teste', description: 'Produção fictícia', category: 'Eventos' }] },
    budget: { packages: [{ id: 'eventos', name: 'Eventos', options: ['Filme teste'] }] }
  };
  if (location.search.includes('perfil-teste')) {
    data.social = { instagramUrl: 'https://example.invalid/teste' };
    data.showreel = { video: base + '/curto.mp4', title: 'Vídeo de teste' };
  }
  const auth = {
    onAuthStateChange() {},
    getSession: async () => ({
      data: { session: { access_token: 'teste', user: { id: 'local', email: 'qa@example.invalid' } } }
    }),
    mfa: { getAuthenticatorAssuranceLevel: async () => ({ data: { currentLevel: 'aal2' } }) }
  };
  const db = {
    select() {
      return this;
    },
    eq() {
      return this;
    },
    maybeSingle: async () => ({ data: { role: 'owner', name: 'QA' } }),
    order: async () => ({ data: [] }),
    single() {
      return this;
    },
    abortSignal() {
      return this;
    },
    then(ok) {
      ok({ data: { data, revision: 1 } });
    }
  };
  const storage = {
    from() {
      return this;
    },
    upload: () =>
      new Promise((r) => {
        window.finishUpload = () => r({});
      }),
    getPublicUrl: () => ({ data: { publicUrl: base + '/nova.webp' } })
  };
  window.supabase = {
    createClient: () => ({
      auth,
      from: () => db,
      storage,
      rpc: () => ({
        single: async () => {
          throw new Error('simulated RPC rejection');
        }
      })
    })
  };
}
async function check(name, fn, width = 1280, height = 850) {
  if (process.env.AUDIT_FILTER && !new RegExp(process.env.AUDIT_FILTER).test(name)) return;
  const context = await browser.newContext({
    acceptDownloads: true,
    viewport: { width, height },
    isMobile: width < 1000,
    hasTouch: width < 1000,
    serviceWorkers: 'block',
    reducedMotion: 'reduce'
  });
  const page = await context.newPage(),
    errors = [],
    state = { plays: 0, pins: 0, exchange: 0, expires: future };
  page.setDefaultTimeout(4500);
  page.on('pageerror', (e) => errors.push(e.message));
  await context.addInitScript(fakeClient, base);
  await context.route('**/*', async (route) => {
    const req = route.request(),
      url = new URL(req.url()),
      p = url.pathname;
    if (url.origin !== base) return route.abort('blockedbyclient');
    const ok = (data) => route.fulfill({ json: { data } }),
      bad = (status, code) => route.fulfill({ status, json: { error: { code } } });
    const action = p.replace('/api/delivery/v1', '');
    if (action === '/access/exchange') {
      state.exchange++;
      if (state.disconnect && state.exchange === 1) return route.abort('internetdisconnected');
      if (state.revoked) return bad(410, 'LINK_REVOKED');
      return ok({ pinRequired: !!state.pin });
    }
    if (action === '/access/verify-pin') {
      state.pins++;
      if (req.postDataJSON().pin !== '012345') return bad(403, 'PIN_INVALID_OR_LOCKED');
      state.pin = false;
      return ok({});
    }
    if (action === '/session')
      return state.revoked
        ? bad(410, 'LINK_REVOKED')
        : state.disconnect && state.exchange < 2
          ? bad(401, 'SESSION_REQUIRED')
          : ok({ pinRequired: !!state.pin });
    if (action === '/gallery')
      return ok({
        event: { ...event, expires_at: state.expires, cover_url: '/capa.webp' },
        films: [{ id: 'f', title: 'Teste de projeção' }],
        files: ['original', 'web'].map((kind) => ({
          id: kind,
          filmId: 'f',
          name: 'teste.mp4',
          kind,
          state: 'ready',
          bytes: film.length,
          mime: 'video/mp4'
        })),
        archive: { enabled: false, file_count: 1, size_bytes: film.length }
      });
    if (req.method() === 'PATCH') state.patches = (state.patches || 0) + 1;
    if (action === '/admin/storage') return ok({ limitBytes: 500e9, committedBytes: 100, reservedBytes: 0 });
    if (action === '/admin/events') return ok([event]);
    if (action === '/admin/events/e/links' && req.method() === 'POST')
      return ok({ id: 'link', token: 'local_test_only_123456' });
    if (action.startsWith('/admin/')) return ok([]);
    if (action === '/files/original/download') return route.continue();
    if (action.endsWith('/play') || p === '/curto.mp4') {
      state.plays++;
      if (state.revoked) return bad(403, 'LINK_REVOKED');
      if (state.broken) return bad(503, 'TEMPORARY');
      const range = req.headers().range;
      const start = Number(range?.match(/bytes=(\d+)/)?.[1] || 0);
      return route.fulfill({
        status: range ? 206 : 200,
        body: film.subarray(start),
        contentType: 'video/mp4',
        headers: {
          'Accept-Ranges': 'bytes',
          ...(range ? { 'Content-Range': 'bytes ' + start + '-' + (film.length - 1) + '/' + film.length } : {})
        }
      });
    }
    if (/\.(webp|png|jpg)$/.test(p)) return route.fulfill({ contentType: 'image/webp', body: cover });
    const path = resolve(root, '.' + p + (p.endsWith('/') ? 'index.html' : ''));
    if (!path.startsWith(root + sep) || !types[extname(path)]) return route.abort();
    return route.fulfill({ contentType: types[extname(path)], body: readFileSync(path) });
  });
  try {
    const info = await fn(page, state);
    assert.deepEqual(errors, []);
    console.log('OK', name, info || '');
    results.push({ name, ok: true, info });
  } catch (e) {
    console.log('FALHA', name, String(e).slice(0, 320), errors);
    results.push({ name, ok: false, error: String(e).slice(0, 500), errors });
    process.exitCode = 1;
  } finally {
    await context.close();
  }
}
const room = base + '/delivery/#t=local_test_only_123456';
const admin = base + '/delivery/admin.html#/entregas/e';
const visible = (p, sel) => p.locator(sel).first().waitFor({ state: 'visible' });
const playing = (p) => p.waitForFunction(() => document.querySelector('#player').currentTime > 0.1);
if (wanted('public')) {
  await check('Capa sem configuração e perfil inválido usam alternativas oficiais', async (p) => {
    await p.goto(base + '/portfolio.html?perfil-teste');
    await visible(p, '#showreel');
    assert.equal(await p.getAttribute('#showreel-cover', 'src'), 'assets/media/hero-casamento.webp');
    assert.equal(await p.locator('a[href*="example.invalid"]').count(), 0);
    assert((await p.locator('a[href*="instagram.com/stoski_films"]').count()) > 0);
  });
}
if (wanted('extra')) {
  await check('SDK ausente mostra orientação e bloqueia login', async (p) => {
    await p.goto(base + '/admin.html?sem-sdk');
    await visible(p, '#auth-status');
    assert.match(await p.innerText('#auth-status'), /recarregue/);
    assert(await p.isDisabled('#google-login'));
  });
  await check('Identificador duplicado não publica outro vídeo no mesmo cartão', async (p) => {
    await p.goto(base + '/admin.html');
    await p.click('[data-open-panel="portfolio"]');
    await p.locator('.advanced-fields summary').first().click();
    await p.locator('input[data-key=id]').first().fill('B');
    await p.click('#save-btn');
    assert.match(await p.innerText('#global-status'), /identificador/);
  });
  await check('Endereço interno incompleto volta à lista de entregas', async (p) => {
    await p.goto(base + '/delivery/admin.html#/entregas/%');
    await visible(p, '#view-events');
  });
  await check('Reduzir prazo no editor pede confirmação e respeita cancelamento', async (p, s) => {
    await p.goto(admin);
    await p.getByText('Editar dados').click();
    await p.fill('#ev-expires', '2020-01-01');
    await p.click('#event-submit');
    await visible(p, '#confirm-dialog');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#event-submit:enabled');
    assert(await p.isVisible('#event-dialog'));
    assert.equal(s.patches || 0, 0);
  });
}
if (wanted('integration')) {
  for (const [w, h] of [
    [360, 800],
    [820, 1180],
    [1440, 900]
  ]) {
    await check(
      'Entregas dentro do painel ' + w,
      async (p) => {
        await p.goto(base + '/admin.html#entregas');
        const frame = p.frameLocator('#deliveries-frame');
        await frame.locator('#view-overview').waitFor({ state: 'visible' });
        const overflow = await frame.locator('html').evaluate((el) => el.scrollWidth - el.clientWidth);
        assert(overflow <= 1, 'overflow no iframe ' + overflow);
        assert(await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth + 1));
        return { overflow };
      },
      w,
      h
    );
  }
  await check(
    'Orçamento no tablet valida, seleciona e limpa sem enviar mensagem',
    async (p) => {
      await p.goto(base + '/contato.html?evento=Eventos');
      await p.waitForFunction(() => document.querySelector('#event-type').value === 'Eventos');
      await p.click('#budget-form button[type=submit]');
      assert.match(await p.innerText('#form-status'), /Revise/);
      await p.locator('.quote-toggle label').last().click();
      assert.match(await p.innerText('#quote-summary-list'), /Filme teste/);
      await p.click('#quote-clear');
      assert.equal(await p.locator('#quote-summary-list li').count(), 0);
    },
    820,
    1180
  );
  await check('Portfólio com teclado abre e fecha o filme do filtro ativo', async (p) => {
    await p.goto(base + '/portfolio.html');
    await p.click('[data-work-filter=eventos]');
    await p.locator('.work-play').first().focus();
    await p.keyboard.press('Enter');
    await visible(p, '#video-modal');
    await p.keyboard.press('Escape');
    await p.waitForSelector('#video-modal', { state: 'hidden' });
  });
}
if (wanted('bugs')) {
  await check('Troca interrompida e nova tentativa sem token na barra', async (p, s) => {
    s.disconnect = true;
    await p.goto(room);
    assert(!p.url().includes('local_test'));
    await p.locator('#message-actions button').click();
    await visible(p, 'body:is([data-view="message"],[data-view="gallery"])');
    assert.equal(s.exchange, 2);
    assert(await p.isVisible('#view-gallery'));
  });
  await check('Entrega já vencida na resposta da galeria', async (p, s) => {
    s.expires = new Date(Date.now() - 1000).toISOString();
    await p.goto(room);
    await visible(p, 'body:is([data-view="message"],[data-view="gallery"])');
    assert(await p.isVisible('#view-message'));
    assert(await p.isHidden('#view-gallery'));
  });
  await check('Player recupera a mesma fonte depois de erro transitório', async (p, s) => {
    s.broken = true;
    await p.goto(room);
    await p.click('#player-start');
    await visible(p, '#player-error');
    s.broken = false;
    await p.click('#player-error button');
    await playing(p);
    assert(await p.isHidden('#player-error'));
  });
  await check('Reordenação durante envio preserva a capa do projeto A', async (p) => {
    await p.goto(base + '/admin.html');
    await p.click('[data-open-panel="portfolio"]');
    await p.locator('[data-upload-object][data-key="image"]').first().setInputFiles(join(media, 'capa.webp'));
    await p.waitForFunction(() => !!window.finishUpload);
    await p.locator('[data-move-item="down"][data-list-path="portfolio.items"]').first().click();
    await p.evaluate(() => window.finishUpload());
    await p.waitForFunction(() =>
      [...document.querySelectorAll('input[type=text][data-key=image]')].some((i) => i.value.endsWith('nova.webp'))
    );
    const row = await p
      .locator('.portfolio-editor')
      .evaluateAll(
        (rows) =>
          rows
            .find((r) => r.querySelector('input[type=text][data-key=image]').value.endsWith('nova.webp'))
            .querySelector('input[data-key=title]').value
      );
    assert.equal(row, 'Cena A');
  });
  await check('Publicação rejeitada mantém o rascunho e permite repetir', async (p) => {
    await p.goto(base + '/admin.html');
    await p.click('[data-open-panel="portfolio"]');
    await p.locator('input[data-key=title][data-object-path="portfolio.items"]').first().fill('Rascunho local');
    await p.click('#save-btn');
    await p.waitForFunction(() => !document.querySelector('#save-btn').disabled);
    assert.match(await p.innerText('#global-status'), /tente|conexão|falha/i);
    assert.equal(await p.innerText('#save-indicator'), 'Alterações não salvas');
  });
  await check('Edição permite apenas os campos aceitos pelo contrato', async (p) => {
    await p.goto(admin);
    await p.getByText('Editar dados').click();
    assert(await p.locator('#ev-client').evaluate((e) => e.readOnly));
    assert(await p.locator('#ev-email').evaluate((e) => e.readOnly));
    assert(await p.locator('#ev-title').isEditable());
  });
  await check('Fechar o diálogo limpa PIN e endereço de compartilhamento', async (p) => {
    await p.goto(admin);
    await p.getByRole('button', { name: 'Criar link', exact: true }).click();
    await p.fill('#ln-pin', '012345');
    await p.click('#link-submit');
    await visible(p, '#lr-url');
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('#lr-url').value);
    assert.equal(await p.inputValue('#ln-pin'), '');
    assert(!String(await p.getAttribute('#lr-whatsapp', 'href')).includes('local_test'));
  });
}
if (wanted('media')) {
  await check('PIN com zero inicial, play sob demanda, busca e download SHA-256', async (p, s) => {
    s.pin = true;
    await p.goto(room);
    await p.fill('#pin-input', '123456');
    await p.click('#pin-form button');
    await p.waitForFunction(() => document.querySelector('#pin-error').textContent.includes('incorreto'));
    await p.fill('#pin-input', '012345');
    await p.click('#pin-form button');
    await visible(p, '#player-start');
    assert.equal(s.pins, 2);
    assert.equal(s.plays, 0);
    await p.click('#player-start');
    await playing(p);
    await p.evaluate(() => (document.querySelector('#player').currentTime = 4));
    await p.waitForFunction(() => {
      const v = document.querySelector('#player');
      return !v.seeking && v.currentTime >= 4 && v.videoWidth === 640;
    });
    const [download] = await Promise.all([p.waitForEvent('download'), p.click('#now-actions a')]);
    const hash = sha(readFileSync(await download.path()));
    assert.equal(hash, sha(film));
    return hash;
  });
  await check('Revogação entre abertura e reprodução', async (p, s) => {
    await p.goto(room);
    await visible(p, '#player-start');
    s.revoked = true;
    await p.click('#player-start');
    await visible(p, 'body[data-state=revoked] #view-message');
    assert(await p.isHidden('#view-gallery'));
  });
  await check('Expiração com a sala em uso interrompe o player', async (p, s) => {
    s.expires = new Date(Date.now() + 2000).toISOString();
    await p.goto(room);
    await p.click('#player-start');
    await playing(p);
    await visible(p, 'body[data-state=expired] #view-message');
    assert.equal(await p.getAttribute('#player', 'src'), null);
  });
  await check('Portfólio abre MP4 fictício e libera o player ao fechar', async (p, s) => {
    await p.goto(base + '/portfolio.html');
    assert.equal(s.plays, 0);
    await p.locator('.work-play').first().click();
    await p.waitForFunction(() => document.querySelector('#video-modal video').currentTime > 0.1);
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('#video-modal video').getAttribute('src'));
  });
}
if (wanted('matrix')) {
  for (const [name, path, sel] of [
    ['inicio', '/index.html', 'main'],
    ['portfolio', '/portfolio.html', '.work-play'],
    ['servicos', '/servicos.html', 'main'],
    ['contato', '/contato.html', '#budget-form'],
    ['painel', '/admin.html', '#dashboard'],
    ['entregas', admin.slice(base.length), '.summary'],
    ['sala', room.slice(base.length), '#player-start'],
    ['404', '/404.html', 'body']
  ])
    for (const [w, h] of [
      [360, 800],
      [820, 1180],
      [1440, 900]
    ]) {
      if (process.env.AUDIT_PAGES && !process.env.AUDIT_PAGES.split(',').includes(name)) continue;
      await check(
        name + ' ' + w,
        async (p, s) => {
          await p.goto(base + path);
          await visible(p, sel);
          if (name === 'painel') await p.click('[data-open-panel="portfolio"]');
          await p.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => r()))));
          const metrics = await p.evaluate(() => ({
            overflow: document.documentElement.scrollWidth - innerWidth,
            images: document.images.length,
            lazy: [...document.images].filter((i) => i.loading === 'lazy').length,
            broken: [...document.images].filter((i) => i.currentSrc && i.complete && !i.naturalWidth).length,
            dclMs: Math.round(performance.getEntriesByType('navigation')[0].domContentLoadedEventEnd)
          }));
          const violations = axe
            ? await p.evaluate(
                readFileSync(axe, 'utf8') +
                  '\n; (async()=> (await axe.run(document,{runOnly:{type:"tag",values:["wcag2a","wcag2aa","wcag21a","wcag21aa","wcag22aa"]}})).violations.map(v=>({id:v.id,impact:v.impact,nodes:v.nodes.map(n=>n.target.join(" "))})))()'
              )
            : null;
          matrix.push({ name, w, h, ...metrics, plays: s.plays, violations });
          if (out) await p.screenshot({ path: join(out, name + '-' + w + '.png') });
          assert(metrics.overflow <= 1, 'overflow ' + metrics.overflow);
          assert.equal(metrics.broken, 0);
          assert.equal(s.plays, 0);
          if (violations) assert.deepEqual(violations, []);
          return violations?.map((v) => v.id);
        },
        w,
        h
      );
    }
}
if (!results.length) throw new Error('Nenhum caso selecionado');
await browser.close();
server.close();
if (out) writeFileSync(join(out, 'resultados.json'), JSON.stringify({ results, matrix }, null, 2));
console.log('Resumo', results.filter((r) => r.ok).length, '/', results.length);
