// Central privada de filmes — área do cliente.
// Sessão: cookie HttpOnly emitido por POST /access/exchange. Este script nunca lê nem guarda o token
// além da variável local usada na troca; a URL é limpa antes de qualquer requisição.

import { isZip64Eligible, writeZip64 } from './core/zip64.js?v=20261221-retomada';
import { createApi, fileUrl, ARCHIVE_URL } from './core/api.js?v=20261222-audit';
import { $, h, setChildren, clear, announce, focusHeading, icon, demoState } from './core/dom.js?v=20261217-homologado';
import { formatBytes, formatDate, formatDuration, formatTimecode, daysUntil, plural, parseDate } from './core/format.js?v=20261217-homologado';

const LARGE_ON_MOBILE = 2 * 1024 ** 3; // acima de 2 GB pedimos confirmação no celular
const views = ['loading', 'pin', 'message', 'gallery'];

let api;
let gallery = null;
let current = null;
let expiryTimer = null;
let isDemo = false;
let activeArchive = null;

/* ---------- Mensagens de estado ---------- */

const CONTACT = { label: 'Falar com a Stoski Films', href: 'https://www.instagram.com/stoski_films/' };
const STATES = {
  unauthorized: {
    kicker: 'Acesso privado', title: 'Esta sala é reservada',
    text: 'Para assistir, abra o link exclusivo enviado pela Stoski Films. Se você já abriu antes, o acesso pode ter sido encerrado neste navegador.',
    actions: [CONTACT]
  },
  invalid: {
    kicker: 'Link não reconhecido', title: 'Não encontramos esta entrega',
    text: 'Confira se o link foi copiado por completo. Se o problema continuar, solicite um novo link à Stoski Films.',
    actions: [CONTACT]
  },
  expired: {
    kicker: 'Acesso expirado', title: 'O prazo desta entrega terminou',
    text: 'Os filmes ficaram disponíveis pelo período combinado e o acesso foi encerrado. Se precisar de uma nova cópia, fale com o Henrique.',
    icon: 'clock', actions: [CONTACT]
  },
  revoked: {
    kicker: 'Acesso encerrado', title: 'Este link foi desativado',
    text: 'A Stoski Films desativou este acesso. Se você acredita que é um engano, entre em contato para receber um novo link.',
    icon: 'lock', actions: [CONTACT]
  },
  session_expired: {
    kicker: 'Sessão encerrada', title: 'Abra o link novamente',
    text: 'Por segurança, sua sessão terminou. Abra outra vez o link exclusivo que você recebeu para continuar assistindo.',
    icon: 'clock', actions: [CONTACT]
  },
  rate_limited: {
    kicker: 'Muitas tentativas', title: 'Aguarde alguns minutos',
    text: 'Detectamos muitas tentativas seguidas. Por segurança, o acesso foi pausado temporariamente. Tente de novo em alguns minutos.',
    icon: 'clock', retry: true, actions: [CONTACT]
  },
  pin_locked: {
    kicker: 'PIN bloqueado', title: 'Acesso pausado por segurança',
    text: 'O PIN foi digitado incorretamente várias vezes. Peça um novo link à Stoski Films.',
    icon: 'lock', actions: [CONTACT]
  },
  network: {
    kicker: 'Sem conexão', title: 'Não conseguimos falar com o servidor',
    text: 'Verifique sua internet e tente novamente. Seus filmes continuam guardados.',
    retry: true, actions: []
  },
  error: {
    kicker: 'Instabilidade', title: 'Algo não saiu como esperado',
    text: 'Tivemos um problema ao abrir sua sala. Tente novamente em instantes.',
    retry: true, actions: [CONTACT]
  }
};

function stateForError(error) {
  switch (error?.code) {
    case 'link_expired': case 'event_expired': case 'access_expired': case 'gone': return 'expired';
    case 'link_revoked': case 'access_revoked': return 'revoked';
    case 'session_expired': return 'session_expired';
    case 'invalid_token': case 'link_not_found': case 'not_found': return 'invalid';
    case 'rate_limited': return 'rate_limited';
    case 'pin_locked': return 'pin_locked';
    case 'unauthorized': case 'forbidden': case 'session_missing': case 'pin_required': return 'unauthorized';
    case 'network_error': case 'timeout': return 'network';
    default: return 'error';
  }
}

/* ---------- Navegação entre telas ---------- */

function show(view) {
  document.body.dataset.view = view;
  for (const name of views) $('#view-' + name).hidden = name !== view;
  $('#view-loading').setAttribute('aria-busy', String(view === 'loading'));
  if (view !== 'gallery') $('#expiry-chip').hidden = true;
  if (view !== 'loading') focusHeading($('#view-' + view));
}

function showMessage(key) {
  if (document.body.dataset.view === 'gallery') {
    clearTimeout(expiryTimer);
    stopPlayer();
    activeArchive?.abort(new DOMException('Sala encerrada', 'AbortError'));
    $('#confirm-dialog').close('cancel');
  }
  const state = STATES[key] || STATES.error;
  $('#message-kicker').textContent = state.kicker;
  $('#message-title').textContent = state.title;
  $('#message-text').textContent = state.text;
  $('#view-message .state-mark').dataset.icon = state.icon || 'alert';
  setChildren($('#view-message .state-mark'), icon(state.icon || 'alert', 'icon icon-lg'));
  const actions = $('#message-actions');
  clear(actions);
  if (state.retry) actions.append(h('button', { class: 'btn btn-primary', type: 'button', onclick: () => boot() }, icon('refresh'), 'Tentar novamente'));
  for (const action of state.actions) actions.append(h('a', { class: 'btn btn-ghost', href: action.href }, action.label));
  document.body.dataset.state = key;
  show('message');
}

/* ---------- Fluxo de acesso ---------- */

function takeTokenFromUrl() {
  const hash = new URLSearchParams(location.hash.replace(/^#/, ''));
  const query = new URLSearchParams(location.search);
  const token = hash.get('t') || query.get('t');
  if (token) {
    query.delete('t');
    const qs = query.toString();
    history.replaceState(null, '', location.pathname + (qs ? '?' + qs : ''));
  }
  return token && /^[A-Za-z0-9_-]{16,256}$/.test(token) ? token : (token ? '' : null);
}

let pendingToken = null;

async function boot() {
  show('loading');
  try {
    if (pendingToken === '') return showMessage('invalid');
    if (pendingToken) {
      const token = pendingToken;
      // Mantém o token apenas na memória desta aba enquanto a troca puder ser repetida.
      const result = await api.post('/access/exchange', { token });
      pendingToken = null;
      if (result?.status === 'pin_required') return showPin();
    }
    const session = await api.get('/session');
    if (session?.status === 'pin_required') return showPin();
    await loadGallery();
  } catch (error) {
    const state = stateForError(error);
    if (!STATES[state].retry) pendingToken = null;
    showMessage(state);
  }
}

function showPin() {
  const input = $('#pin-input');
  input.value = '';
  $('#pin-error').textContent = '';
  input.removeAttribute('aria-invalid');
  show('pin');
  input.focus();
}

async function submitPin(event) {
  event.preventDefault();
  const input = $('#pin-input');
  const errorEl = $('#pin-error');
  const button = event.submitter || $('#pin-form button[type="submit"]');
  if (button.disabled) return;
  const pin = input.value.replace(/\D/g, '');
  input.value = pin;
  if (!/^\d{6,12}$/.test(pin)) {
    errorEl.textContent = 'Digite de 6 a 12 números.';
    input.setAttribute('aria-invalid', 'true');
    input.focus();
    return;
  }
  button.disabled = true;
  button.dataset.loading = 'true';
  errorEl.textContent = '';
  try {
    await api.post('/access/verify-pin', { pin });
    input.value = '';
    show('loading');
    await loadGallery();
  } catch (error) {
    // Depois da validação, a tela de PIN já está oculta. Permita repetir só a abertura da sala.
    if (document.body.dataset.view !== 'pin') return showMessage(stateForError(error));
    if (error.code === 'pin_invalid') {
      const left = error.details?.attempts_remaining;
      errorEl.textContent = 'PIN incorreto.' + (Number.isFinite(left) ? ` ${plural(left, 'tentativa restante', 'tentativas restantes')}.` : ' Confira e tente novamente. Após 5 erros este link é bloqueado; nesse caso, peça um novo à Stoski Films.');
      input.setAttribute('aria-invalid', 'true');
      input.select();
    } else if (error.code === 'network_error' || error.code === 'timeout') {
      errorEl.textContent = 'Sem conexão. Verifique sua internet e tente de novo.';
    } else {
      showMessage(stateForError(error));
    }
  } finally {
    button.disabled = false;
    delete button.dataset.loading;
  }
}

/* ---------- Galeria ---------- */

function normalizeFile(file) {
  if (!file) return null;
  const id = file.file_id ?? file.id;
  if (id === undefined || id === null) return null;
  return {
    id: String(id),
    size: Number(file.size_bytes) || 0,
    filename: file.filename || '',
    mime: file.mime_type || '',
    available: file.available !== false && (file.status ? file.status === 'ready' : true)
  };
}

/** Aceita `films` (agrupado) ou `files` (lista plana com kind original/web). */
export function normalizeGallery(data = {}) {
  const event = data.event || {};
  let films = [];
  if (Array.isArray(data.films)) {
    films = data.films.map((film, index) => ({
      id: String(film.id ?? index),
      title: film.title || `Filme ${index + 1}`,
      subtitle: film.subtitle || film.description || '',
      duration: Number(film.duration_seconds) || 0,
      order: Number.isFinite(film.order) ? film.order : index,
      poster: film.poster_url || '',
      web: normalizeFile(film.web),
      originals: [normalizeFile(film.original)].filter(file => file?.available)
    }));
  } else if (Array.isArray(data.files)) {
    const groups = new Map();
    data.files.forEach((file, index) => {
      const key = String(file.film_id ?? file.title ?? file.id);
      if (!groups.has(key)) {
        groups.set(key, { id: key, title: file.title || `Filme ${groups.size + 1}`, subtitle: file.description || '', duration: 0, order: file.order ?? index, poster: '', web: null, originals: [] });
      }
      const film = groups.get(key);
      film.duration = film.duration || Number(file.duration_seconds) || 0;
      film.poster = film.poster || file.poster_url || '';
      const media = normalizeFile(file);
      if (file.kind === 'web') {
        if (media?.available || !film.web) film.web = media;
      } else if (media?.available) film.originals.push(media);
    });
    films = [...groups.values()];
  }
  films.sort((a, b) => a.order - b.order);
  const archive = data.archive || {};
  const originals = Array.isArray(data.files)
    ? data.files.filter(file => file.kind === 'original').map(normalizeFile).filter(file => file?.available)
    : films.flatMap(film => film.originals);
  const originalBytes = originals.reduce((sum, file) => sum + file.size, 0);
  const completeArchive = Number(archive.file_count) === originals.length &&
    Number(archive.size_bytes) === originalBytes && isZip64Eligible(originals);
  return {
    event: {
      title: event.title || '',
      client: event.client_name || event.title || 'Sua entrega',
      date: event.event_date || '',
      location: event.location || '',
      message: event.message || '',
      cover: event.cover?.url || event.cover_url || '',
      expiresAt: event.access?.expires_at || event.expires_at || ''
    },
    films,
    archive: {
      enabled: archive.enabled === true,
      size: Number(archive.size_bytes) || originalBytes,
      count: Number(archive.file_count) || originals.length,
      localFiles: completeArchive ? originals : []
    },
    contact: safeContact(data.contact?.whatsapp_url)
  };
}

function safeContact(url) {
  try {
    const u = new URL(url);
    return u.protocol === 'https:' && ['wa.me', 'api.whatsapp.com'].includes(u.hostname) ? u.href : '';
  } catch (_) { return ''; }
}

async function loadGallery() {
  const data = await api.get('/gallery');
  gallery = normalizeGallery(data);
  if (!renderExpiry()) return;
  renderGallery();
  show('gallery');
  announce('Sua sala está pronta. ' + plural(gallery.films.length, 'filme disponível', 'filmes disponíveis') + '.');
}

function titleWithAmpersand(text) {
  const parts = String(text).split(/\s+(&|e)\s+/);
  if (parts.length === 3) return [parts[0], ' ', h('em', {}, '&'), ' ', parts[2]];
  return [text];
}

function renderGallery() {
  const { event, films, archive } = gallery;
  document.title = event.client + ' · Sala privada · Stoski Films';

  $('#event-kicker').textContent = event.title && event.title !== event.client ? event.title : 'Sua entrega';
  setChildren($('#event-title'), titleWithAmpersand(event.client));
  const message = $('#event-message');
  message.textContent = event.message;
  message.hidden = !event.message;

  const cover = $('#event-cover');
  if (event.cover) {
    cover.hidden = false;
    cover.src = event.cover;
    cover.alt = 'Cena de ' + event.client;
    cover.addEventListener('error', () => { cover.hidden = true; }, { once: true });
  } else {
    cover.hidden = true;
  }

  const totalSeconds = films.reduce((s, f) => s + f.duration, 0);
  const slate = [
    ['Data', event.date ? formatDate(event.date) : '—'],
    ['Local', event.location || '—'],
    ['Filmes', films.length + (totalSeconds ? ' · ' + formatDuration(totalSeconds) : '')],
    ['Disponível até', event.expiresAt ? formatDate(event.expiresAt) : '—']
  ];
  setChildren($('#event-slate'), slate.map(([dt, dd]) => h('div', {}, h('dt', {}, dt), h('dd', {}, dd))));

  renderReels();
  renderArchive(archive);
  setContact(gallery.contact);

  const first = films.find(f => f.web?.available) || films[0];
  if (first) selectFilm(first, { autoplay: false });
  else renderEmptyTheater();
}

function renderExpiry() {
  const chip = $('#expiry-chip');
  const days = daysUntil(gallery.event.expiresAt);
  clearTimeout(expiryTimer);
  if (days === null) { chip.hidden = true; return true; }
  chip.hidden = false;
  chip.dataset.level = days <= 3 ? 'critical' : days <= 7 ? 'warn' : 'ok';
  const label = days <= 1 ? 'Último dia de acesso' : days <= 7 ? `Expira em ${days} dias` : 'Disponível até ' + formatDate(gallery.event.expiresAt, { day: 'numeric', month: 'short', year: 'numeric' });
  setChildren(chip, icon('clock'), h('span', {}, label));
  $('#care-expiry').textContent = 'O acesso termina em ' + formatDate(gallery.event.expiresAt) + '.';

  // Encerra a sala quando o prazo passar com a página aberta.
  const ms = parseDate(gallery.event.expiresAt).getTime() - Date.now();
  if (ms <= 0) {
    showMessage('expired');
    return false;
  }
  // Prazos de 90 dias excedem o limite de um único setTimeout.
  expiryTimer = setTimeout(renderExpiry, Math.min(ms, 86400000));
  return true;
}

function renderReels() {
  const list = $('#reel-list');
  clear(list);
  if (!gallery.films.length) {
    list.append(h('li', { class: 'reel-empty' }, 'Os filmes ainda estão sendo preparados. Volte em breve — você não precisa de um novo link.'));
    return;
  }
  gallery.films.forEach((film, index) => {
    const number = String(index + 1).padStart(2, '0');
    const canPlay = film.web?.available;
    const poster = h('button', {
      class: 'reel-poster', type: 'button', disabled: !canPlay,
      'aria-label': canPlay ? `Assistir ${film.title}` : `${film.title}: versão para assistir em preparação`,
      onclick: () => selectFilm(film, { autoplay: true, scroll: true })
    },
    film.poster ? h('img', { src: film.poster, alt: '', loading: 'lazy', decoding: 'async' }) : h('span', { class: 'reel-poster-blank', 'aria-hidden': 'true' }, 'RL ' + number),
    canPlay ? h('span', { class: 'reel-play', 'aria-hidden': 'true' }, icon('play')) : null,
    film.duration ? h('span', { class: 'reel-tc', 'aria-hidden': 'true' }, formatTimecode(film.duration)) : null);

    const meta = [];
    if (film.duration) meta.push(formatDuration(film.duration));
    if (film.originals.length > 1) meta.push(film.originals.length + ' originais');
    else if (film.originals[0]?.size) meta.push('Original ' + formatBytes(film.originals[0].size));
    if (!canPlay) meta.push('Versão para tela em preparação');

    const actions = h('div', { class: 'reel-actions' },
      canPlay ? h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: () => selectFilm(film, { autoplay: true, scroll: true }) }, icon('play'), 'Assistir') : null,
      downloadButtons(film, 'btn-small'));

    list.append(h('li', { class: 'reel', dataset: { film: film.id } },
      poster,
      h('div', { class: 'reel-info' },
        h('p', { class: 'reel-num' }, 'Rolo ' + number),
        h('h3', { class: 'reel-title' }, film.title),
        film.subtitle ? h('p', { class: 'reel-sub' }, film.subtitle) : null,
        h('p', { class: 'reel-meta' }, meta.join(' · '))),
      actions));
  });
}

function downloadButtons(film, extra = '') {
  if (!film.originals.length) {
    return h('span', { class: 'btn btn-quiet ' + extra, 'aria-disabled': 'true' }, 'Original em preparação');
  }
  return film.originals.map((original, index) => {
    const label = film.originals.length > 1 ? 'Baixar original ' + (index + 1) : 'Baixar original';
    const link = h('a', {
      class: 'btn btn-primary ' + extra,
      href: fileUrl(original.id, 'download'),
      download: original.filename || '',
      title: original.filename || undefined,
      rel: 'noopener',
      'aria-label': `${label} ${formatBytes(original.size)} · ${film.title}`
    }, icon('download'), label, h('span', { class: 'btn-size' }, formatBytes(original.size)));
    link.addEventListener('click', event => guardLargeDownload(event, link, original.size, film.title));
    return link;
  });
}

/* ---------- Player ---------- */

function selectFilm(film, { autoplay = false, scroll = false } = {}) {
  current = film;
  const video = $('#player');
  const start = $('#player-start');
  hidePlayerError();
  document.querySelectorAll('.reel').forEach(el => el.toggleAttribute('data-active', el.dataset.film === film.id));

  $('#now-title').textContent = film.title;
  const meta = [film.subtitle, film.duration ? formatDuration(film.duration) : '', film.web?.available ? 'Versão otimizada para tela' : ''].filter(Boolean);
  $('#now-meta').textContent = meta.join(' · ');
  setChildren($('#now-actions'), downloadButtons(film));

  stopPlayer();
  video.poster = film.poster || gallery.event.cover || '';
  if (!film.web?.available) {
    start.hidden = false;
    start.disabled = true;
    setChildren(start, h('span', { class: 'player-start-label' }, 'Versão para assistir em preparação'));
    return;
  }
  start.disabled = false;
  start.hidden = false;
  start.setAttribute('aria-label', 'Reproduzir ' + film.title);
  setChildren(start, h('span', { class: 'player-start-icon', 'aria-hidden': 'true' }, icon('play')), h('span', { class: 'player-start-label' }, film.title));
  start.onclick = () => play(film);
  if (scroll) $('#sessao').scrollIntoView({ behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth', block: 'start' });
  if (autoplay) play(film);
}

function play(film) {
  const video = $('#player');
  if (isDemo) {
    const box = $('#player-error');
    box.querySelector('p').textContent = 'Demonstração: nenhum vídeo real é carregado. Com o backend ativo, o filme toca aqui com suporte a avanço e retomada.';
    box.hidden = false;
    return;
  }
  const src = fileUrl(film.web.id, 'play');
  hidePlayerError();
  if (video.getAttribute('src') !== src || video.error) video.src = src;
  $('#player-start').hidden = true;
  video.focus({ preventScroll: true });
  const attempt = video.play();
  if (attempt?.catch) attempt.catch(() => { /* autoplay bloqueado: os controles nativos continuam disponíveis */ });
  announce('Reproduzindo ' + film.title);
}

function stopPlayer() {
  const video = $('#player');
  video.pause();
  video.removeAttribute('src');
  video.load();
}

function renderEmptyTheater() {
  $('#now-title').textContent = 'Seus filmes estão a caminho';
  $('#now-meta').textContent = 'Assim que a edição for publicada, ela aparece aqui.';
  clear($('#now-actions'));
  const start = $('#player-start');
  start.hidden = false;
  start.disabled = true;
  setChildren(start, h('span', { class: 'player-start-label' }, 'Em breve'));
}

function hidePlayerError() { $('#player-error').hidden = true; }

async function onVideoError() {
  const video = $('#player');
  if (!video.getAttribute('src') || !current) return;
  const failedFilm = current;
  // A falha pode ser sessão expirada/revogada: confirmamos antes de culpar a conexão.
  try {
    await api.get('/session');
  } catch (error) {
    if (current !== failedFilm || !video.error || document.body.dataset.view !== 'gallery') return;
    if (error.code !== 'network_error' && error.code !== 'timeout') {
      return showMessage(stateForError(error));
    }
  }
  if (current !== failedFilm || !video.error || document.body.dataset.view !== 'gallery') return;
  const box = $('#player-error');
  box.querySelector('p').textContent = 'Não foi possível reproduzir este filme agora. Verifique sua conexão — ou baixe o original para assistir sem internet.';
  box.hidden = false;
}

/* ---------- Download coletivo ---------- */

function isSmallTouchDevice() {
  return matchMedia('(pointer: coarse)').matches && matchMedia('(max-width: 900px)').matches;
}

// Contato da sala: só aceita endereço https (evita javascript: vindo do servidor)
// e abre em nova aba, sem levar a URL privada como referência.
function setContact(href) {
  const link = $('#care-contact');
  let url = CONTACT.href;
  try {
    const parsed = new URL(String(href || ''), location.href);
    if (href && parsed.protocol === 'https:') url = parsed.href;
  } catch { /* mantém o Instagram oficial */ }
  link.href = url;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
}

function renderArchive(archive) {
  const section = $('#archive');
  const text = $('#archive-text');
  const tips = $('#archive-tips');
  const action = $('#archive-action');
  clear(tips); clear(action);
  // O servidor entrega os ZIPs pequenos; para coleções grandes, o computador
  // pode gravar ZIP64 diretamente no disco, sem ocupar a memória com os vídeos.
  const local = !isDemo && !archive.enabled && window.isSecureContext &&
    typeof window.showSaveFilePicker === 'function' && isZip64Eligible(archive.localFiles);
  section.hidden = !archive.enabled && !local;
  section.dataset.enabled = section.hidden ? 'false' : 'true';
  if (section.hidden) { text.textContent = ''; return; }
  text.textContent = `${plural(archive.count, 'arquivo original', 'arquivos originais')} em um único pacote ZIP de ${formatBytes(archive.size)}, sem recompressão.`;
  [
    'Recomendado em computador, com internet estável.',
    `Garanta pelo menos ${formatBytes(archive.size * 1.05, 0)} livres no disco de destino.`,
    local ? 'Mantenha esta página aberta até concluir. Se a internet cair, o download continua de onde parou.' :
      'Se o ZIP for interrompido, inicie o download novamente.'
  ].forEach(tip => tips.append(h('li', {}, tip)));
  if (!local) {
    const link = h('a', { class: 'btn btn-primary btn-large', href: ARCHIVE_URL, rel: 'noopener', download: '' },
      icon('archive'), 'Baixar coleção (ZIP)', h('span', { class: 'btn-size' }, formatBytes(archive.size)));
    link.addEventListener('click', event => guardLargeDownload(event, link, archive.size, 'a coleção completa', true));
    action.append(link);
    return;
  }
  const button = h('button', { class: 'btn btn-primary btn-large', type: 'button', id: 'local-zip-download' },
    icon('archive'), 'Baixar coleção (ZIP)', h('span', { class: 'btn-size' }, formatBytes(archive.size)));
  const cancel = h('button', { class: 'btn btn-ghost btn-small', type: 'button', hidden: true }, 'Cancelar download');
  const proceed = h('button', { class: 'btn btn-primary btn-small', type: 'button', hidden: true }, 'Continuar download');
  const status = h('p', { class: 'section-note', role: 'status', 'aria-live': 'polite' });
  cancel.addEventListener('click', () => activeArchive?.abort(new DOMException('Cancelado', 'AbortError')));
  button.addEventListener('click', () => downloadLocalArchive(archive.localFiles, { button, cancel, proceed, status }));
  action.append(button, proceed, cancel, status);
}

/** Espera que termina antes se o download for cancelado. */
function pauseFor(ms, signal) {
  return new Promise((resolve, reject) => {
    const stop = () => { clearTimeout(timer); reject(signal.reason); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', stop); resolve(); }, ms);
    if (signal.aborted) return stop();
    signal.addEventListener('abort', stop, { once: true });
  });
}

/** Abre um original a partir de um byte; só aceita resposta que continue exatamente dali. */
async function openOriginal(file, signal, offset) {
  const response = await fetch(fileUrl(file.id, 'download'), {
    credentials: 'same-origin', cache: 'no-store', redirect: 'error', signal,
    headers: offset ? { Range: `bytes=${offset}-` } : {}
  });
  const valid = offset
    ? response.status === 206 && response.headers.get('Content-Range') === `bytes ${offset}-${file.size - 1}/${file.size}`
    : response.status === 200;
  if (!valid || !response.body) {
    await response.body?.cancel().catch(() => {});
    throw Object.assign(new Error('Original indisponível.'), { status: response.status });
  }
  return response.body;
}

const ZIP_RETRY_DELAYS = [1000, 2000, 4000, 8000, 15000, 30000];

async function downloadLocalArchive(files, { button, cancel, proceed, status }) {
  if (activeArchive || !isZip64Eligible(files)) return;
  const controller = new AbortController();
  activeArchive = controller;
  let writable = null, lastUpdate = 0;
  button.disabled = true;
  status.textContent = '';
  try {
    // O seletor precisa ocorrer no gesto do usuário. Não use await antes desta chamada.
    const handle = await window.showSaveFilePicker({
      suggestedName: 'stoski-filmes.zip',
      types: [{ description: 'Arquivo ZIP', accept: { 'application/zip': ['.zip'] } }]
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    writable = await handle.createWritable();
    cancel.hidden = false;
    status.textContent = 'Preparando a coleção…';
    await writeZip64(files, {
      signal: controller.signal,
      open: openOriginal,
      recover: async (error, { attempt, signal }) => {
        const expired = error?.status === 401 || error?.status === 403;
        // Arquivo removido ou resposta incoerente: insistir não resolve.
        if (error?.status && !expired && error.status !== 429 && error.status < 500) throw error;
        if (!expired && attempt <= ZIP_RETRY_DELAYS.length) {
          status.textContent = 'Conexão interrompida. Retomando de onde parou…';
          return pauseFor(ZIP_RETRY_DELAYS[attempt - 1], signal);
        }
        status.textContent = expired
          ? 'Download pausado: sua sessão terminou. Abra de novo o link da entrega em outra aba e, depois, clique em Continuar download aqui.'
          : 'Download pausado por falta de conexão. Quando a internet voltar, clique em Continuar download.';
        proceed.hidden = false;
        await new Promise((resolve, reject) => {
          const stop = () => { proceed.onclick = null; reject(signal.reason); };
          if (signal.aborted) return stop();
          signal.addEventListener('abort', stop, { once: true });
          proceed.onclick = () => { signal.removeEventListener('abort', stop); proceed.onclick = null; resolve(); };
        });
        proceed.hidden = true;
        status.textContent = 'Retomando…';
      },
      write: chunk => writable.write(chunk),
      onProgress: ({ downloaded, total, index, count }) => {
        const now = performance.now();
        if (now - lastUpdate < 500 && downloaded !== total) return;
        lastUpdate = now;
        status.textContent = `Filme ${index} de ${count} · ${Math.floor(downloaded / total * 100)}% · ${formatBytes(downloaded)} de ${formatBytes(total)}`;
      }
    });
    if (controller.signal.aborted) throw controller.signal.reason;
    cancel.disabled = true;
    status.textContent = 'Finalizando arquivo ZIP…';
    await writable.close();
    writable = null;
    status.textContent = 'Coleção ZIP salva com sucesso.';
  } catch (error) {
    if (writable) await writable.abort().catch(() => {});
    status.textContent = controller.signal.aborted || error?.name === 'AbortError'
      ? 'Download cancelado. Você pode começar novamente.'
      : !writable && ['SecurityError', 'NotAllowedError', 'NotSupportedError'].includes(error?.name)
        ? 'O navegador não permitiu salvar o ZIP. Abra a sala no Chrome ou Edge do computador, ou baixe os filmes individualmente.'
        : error?.name === 'QuotaExceededError'
          ? 'Não há espaço suficiente no disco escolhido. Libere espaço ou escolha outro disco e comece novamente.'
        : 'Não foi possível salvar o ZIP completo. Tente novamente ou baixe os filmes individualmente.';
  } finally {
    activeArchive = null;
    button.disabled = false;
    cancel.hidden = true;
    cancel.disabled = false;
    proceed.hidden = true;
  }
}

/* ---------- Confirmação para arquivos grandes em celulares ---------- */

async function guardLargeDownload(event, link, size, what, always = false) {
  if (isDemo) {
    event.preventDefault();
    await confirmDialog('Demonstração', `Nenhum arquivo real é baixado na demonstração. Com o backend ativo, ${what} (${formatBytes(size)}) é disponibilizado para download.`, 'Entendi');
    return;
  }
  if (link.dataset.confirmed === 'true') { delete link.dataset.confirmed; return; }
  if (!isSmallTouchDevice() || (!always && size < LARGE_ON_MOBILE)) return;
  event.preventDefault();
  const ok = await confirmDialog(
    'Arquivo grande para celular',
    `Você está baixando ${what} (${formatBytes(size)}). Em celulares, o espaço livre e a conexão podem não ser suficientes. Recomendamos baixar em um computador.`,
    'Baixar mesmo assim'
  );
  if (ok && document.body.dataset.view === 'gallery') { link.dataset.confirmed = 'true'; link.click(); }
}

function confirmDialog(title, text, okLabel) {
  const dialog = $('#confirm-dialog');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = okLabel;
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}

/* ---------- Inicialização ---------- */

async function init() {
  pendingToken = takeTokenFromUrl();
  const demo = demoState();
  if (demo) {
    const { createDemoClientTransport } = await import('./demo/mock-api.js?v=20261217-homologado');
    $('#demo-banner').hidden = false;
    isDemo = true;
    api = createApi({ transport: createDemoClientTransport(demo) });
    if (demo === 'pin' && !pendingToken) pendingToken = 'demo-token-0000000000';
  } else {
    api = createApi();
  }
  setChildren($('#view-pin .state-mark'), icon('lock', 'icon icon-lg'));
  $('#pin-form').addEventListener('submit', submitPin);
  $('#pin-input').addEventListener('input', e => { e.target.value = e.target.value.replace(/\D/g, '').slice(0, 12); });
  $('#player').addEventListener('error', onVideoError);
  $('#player-error button').addEventListener('click', () => current && play(current));
  window.addEventListener('beforeunload', event => {
    if (activeArchive) { event.preventDefault(); event.returnValue = ''; }
  });
  boot();
}

init();
