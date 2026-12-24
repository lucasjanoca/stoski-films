// Regressão do HSTS da Stoski Films. Sem argumentos, só testa as regras (offline).
// Com --producao, faz GETs públicos, sem login e sem alterar nada.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import http from 'node:http';
import https from 'node:https';

const HOST = 'stoski-films.infotech-io.com.br';
const ESPERADO = 'max-age=31536000'; // 1 ano, sem includeSubDomains nem preload (SECURITY.md)

// rawHeaders preserva repetições, que `headers` esconderia.
const valores = (raw, nome) => raw.filter((_, i) => i % 2 && raw[i - 1].toLowerCase() === nome);

function conferirHsts(raw) {
  const v = valores(raw, 'strict-transport-security');
  assert.equal(v.length, 1, `esperado um cabeçalho HSTS, recebidos ${v.length}`);
  assert.equal(v[0].trim().toLowerCase(), ESPERADO);
}

const S = 'Strict-Transport-Security';
conferirHsts([S, ESPERADO]);
for (const ruim of [
  [],
  [S, ESPERADO, S.toLowerCase(), 'max-age=2592000'],
  [S, ESPERADO, S, ESPERADO],
  [S, 'max-age=2592000'],
  [S, 'max-age=0'],
  [S, `${ESPERADO}; includeSubDomains`],
  [S, `${ESPERADO}; preload`],
]) assert.throws(() => conferirHsts(ruim), `deveria recusar: ${ruim}`);

// O arquivo é inerte no GitHub Pages, mas não pode divergir da política se a hospedagem mudar.
const noArquivo = readFileSync(new URL('../../_headers', import.meta.url), 'utf8')
  .split('\n').filter((l) => /^\s*strict-transport-security:/i.test(l));
conferirHsts(noArquivo.flatMap((l) => [S, l.slice(l.indexOf(':') + 1)]));
console.log('ok  regras e _headers');

const get = (url) => new Promise((ok, erro) => {
  const req = (url.startsWith('https:') ? https : http).get(url, { timeout: 20000 }, (r) => {
    r.resume();
    r.on('end', () => ok(r));
    r.on('error', erro);
  });
  req.on('timeout', () => req.destroy(new Error('tempo esgotado')));
  req.on('error', erro);
});

if (process.argv.includes('--producao')) {
  let falhas = 0;
  const caso = async (nome, url, status, conferir) => {
    try {
      const r = await get(url);
      assert.equal(r.statusCode, status, `status ${r.statusCode}, esperado ${status}`);
      conferir(r);
      console.log(`ok  ${nome}`);
    } catch (e) {
      falhas++;
      console.error(`ERRO  ${nome}: ${e.message}`);
    }
  };
  const seguro = (r) => {
    conferirHsts(r.rawHeaders);
    assert.deepEqual(valores(r.rawHeaders, 'x-content-type-options'), ['nosniff']);
    assert.deepEqual(valores(r.rawHeaders, 'x-frame-options'), ['SAMEORIGIN']);
  };
  for (const p of ['/', '/admin.html'])
    await caso(`http ${p} redireciona`, `http://${HOST}${p}`, 301, (r) => assert.equal(r.headers.location, `https://${HOST}${p}`));
  for (const [p, status] of [
    ['/', 200], ['/admin.html', 200], ['/portfolio.html', 200],
    ['/delivery/index.html', 200], ['/delivery/admin.html', 200], ['/js/admin.js', 200],
    ['/pagina-inexistente', 404],
    ['/api/delivery/v1/session', 401], ['/api/delivery/v1/admin/events', 401],
  ]) await caso(`https ${p} (${status})`, `https://${HOST}${p}`, status, seguro);
  if (falhas) process.exit(1);
}
