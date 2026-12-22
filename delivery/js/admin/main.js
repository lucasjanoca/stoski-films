// Painel de entregas privadas — módulo visual separado do painel atual (/admin.html).
// Toda a autorização real acontece no Worker; esta interface só reflete o que a API permite.

import { createApi } from '../core/api.js?v=20261222-sessao';
import { $, $$, h, clear, setChildren, announce, icon, demoState } from '../core/dom.js?v=20261217-homologado';
import { formatBytes, formatDate, formatDateTime, formatDuration, daysUntil, toDateInput, endOfDayIso, formatSpeed, formatEta, plural, parseDate } from '../core/format.js?v=20261217-homologado';
import { createAdminAuth, createDemoAuth } from './auth.js?v=20261221-retomada';
import { FEATURES, STORAGE_ALERTS } from './config.js?v=20261221-retomada';
import { MultipartUpload, pendingStore, discardUpload, UPLOAD_ERRORS, xhrPut } from './uploader.js?v=20261222-tipo';
import { validateUpload, suggestKind, suggestTitle, fingerprint, ALLOWED } from './upload-rules.js?v=20261221-retomada';

let api;
let auth;
let demo = null;
let putPart = xhrPut;

const state = {
  events: [],
  eventsLoaded: false,
  storage: null,
  files: new Map(),        // eventId → files[]
  links: new Map(),        // eventId → links[] (sessão atual ou rota proposta)
  filter: 'all',
  query: '',
  editing: null
};
const uploads = new Map();  // eventId → [{ id, file, upload, kind, title, filmId, status }]
let uploadSeq = 0;
let wakeLock = null;
let signedOut = false;
let navigation = 0;
let storageRequest = 0;
let reflectedUploads = new Set();

/* ======================= Utilidades ======================= */

const ERROR_TEXT = {
  network_error: 'Sem conexão com o servidor. Verifique a internet e tente novamente.',
  timeout: 'O servidor demorou para responder. Tente novamente.',
  unauthorized: 'Sua sessão expirou. Entre novamente pelo painel.',
  forbidden: 'Sua conta não tem permissão para gerenciar entregas.',
  not_found: 'Registro não encontrado. Ele pode ter sido excluído.',
  conflict: 'Outra pessoa alterou este registro. Recarregue e tente novamente.',
  event_changed: 'Esta entrega acabou de ser alterada ou entrou em exclusão. Recarregue e confira a situação.',
  rate_limited: 'Muitas ações seguidas. Aguarde alguns segundos.',
  storage_quota_exceeded: 'Cota de armazenamento atingida. Exclua arquivos antigos ou amplie a cota.',
  server_error: 'O servidor encontrou um problema. Tente novamente em instantes.'
};
function errorText(error) {
  return ERROR_TEXT[error?.code] || UPLOAD_ERRORS[error?.code] || 'Não foi possível concluir a operação. Confira os dados e tente novamente.';
}

function toast(message, tone = 'info') {
  const el = h('div', { class: 'toast', dataset: { tone }, role: tone === 'error' ? 'alert' : 'status' },
    icon(tone === 'error' ? 'alert' : 'check'), h('span', {}, message));
  $('#toasts').append(el);
  setTimeout(() => { el.dataset.leaving = 'true'; setTimeout(() => el.remove(), 400); }, tone === 'error' ? 7000 : 4200);
}

/** Situação da entrega. `server` é o estado do banco; o vencimento é reavaliado aqui porque a tela pode ficar aberta. */
const RETENTION_DAYS = 30;
const purgeAt = ev => ev.purge_at || new Date(parseDate(ev.expires_at).getTime() + RETENTION_DAYS * 86400000).toISOString();
const IRREVERSIBLE = `Depois do vencimento, os arquivos ficam guardados por mais ${RETENTION_DAYS} dias, sem acesso do cliente. Terminado esse prazo, são excluídos permanentemente e não podem ser recuperados.`;

function eventStatus(ev) {
  if (ev.status === 'purged') return { key: 'purged', label: 'Exclusão definitiva' };
  if (ev.status === 'purge_failed') return { key: 'failed', label: 'Falha na exclusão' };
  if (ev.status === 'purging' || ev.deleting) return { key: 'purging', label: 'Exclusão em processamento' };
  if (ev.status === 'draft') return { key: 'draft', label: 'Rascunho' };
  const days = daysUntil(ev.expires_at);
  if (days !== null && days <= 0) return parseDate(purgeAt(ev)) > Date.now()
    ? { key: 'expired', label: 'Acesso expirado — em retenção' }
    : { key: 'purging', label: 'Exclusão em processamento' };
  if (days !== null && days <= 7) return { key: 'expiring', label: days === 1 ? 'Disponível · expira em até 24 h' : `Disponível · expira em ${days} dias` };
  return { key: 'active', label: 'Disponível' };
}
const isClosed = ev => ['purging', 'failed', 'purged'].includes(eventStatus(ev).key);

function statusPill(ev) {
  const s = eventStatus(ev);
  return h('span', { class: 'pill', dataset: { tone: s.key } }, s.label);
}

function storageLevel(ratio) {
  return ratio >= STORAGE_ALERTS.critical ? 'critical' : ratio >= STORAGE_ALERTS.warn ? 'warn' : 'ok';
}

function localReservedBytes() {
  let total = 0;
  for (const list of uploads.values()) {
    for (const { upload, resume, file } of list) {
      // A reserva é do arquivo inteiro, até mesmo quando algumas partes já chegaram.
      if (!upload || resume || reflectedUploads.has(upload.uploadId)) continue;
      if (upload.state === 'checking' || (upload.uploadId && !['completed', 'canceled'].includes(upload.state))) total += file.size;
    }
  }
  return total;
}

function addDaysIso(baseIso, days) {
  const base = Math.max(Date.now(), parseDate(baseIso)?.getTime() || 0);
  return endOfDayIso(toDateInput(new Date(base + days * 86400000).toISOString()));
}

function phoneToWhatsApp(phone) {
  let digits = String(phone || '').replace(/\D/g, '');
  if (!digits) return '';
  if (digits.length <= 11) digits = '55' + digits;
  return digits;
}

/* ======================= Confirmação ======================= */

function confirmAction({ title, text, ok = 'Confirmar', typed = '' }) {
  const dialog = $('#confirm-dialog');
  const input = $('#confirm-input');
  const okBtn = $('#confirm-ok');
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  okBtn.textContent = ok;
  $('#confirm-type-field').hidden = !typed;
  input.value = '';
  okBtn.disabled = !!typed;
  if (typed) {
    $('#confirm-type-label').textContent = `Digite ${typed} para confirmar`;
    input.oninput = () => { okBtn.disabled = input.value.trim().toUpperCase() !== typed; };
  }
  dialog.returnValue = '';
  dialog.showModal();
  if (typed) input.focus();
  return new Promise(resolve => dialog.addEventListener('close', () => resolve(dialog.returnValue === 'confirm'), { once: true }));
}

/* ======================= Portão de acesso ======================= */

function gate(title, text = '', actions = [], spinning = false) {
  document.body.dataset.gate = spinning ? 'checking' : 'blocked';
  $('#gate').hidden = false;
  $('#app').hidden = true;
  $('#gate-title').textContent = title;
  $('#gate-text').textContent = text;
  $('#gate-spinner').hidden = !spinning;
  setChildren($('#gate-actions'), actions);
}

function endSession() {
  signedOut = true;
  for (const dialog of $$('dialog[open]')) dialog.close('cancel');
  $('#ln-pin').value = '';
  clearLinkResult();
  for (const list of uploads.values()) for (const item of list) item.upload?.pause();
  gate('Sessão encerrada', 'Você saiu do painel. Entre novamente para continuar.', [h('a', { class: 'btn btn-gold', href: '../admin.html', target: '_top' }, 'Ir para o painel')]);
}

async function checkAccess() {
  gate('Verificando acesso…', '', [], true);
  const session = await auth.session().catch(() => null);
  if (signedOut) return;
  if (!session) {
    return gate('Entre pelo painel administrativo', 'As entregas usam a mesma conta do painel do site. Faça login e volte para esta página.',
      [h('a', { class: 'btn btn-gold', href: '../admin.html', target: '_top' }, 'Ir para o painel')]);
  }
  try {
    const storage = await api.get('/admin/storage');
    if (signedOut) return;
    state.storage = storage;
  } catch (error) {
    if (signedOut) return;
    if (error.code === 'unauthorized') return gate('Sessão expirada', 'Entre novamente pelo painel administrativo.', [h('a', { class: 'btn btn-gold', href: '../admin.html', target: '_top' }, 'Ir para o painel')]);
    if (error.code === 'forbidden') return gate('Acesso não autorizado', 'Sua conta não tem permissão para gerenciar entregas. Peça ao proprietário para liberar o acesso.', [h('a', { class: 'btn btn-ghost', href: '../admin.html', target: '_top' }, 'Voltar ao painel')]);
    const notReady = error.code === 'not_found' || error.status === 404 || error.code === 'invalid_response';
    return gate(notReady ? 'Módulo de entregas ainda não conectado' : 'Não foi possível conectar',
      notReady ? 'A API de entregas ainda não está disponível neste ambiente. Nenhum dado foi alterado.' : errorText(error),
      [h('button', { class: 'btn btn-ghost', type: 'button', onclick: checkAccess }, icon('refresh'), 'Tentar novamente')]);
  }
  $('#rail-user').textContent = session.user?.email || '';
  document.body.dataset.gate = 'open';
  $('#gate').hidden = true;
  $('#app').hidden = false;
  renderStorageWidgets();
  route();
}

/* ======================= Dados ======================= */

async function loadEvents(force = false) {
  if (state.eventsLoaded && !force) return state.events;
  const page = navigation;
  const data = await api.get('/admin/events');
  if (signedOut || page !== navigation) return state.events;
  state.events = Array.isArray(data) ? data : (data?.events || []);
  state.eventsLoaded = true;
  return state.events;
}

async function refreshStorage() {
  const request = ++storageRequest;
  // Só descontar localmente reservas confirmadas antes da consulta, já incluídas pelo banco.
  const known = new Set([...uploads.values()].flat().map(item => item.upload?.uploadId).filter(Boolean));
  try {
    const storage = await api.get('/admin/storage');
    if (request !== storageRequest || signedOut) return;
    state.storage = storage;
    reflectedUploads = known;
    renderStorageWidgets();
  } catch (_) { /* mantém último valor */ }
}

function findEvent(id) { return state.events.find(ev => String(ev.id) === String(id)); }

function upsertEvent(ev) {
  const index = state.events.findIndex(item => String(item.id) === String(ev.id));
  if (index >= 0) state.events[index] = { ...state.events[index], ...ev };
  else state.events.unshift(ev);
}

/* ======================= Armazenamento ======================= */

function storageNumbers() {
  const s = state.storage || {};
  const quota = Number(s.quota_bytes) || 0;
  const used = Number(s.used_bytes) || 0;
  const reserved = (Number(s.reserved_bytes) || 0);
  const ratio = quota ? (used + reserved) / quota : 0;
  return { quota, used, reserved, ratio, level: storageLevel(ratio) };
}

function meter(ratio, level) {
  const bar = h('span');
  bar.style.width = Math.min(100, Math.max(0, ratio * 100)).toFixed(2) + '%';
  return h('div', { class: 'meter', dataset: { level }, role: 'img', 'aria-label': `${Math.round(ratio * 100)}% da cota utilizada` }, bar);
}

function renderStorageWidgets() {
  const { quota, used, reserved, ratio, level } = storageNumbers();
  setChildren($('#rail-storage'),
    h('p', { class: 'rail-storage-label' }, 'Armazenamento'),
    meter(ratio, level),
    h('p', { class: 'rail-storage-value' }, quota ? `${formatBytes(used + reserved)} de ${formatBytes(quota, 0)}` : formatBytes(used)));

  const alerts = $('#alerts');
  clear(alerts);
  if (quota && level !== 'ok') {
    alerts.append(h('div', { class: 'notice', dataset: { tone: level }, role: 'status' }, icon('alert'),
      h('p', {}, level === 'critical'
        ? `Armazenamento em ${Math.round(ratio * 100)}%: novos envios podem ser bloqueados. Exclua entregas expiradas ou arquivos antigos.`
        : `Armazenamento em ${Math.round(ratio * 100)}% da cota (${formatBytes(quota - used - reserved)} livres).`)));
  }
  const activeUploads = [...uploads.values()].flat().filter(i => i.upload && ['uploading', 'checking', 'completing', 'offline'].includes(i.upload.state));
  if (activeUploads.length) {
    const total = activeUploads.reduce((s, i) => s + i.file.size, 0);
    const done = activeUploads.reduce((s, i) => s + i.upload.uploadedBytes, 0);
    $('#rail-storage').append(h('p', { class: 'rail-uploads' }, h('span', { class: 'spinner spinner-sm', 'aria-hidden': 'true' }),
      `${plural(activeUploads.length, 'envio', 'envios')} · ${Math.floor((done / total) * 100)}%`));
  }
}

/* ======================= Roteamento ======================= */

const ROUTES = [
  [/^#?\/?(visao-geral)?$/, () => showOverview()],
  [/^#\/entregas$/, () => showEvents()],
  [/^#\/entregas\/([^/]+)$/, m => {
    let id;
    try { id = decodeURIComponent(m[1]); }
    catch { return showEvents(); }
    return showEvent(id);
  }],
  [/^#\/atividade$/, () => showActivity()]
];

function route() {
  if (document.body.dataset.gate !== 'open') return;
  navigation++;
  const hash = location.hash || '#/visao-geral';
  for (const [pattern, handler] of ROUTES) {
    const match = hash.match(pattern);
    if (match) return handler(match);
  }
  showOverview();
}

function activate(view, { kicker, title, nav }) {
  for (const el of $$('.view')) el.hidden = el.id !== 'view-' + view;
  $('#view-kicker').textContent = kicker;
  $('#view-title').textContent = title;
  $$('.rail-nav a').forEach(a => { if (a.dataset.route === nav) a.setAttribute('aria-current', 'page'); else a.removeAttribute('aria-current'); });
  document.title = title + ' · Entregas · Stoski Films';
}

function loading(container, label = 'Carregando…') {
  setChildren(container, h('div', { class: 'loading-row', role: 'status' }, h('span', { class: 'spinner', 'aria-hidden': 'true' }), label));
}

function failure(container, error, retry) {
  setChildren(container, h('div', { class: 'empty', role: 'alert' }, icon('alert', 'icon icon-lg'),
    h('p', {}, errorText(error)),
    retry ? h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: retry }, icon('refresh'), 'Tentar novamente') : null));
}

/* ======================= Visão geral ======================= */

async function showOverview() {
  activate('overview', { kicker: 'Entregas privadas', title: 'Visão geral', nav: 'overview' });
  const view = $('#view-overview');
  loading(view);
  try {
    await Promise.all([loadEvents(true), refreshStorage()]);
  } catch (error) { return failure(view, error, showOverview); }

  const events = state.events;
  const active = events.filter(ev => ['active', 'expiring', 'draft'].includes(eventStatus(ev).key));
  const retained = events.filter(ev => eventStatus(ev).key === 'expired').sort((a, b) => parseDate(purgeAt(a)) - parseDate(purgeAt(b)));
  const broken = events.filter(ev => eventStatus(ev).key === 'failed');
  const expiring = events.filter(ev => eventStatus(ev).key === 'expiring').sort((a, b) => parseDate(a.expires_at) - parseDate(b.expires_at));
  const files = events.reduce((s, ev) => s + (Number(ev.file_count) || 0), 0);
  const links = events.reduce((s, ev) => s + (Number(ev.active_links) || 0), 0);
  const { quota, used, reserved, ratio, level } = storageNumbers();

  const storagePanel = h('section', { class: 'panel storage-panel', 'aria-labelledby': 'storage-h' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'storage-h' }, 'Armazenamento'), h('span', { class: 'pill', dataset: { tone: level === 'ok' ? 'active' : level === 'warn' ? 'expiring' : 'expired' } }, quota ? Math.round(ratio * 100) + '%' : '—')),
    h('p', { class: 'storage-big' }, h('strong', {}, formatBytes(used + reserved)), quota ? h('span', {}, ' de ' + formatBytes(quota, 0)) : null),
    meter(ratio, level),
    h('dl', { class: 'storage-legend' },
      h('div', {}, h('dt', {}, 'Arquivos concluídos'), h('dd', {}, formatBytes(used))),
      h('div', {}, h('dt', {}, 'Envios em andamento'), h('dd', {}, formatBytes(reserved))),
      h('div', {}, h('dt', {}, 'Livre'), h('dd', {}, quota ? formatBytes(Math.max(quota - used - reserved, 0)) : '—'))),
    h('p', { class: 'panel-note' }, `Entregas vencidas continuam ocupando espaço por mais ${RETENTION_DAYS} dias e depois são excluídas automaticamente.`));

  const stats = h('div', { class: 'stats' },
    stat('Entregas ativas', active.length),
    stat('Expiram em 7 dias', expiring.length, expiring.length ? 'warn' : ''),
    stat('Arquivos guardados', state.storage?.fileCount ?? (events.every(ev => ev.file_count != null) ? files : '—')),
    stat('Links ativos', state.storage?.activeLinks ?? (events.every(ev => ev.active_links != null) ? links : '—')));

  const expiringPanel = h('section', { class: 'panel', 'aria-labelledby': 'exp-h' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'exp-h' }, 'Expirando em breve')),
    expiring.length
      ? h('ul', { class: 'mini-list' }, expiring.slice(0, 6).map(ev => h('li', {},
        h('a', { href: '#/entregas/' + encodeURIComponent(ev.id) }, h('strong', {}, ev.client_name || ev.title), h('span', {}, formatDate(ev.expires_at))),
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: () => extendEvent(ev, 30) }, '+30 dias'))))
      : h('p', { class: 'panel-note' }, 'Nenhuma entrega expira nos próximos 7 dias.'));

  const retainedPanel = retained.length ? h('section', { class: 'panel', 'aria-labelledby': 'ret-h' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'ret-h' }, 'Em retenção'), h('span', { class: 'pill', dataset: { tone: 'expired' } }, plural(retained.length, 'entrega', 'entregas'))),
    h('p', { class: 'panel-note' }, 'O cliente já não tem acesso. Reative antes da data indicada; depois dela, os arquivos são excluídos para sempre.'),
    h('ul', { class: 'mini-list' }, retained.slice(0, 6).map(ev => h('li', {},
      h('a', { href: '#/entregas/' + encodeURIComponent(ev.id) }, h('strong', {}, ev.client_name || ev.title), h('span', {}, `Exclusão em ${formatDateTime(purgeAt(ev))}`)),
      h('a', { class: 'btn btn-ghost btn-small', href: '#/entregas/' + encodeURIComponent(ev.id), 'aria-label': `Reativar ${ev.client_name || ev.title}` }, 'Reativar'))))) : null;
  const failedNotice = broken.length ? h('div', { class: 'notice', role: 'alert', dataset: { tone: 'critical' } }, icon('alert'),
    h('span', {}, `${plural(broken.length, 'entrega teve', 'entregas tiveram')} falha na exclusão dos arquivos. O sistema tenta de novo automaticamente; se continuar por mais de um dia, avise a InfoTech.`)) : null;

  const recent = h('section', { class: 'panel', 'aria-labelledby': 'rec-h' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'rec-h' }, 'Entregas recentes'), h('a', { class: 'text-link', href: '#/entregas' }, 'Ver todas')),
    events.length
      ? h('ul', { class: 'mini-list' }, [...events].sort((a, b) => (parseDate(b.created_at) || 0) - (parseDate(a.created_at) || 0)).slice(0, 5).map(ev => h('li', {},
        h('a', { href: '#/entregas/' + encodeURIComponent(ev.id) }, h('strong', {}, ev.client_name || ev.title), h('span', {}, ev.title)), statusPill(ev))))
      : emptyEvents());

  setChildren(view, failedNotice, stats, h('div', { class: 'overview-grid' }, storagePanel, expiringPanel), retainedPanel, recent);
}

function stat(label, value, tone = '') {
  return h('div', { class: 'stat', dataset: { tone } }, h('span', {}, label), h('strong', {}, String(value)));
}

function emptyEvents() {
  return h('div', { class: 'empty' }, icon('film', 'icon icon-lg'),
    h('p', {}, 'Nenhuma entrega cadastrada ainda.'),
    h('button', { class: 'btn btn-gold btn-small', type: 'button', onclick: () => openEventDialog() }, icon('plus'), 'Criar a primeira entrega'));
}

/* ======================= Lista de entregas ======================= */

async function showEvents() {
  activate('events', { kicker: 'Entregas privadas', title: 'Entregas', nav: 'events' });
  const list = $('#event-list');
  if (!state.eventsLoaded) loading(list);
  try { await loadEvents(true); } catch (error) { return failure(list, error, showEvents); }
  renderEventList();
}

function rowDate(ev) {
  const short = { day: '2-digit', month: 'short', year: 'numeric' };
  if (ev.purged_at) return 'Excluída em ' + formatDate(ev.purged_at, short);
  if (eventStatus(ev).key === 'expired') return 'Exclusão em ' + formatDate(purgeAt(ev), short);
  return 'Até ' + formatDate(ev.expires_at, short);
}

function renderEventList() {
  const list = $('#event-list');
  const q = state.query.trim().toLowerCase();
  const filtered = state.events.filter(ev => {
    const key = eventStatus(ev).key;
    if (state.filter === 'active' && !(key === 'active' || key === 'expiring')) return false;
    if (state.filter === 'closed' && !['purging', 'failed', 'purged'].includes(key)) return false;
    if (state.filter === 'all' && key === 'purged' && !q) return false; // excluídas ficam só no filtro próprio e na busca
    if (['expiring', 'expired'].includes(state.filter) && key !== state.filter) return false;
    if (!q) return true;
    return [ev.client_name, ev.title, ev.location, ev.client_email].some(v => String(v || '').toLowerCase().includes(q));
  });
  if (!state.events.length) return setChildren(list, emptyEvents());
  if (!filtered.length) return setChildren(list, h('div', { class: 'empty' }, h('p', {}, state.filter === 'all' && !q ? 'Nenhuma entrega em andamento. As já excluídas estão no filtro “Exclusões”.' : 'Nenhuma entrega corresponde à busca.')));
  setChildren(list, filtered.map(ev => h('a', { class: 'event-row', href: '#/entregas/' + encodeURIComponent(ev.id) },
    h('div', { class: 'event-row-main' },
      h('strong', {}, ev.client_name || ev.title),
      h('span', {}, [ev.title, ev.event_date ? formatDate(ev.event_date, { day: '2-digit', month: 'short', year: 'numeric' }) : '', ev.location].filter(Boolean).join(' · '))),
    h('div', { class: 'event-row-meta' },
      ev.file_count == null ? null : h('span', {}, ev.purged_at ? 'Sem arquivos' : plural(Number(ev.file_count), 'arquivo', 'arquivos')),
      ev.total_bytes == null || ev.purged_at ? null : h('span', {}, formatBytes(Number(ev.total_bytes)))),
    h('div', { class: 'event-row-exp' }, h('span', {}, rowDate(ev)), statusPill(ev)))));
  announce(plural(filtered.length, 'entrega encontrada', 'entregas encontradas'));
}

/* ======================= Entrega: criar/editar ======================= */

function selectExpiryChip(days) {
  $$('#ev-expiry-chips .chip').forEach(chip => {
    const on = Number(chip.dataset.days) === days;
    chip.classList.toggle('is-selected', on);
    chip.setAttribute('aria-pressed', String(on));
  });
}

function openEventDialog(ev = null) {
  state.editing = ev;
  const form = $('#event-form');
  form.reset();
  $$('[data-error-for]', form).forEach(el => { el.textContent = ''; });
  $$('[aria-invalid]', form).forEach(el => el.removeAttribute('aria-invalid'));
  $('#event-form-error').textContent = '';
  $('#event-dialog-title').textContent = ev ? 'Editar entrega' : 'Nova entrega';
  $('#event-submit').textContent = ev ? 'Salvar alterações' : 'Criar entrega';
  if (ev) {
    form.client_name.value = ev.client_name || '';
    form.title.value = ev.title || '';
    form.client_email.value = ev.client_email || '';
    form.client_phone.value = ev.client_phone || '';
    form.event_date.value = ev.event_date ? String(ev.event_date).slice(0, 10) : '';
    form.location.value = ev.location || '';
    form.message.value = ev.message || '';
    form.expires_at.value = toDateInput(ev.expires_at);
  } else {
    form.expires_at.value = toDateInput(new Date(Date.now() + 90 * 86400000).toISOString());
  }
  selectExpiryChip(ev ? null : 90);
  $('#event-dialog').showModal();
  // O PATCH aceita somente título e validade.
  form.client_name.readOnly = form.client_email.readOnly = Boolean(ev);
  (ev ? form.title : form.client_name).focus();
}

async function submitEvent(e) {
  e.preventDefault();
  const form = e.target;
  const data = Object.fromEntries(new FormData(form).entries());
  const errors = {};
  if (!state.editing && !data.client_name.trim()) errors.client_name = 'Informe o nome do cliente.';
  if (!data.title.trim()) errors.title = 'Informe um título para a entrega.';
  if (!state.editing && data.client_email && !form.client_email.checkValidity()) errors.client_email = 'E-mail inválido.';
  const expires = endOfDayIso(data.expires_at);
  if (!expires) errors.expires_at = 'Informe a data de validade.';
  else if (!state.editing && parseDate(expires) < Date.now()) errors.expires_at = 'A validade precisa ser uma data futura.';
  if (showFieldErrors(form, errors)) return;

  const body = {
    client_name: data.client_name.trim(), title: data.title.trim(),
    client_email: data.client_email.trim() || null, client_phone: data.client_phone.trim() || null,
    event_date: data.event_date || null, location: data.location.trim() || null,
    message: data.message.trim() || null, expires_at: expires
  };
  const button = $('#event-submit');
  button.disabled = true; button.dataset.loading = 'true';
  try {
    let saved;
    if (state.editing) {
      const supported = {};
      if (state.editing.title !== body.title) supported.title = body.title;
      if (toDateInput(state.editing.expires_at) !== data.expires_at) {
        if (parseDate(expires) < parseDate(state.editing.expires_at) &&
            !await confirmAction({ title: 'Reduzir a validade?', text: 'O acesso terminará mais cedo e a exclusão definitiva dos arquivos também será antecipada.', ok: 'Reduzir validade' })) return;
        supported.expires_at = expires;
      }
      saved = Object.keys(supported).length ? { ...state.editing, ...await api.patch('/admin/events/' + encodeURIComponent(state.editing.id), supported) } : state.editing;
    } else {
      saved = await api.post('/admin/events', body);
      if (saved?.id && toDateInput(saved.expires_at) !== data.expires_at) {
        try { saved = { ...saved, ...await api.patch('/admin/events/' + encodeURIComponent(saved.id), { expires_at: expires }) }; }
        catch (_) { toast('Entrega criada, mas a validade escolhida não foi aplicada. Ajuste em “Prorrogar”.', 'error'); }
      }
    }
    upsertEvent(saved);
    $('#event-dialog').close();
    toast(state.editing ? 'Entrega atualizada.' : 'Entrega criada. Agora envie os filmes.', 'success');
    if (!state.editing) location.hash = '#/entregas/' + encodeURIComponent(saved.id);
    else route();
  } catch (error) {
    if (!showFieldErrors(form, error.details?.fields || {})) $('#event-form-error').textContent = errorText(error);
  } finally {
    button.disabled = false; delete button.dataset.loading;
  }
}

function showFieldErrors(form, errors) {
  let first = null;
  $$('[data-error-for]', form).forEach(el => {
    const name = el.dataset.errorFor;
    const input = form.elements[name];
    el.textContent = errors[name] || '';
    if (input) input.toggleAttribute('aria-invalid', !!errors[name]);
    if (errors[name] && !first) first = input;
  });
  if (first) { first.setAttribute('aria-invalid', 'true'); first.focus(); }
  return !!first;
}

async function extendEvent(ev, days) {
  const expires_at = addDaysIso(ev.expires_at, days);
  try {
    const saved = await api.patch('/admin/events/' + encodeURIComponent(ev.id), { expires_at });
    upsertEvent({ ...saved, expires_at: saved?.expires_at || expires_at });
    toast(`Acesso prorrogado até ${formatDate(expires_at)}.`, 'success');
    route();
  } catch (error) { toast(errorText(error), 'error'); }
}

async function setEventExpiry(ev, dateInput) {
  const expires_at = endOfDayIso(dateInput);
  if (!expires_at) return toast('Escolha uma data válida.', 'error');
  if (parseDate(expires_at) < parseDate(ev.expires_at)) {
    const ok = await confirmAction({ title: 'Reduzir a validade?', text: `O acesso do cliente terminará em ${formatDate(expires_at)} e os arquivos serão excluídos definitivamente ${RETENTION_DAYS} dias depois.`, ok: 'Reduzir validade' });
    if (!ok) return;
  }
  try {
    const saved = await api.patch('/admin/events/' + encodeURIComponent(ev.id), { expires_at });
    upsertEvent({ ...saved, expires_at: saved?.expires_at || expires_at });
    toast('Validade atualizada.', 'success');
    route();
  } catch (error) { toast(errorText(error), 'error'); }
}

async function deleteEvent(ev) {
  const page = navigation;
  const ok = await confirmAction({
    title: 'Excluir esta entrega?',
    text: `Todos os filmes de "${ev.client_name || ev.title}" serão apagados do armazenamento e todos os links deixarão de funcionar. A exclusão manual começa imediatamente, sem os ${RETENTION_DAYS} dias de retenção, e não pode ser desfeita.`,
    ok: 'Excluir definitivamente', typed: 'EXCLUIR'
  });
  if (!ok) return;
  try {
    await api.del('/admin/events/' + encodeURIComponent(ev.id));
    upsertEvent({ ...ev, status: 'purging', deleting: true, purge_reason: 'manual' });
    for (const item of uploads.get(String(ev.id)) || []) item.upload?.cancel();
    uploads.delete(String(ev.id));
    toast('Exclusão iniciada. A confirmação aparece no filtro “Exclusões”.', 'success');
    refreshStorage();
    if (page === navigation) location.hash = '#/entregas'; // não tira a pessoa da tela para onde ela já foi
  } catch (error) { toast(errorText(error), 'error'); }
}

/* ======================= Detalhe da entrega ======================= */

async function showEvent(id) {
  const page = navigation;
  const view = $('#view-event');
  activate('event', { kicker: 'Entrega', title: 'Carregando…', nav: 'events' });
  loading(view);
  try { await loadEvents(); } catch (error) {
    if (!signedOut && page === navigation) failure(view, error, () => showEvent(id));
    return;
  }
  if (signedOut || page !== navigation) return;
  const ev = findEvent(id);
  if (!ev) {
    activate('event', { kicker: 'Entrega', title: 'Entrega não encontrada', nav: 'events' });
    return setChildren(view, h('div', { class: 'empty' }, h('p', {}, 'Esta entrega não existe ou foi excluída.'), h('a', { class: 'btn btn-ghost btn-small', href: '#/entregas' }, 'Voltar às entregas')));
  }
  activate('event', { kicker: eventStatus(ev).label, title: ev.client_name || ev.title, nav: 'events' });

  const closed = isClosed(ev), retained = eventStatus(ev).key === 'expired';
  const filesBox = h('div', { class: 'files-box' });
  const linksBox = h('div', { class: 'links-box' });
  const activityBox = h('div');
  setChildren(view,
    h('a', { class: 'back-link', href: '#/entregas' }, '← Todas as entregas'),
    eventSummary(ev),
    h('div', { class: 'detail-grid' },
      h('div', { class: 'detail-main' },
        closed ? retentionPanel(ev) : panel('Filmes e arquivos', 'files-h', filesBox, retained ? h('p', { class: 'panel-note' }, 'Arquivos guardados em retenção. Reative a entrega para enviar novos filmes.') : uploadZone(ev)),
        closed ? null : panel('Links privados', 'links-h', linksBox, null, retained ? null : h('button', { class: 'btn btn-gold btn-small', type: 'button', onclick: () => openLinkDialog(ev) }, icon('link'), 'Criar link'))),
      h('div', { class: 'detail-side' },
        closed ? null : retained ? retentionPanel(ev) : expiryPanel(ev),
        panel('Atividade', 'act-h', activityBox),
        closed ? null : dangerPanel(ev))));

  renderActivity(activityBox, ev.id, 8);
  if (closed) return;
  renderLinks(ev, linksBox);
  await loadFiles(ev, filesBox);
}

function panel(title, id, body, footer = null, action = null) {
  return h('section', { class: 'panel', 'aria-labelledby': id },
    h('div', { class: 'panel-head' }, h('h2', { id }, title), action), body, footer);
}

function eventSummary(ev) {
  const items = [
    ['Evento', ev.title],
    ['Data', ev.event_date ? formatDate(ev.event_date) : '—'],
    ['Local', ev.location || '—'],
    ['Contato', [ev.client_email, ev.client_phone].filter(Boolean).join(' · ') || '—']
  ];
  return h('div', { class: 'summary' },
    h('dl', { class: 'summary-list' }, items.map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v)))),
    h('div', { class: 'summary-actions' },
      statusPill(ev),
      isClosed(ev) || eventStatus(ev).key === 'expired' ? null : h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: () => openEventDialog(ev) }, 'Editar dados')));
}

/** Linha do tempo do prazo: disponibilização, vencimento e exclusão, sempre no horário de Brasília. */
function expiryFacts(ev) {
  const status = eventStatus(ev);
  const left = status.key === 'expired' ? daysUntil(purgeAt(ev)) : status.key === 'purged' ? null : daysUntil(ev.expires_at);
  const manual = ev.purge_reason === 'manual';
  return h('dl', { class: 'expiry-facts' }, [
    ['Situação', status.label],
    ['Disponibilizada em', ev.created_at ? formatDateTime(ev.created_at) : null],
    ['Vencimento do acesso', formatDateTime(ev.expires_at)],
    [ev.purged_at ? 'Arquivos excluídos em' : 'Exclusão definitiva prevista', ev.purged_at ? formatDateTime(ev.purged_at) : manual || isClosed(ev) ? 'Em andamento' : formatDateTime(purgeAt(ev))],
    [status.key === 'expired' ? 'Dias para a exclusão' : 'Dias de acesso', left > 0 && !isClosed(ev) ? plural(left, 'dia restante', 'dias restantes') : null],
    ['Espaço utilizado', ev.purged_at ? `Nenhum (${formatBytes(ev.purged_bytes || 0)} liberados)` : ev.total_bytes == null ? null : formatBytes(Number(ev.total_bytes))]
  ].filter(([, value]) => value).map(([k, v]) => h('div', {}, h('dt', {}, k), h('dd', {}, v))));
}

async function reactivateEvent(ev, expires_at) {
  if (!expires_at || parseDate(expires_at) < Date.now()) return toast('Escolha uma data futura.', 'error');
  const ok = await confirmAction({ title: 'Reativar esta entrega?', text: `Os arquivos voltam a ficar disponíveis até ${formatDate(expires_at)}. Links já vencidos não voltam: em seguida, crie um novo para o cliente.`, ok: 'Reativar entrega' });
  if (!ok) return;
  try {
    const saved = await api.patch('/admin/events/' + encodeURIComponent(ev.id), { expires_at });
    const fresh = { ...ev, ...saved, expires_at: saved?.expires_at || expires_at, status: 'available', purge_at: null };
    upsertEvent(fresh);
    toast('Entrega reativada. Crie um novo link para o cliente.', 'success');
    await showEvent(ev.id);
    openLinkDialog(findEvent(ev.id) || fresh);
  } catch (error) {
    // Outra pessoa alterou, ou a exclusão começou no mesmo instante: recarrega a situação real.
    toast([404, 409].includes(error.status) ? 'Não foi possível reativar: a situação da entrega mudou. Confira os dados atualizados.' : errorText(error), 'error');
    state.eventsLoaded = false;
    route();
  }
}

function retentionPanel(ev) {
  const status = eventStatus(ev);
  if (status.key === 'expired') {
    const input = h('input', { class: 'input', type: 'date', min: toDateInput(new Date().toISOString()), 'aria-label': 'Reativar até a data' });
    return panel('Entrega em retenção', 'exp-panel-h', h('div', { class: 'expiry' },
      expiryFacts(ev),
      h('p', { class: 'notice notice-warn' }, icon('alert'), h('span', {}, `O cliente não tem mais acesso. Em ${formatDateTime(purgeAt(ev))}, os arquivos serão excluídos permanentemente e não poderão ser recuperados.`)),
      h('p', { class: 'expiry-label', id: 'react-h' }, 'Reativar por'),
      h('div', { class: 'chips', role: 'group', 'aria-labelledby': 'react-h' }, [7, 30, 60, 90].map(d => h('button', { class: 'chip', type: 'button', onclick: () => reactivateEvent(ev, addDaysIso(null, d)) }, `${d} dias`))),
      h('div', { class: 'inline-form' }, input, h('button', { class: 'btn btn-gold btn-small', type: 'button', onclick: () => reactivateEvent(ev, endOfDayIso(input.value)) }, 'Reativar até a data'))));
  }
  const text = {
    purging: 'A exclusão dos arquivos começou e não pode ser interrompida. Ela só é dada como concluída depois que o armazenamento confirma que não sobrou nenhum arquivo.',
    failed: `A exclusão ainda não terminou${ev.purge_attempts ? ` (${plural(ev.purge_attempts, 'tentativa', 'tentativas')})` : ''}. ${ev.purge_next_at ? `Próxima tentativa automática a partir de ${formatDateTime(ev.purge_next_at)}.` : 'Uma nova tentativa será feita automaticamente.'} O cliente continua sem acesso.`,
    purged: `${plural(ev.purged_files || 0, 'arquivo foi excluído', 'arquivos foram excluídos')} permanentemente do armazenamento e a remoção foi confirmada. Não é possível recuperar. Este registro fica apenas para controle.`
  }[status.key];
  return panel(status.label, 'exp-panel-h', h('div', { class: 'expiry' }, expiryFacts(ev), h('p', { class: 'panel-note' }, text)));
}

function expiryPanel(ev) {
  const input = h('input', { class: 'input', type: 'date', value: toDateInput(ev.expires_at), 'aria-label': 'Nova data de validade' });
  return panel('Validade do acesso', 'exp-panel-h', h('div', { class: 'expiry' },
    expiryFacts(ev),
    h('p', { class: 'panel-note' }, IRREVERSIBLE),
    h('div', { class: 'chips' }, [30, 60, 90].map(d => h('button', { class: 'chip', type: 'button', onclick: () => extendEvent(ev, d) }, `+${d} dias`))),
    h('div', { class: 'inline-form' }, input, h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: () => setEventExpiry(ev, input.value) }, 'Definir data'))));
}

function dangerPanel(ev) {
  return h('section', { class: 'panel panel-danger', 'aria-labelledby': 'danger-h' },
    h('div', { class: 'panel-head' }, h('h2', { id: 'danger-h' }, 'Zona de exclusão')),
    h('p', { class: 'panel-note' }, 'Apaga todos os arquivos desta entrega e encerra todos os links imediatamente, sem período de retenção.'),
    h('button', { class: 'btn btn-danger btn-small', type: 'button', onclick: () => deleteEvent(ev) }, icon('trash'), 'Excluir entrega'));
}

/* ---------- Arquivos ---------- */

async function loadFiles(ev, box) {
  loading(box, 'Carregando arquivos…');
  try {
    const data = await api.get('/admin/events/' + encodeURIComponent(ev.id) + '/files');
    state.files.set(String(ev.id), Array.isArray(data) ? data : (data?.files || []));
  } catch (error) { return failure(box, error, () => loadFiles(ev, box)); }
  renderFiles(ev, box);
}

function groupFilms(files) {
  const groups = new Map();
  for (const file of files) {
    const key = String(file.film_id ?? file.title ?? file.id);
    if (!groups.has(key)) groups.set(key, { key, filmId: file.film_id ?? null, title: file.title || file.filename, files: [] });
    groups.get(key).files.push(file);
  }
  return [...groups.values()];
}

function renderFiles(ev, box) {
  const files = (state.files.get(String(ev.id)) || []).filter(f => f.status !== 'deleted');
  if (!files.length) return setChildren(box, h('div', { class: 'empty empty-compact' }, icon('film', 'icon icon-lg'), h('p', {}, eventStatus(ev).key === 'expired' ? 'Nenhum arquivo guardado nesta entrega.' : 'Nenhum arquivo enviado. Arraste os filmes para a área abaixo.')));
  const films = groupFilms(files);
  setChildren(box, h('ul', { class: 'film-list' }, films.map(film => {
    const hasWeb = film.files.some(f => f.kind === 'web' && f.status !== 'failed');
    const hasOriginal = film.files.some(f => f.kind !== 'web' && f.status !== 'failed');
    const warnings = [];
    if (!hasWeb) warnings.push('Sem versão web: o cliente não poderá assistir no site.');
    if (!hasOriginal) warnings.push('Sem original: o cliente não terá o arquivo em qualidade máxima.');
    return h('li', { class: 'film' },
      h('div', { class: 'film-head' }, h('h3', {}, film.title), film.files[0]?.duration_seconds ? h('span', {}, formatDuration(film.files[0].duration_seconds)) : null),
      h('ul', { class: 'file-rows' }, film.files.map(file => h('li', { class: 'file-row' },
        h('span', { class: 'badge', dataset: { kind: file.kind === 'web' ? 'web' : 'original' } }, file.kind === 'web' ? 'Versão web' : 'Original'),
        h('span', { class: 'file-name', title: file.filename }, file.filename || '—'),
        h('span', { class: 'file-size' }, formatBytes(file.size_bytes)),
        h('span', { class: 'file-status', dataset: { status: file.status || 'ready' } }, ({ ready: 'Pronto', uploading: 'Enviando', processing: 'Processando', failed: 'Falhou' })[file.status || 'ready'] || file.status),
        h('button', { class: 'icon-btn', type: 'button', 'aria-label': `Excluir ${file.filename || 'arquivo'}`, onclick: () => deleteFile(ev, file, box) }, icon('trash'))))),
      warnings.length ? h('ul', { class: 'film-warnings' }, warnings.map(w => h('li', {}, icon('alert'), w))) : null);
  })));
}

async function deleteFile(ev, file, box) {
  const ok = await confirmAction({ title: 'Excluir arquivo?', text: `"${file.filename}" (${formatBytes(file.size_bytes)}) será apagado do armazenamento. O cliente deixará de vê-lo imediatamente.`, ok: 'Excluir arquivo' });
  if (!ok) return;
  try {
    await api.del('/admin/files/' + encodeURIComponent(file.id));
    state.files.set(String(ev.id), (state.files.get(String(ev.id)) || []).filter(f => f.id !== file.id));
    renderFiles(ev, box);
    toast('Arquivo excluído.', 'success');
    refreshStorage();
  } catch (error) { toast(errorText(error), 'error'); }
}

/* ---------- Upload ---------- */

function uploadZone(ev) {
  const eventId = String(ev.id);
  const queue = h('ul', { class: 'upload-queue', 'aria-label': 'Envios' });
  const input = h('input', { type: 'file', 'aria-label': 'Selecionar filmes para envio', multiple: true, accept: [...new Set([...ALLOWED.original, ...ALLOWED.web])].map(e => '.' + e).join(',') + ',video/*', class: 'sr-only', id: 'file-input-' + eventId, tabindex: '-1' });
  const zone = h('div', { class: 'dropzone' },
    icon('upload', 'icon icon-lg'),
    h('p', {}, h('strong', {}, 'Arraste os filmes aqui'), ' ou ', h('button', { type: 'button', class: 'link-btn', onclick: () => input.click() }, 'selecione no computador')),
    h('p', { class: 'dropzone-help' }, 'Originais (.mp4, .mov, .mxf) e versões web (.mp4 H.264), até 50 GB por arquivo. O envio continua se a conexão cair.'),
    input);
  input.addEventListener('change', () => { addFiles(ev, [...input.files], queue); input.value = ''; });
  zone.addEventListener('dragover', e => { e.preventDefault(); zone.dataset.over = 'true'; });
  zone.addEventListener('dragleave', () => { delete zone.dataset.over; });
  zone.addEventListener('drop', e => { e.preventDefault(); delete zone.dataset.over; addFiles(ev, [...(e.dataTransfer?.files || [])], queue); });

  const wrap = h('div', { class: 'upload-area' }, zone, queue);
  renderPending(ev, wrap, queue);
  for (const item of uploads.get(eventId) || []) queue.append(renderUploadItem(ev, item, queue));
  return wrap;
}

function renderPending(ev, wrap, queue) {
  const active = new Set((uploads.get(String(ev.id)) || []).map(i => i.upload?.uploadId).filter(Boolean));
  const pending = pendingStore.forEvent(ev.id).filter(p => !active.has(p.uploadId));
  if (!pending.length) return;
  const list = h('ul', { class: 'pending-list' });
  for (const entry of pending) {
    const picker = h('input', { type: 'file', 'aria-label': 'Selecionar arquivo para retomar o envio', class: 'sr-only', tabindex: '-1' });
    const li = h('li', { class: 'pending' },
      h('div', {}, h('strong', {}, 'Envio interrompido: ' + entry.name), h('span', {}, `${formatBytes(entry.size)} · ${entry.kind === 'web' ? 'Versão web' : 'Original'} · selecione o mesmo arquivo para continuar de onde parou.`)),
      h('div', { class: 'pending-actions' },
        h('button', { class: 'btn btn-gold btn-small', type: 'button', onclick: () => picker.click() }, icon('resume'), 'Retomar'),
        h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: async () => {
          if (!await confirmAction({ title: 'Descartar envio interrompido?', text: `As partes já enviadas de "${entry.name}" serão apagadas.`, ok: 'Descartar' })) return;
          const buttons = li.querySelectorAll('button');
          for (const button of buttons) button.disabled = true;
          if (await discardUpload(api, entry.uploadId)) { li.remove(); refreshStorage(); }
          else {
            for (const button of buttons) button.disabled = false;
            toast('O servidor não confirmou o descarte. Tente descartar novamente.', 'error');
          }
        } }, 'Descartar')),
      picker);
    picker.addEventListener('change', () => {
      const file = picker.files[0];
      picker.value = '';
      if (!file) return;
      if (fingerprint(file) !== entry.fingerprint) return toast('Este não é o mesmo arquivo (nome, tamanho ou data diferentes).', 'error');
      li.remove();
      const item = { id: ++uploadSeq, file, kind: entry.kind, title: entry.title, filmId: entry.filmId, resume: entry, warnings: [], errors: [] };
      pushUpload(ev, item);
      queue.append(renderUploadItem(ev, item, queue));
      startUpload(ev, item);
    });
    list.append(li);
  }
  wrap.insertBefore(list, queue);
}

function pushUpload(ev, item) {
  const id = String(ev.id);
  if (!uploads.has(id)) uploads.set(id, []);
  uploads.get(id).push(item);
}

function filmOptions(ev) {
  const films = groupFilms(state.files.get(String(ev.id)) || []);
  return films;
}

function addFiles(ev, files, queue) {
  for (const file of files) {
    const kind = suggestKind(file);
    const item = { id: ++uploadSeq, file, kind, title: suggestTitle(file.name), filmId: null, warnings: [], errors: [] };
    pushUpload(ev, item);
    queue.append(renderUploadItem(ev, item, queue));
  }
}

function validateItem(ev, item) {
  const result = validateUpload(item.file, item.kind, state.storage, localReservedBytes());
  item.errors = result.errors;
  item.warnings = result.warnings;
  if (!item.title.trim()) item.errors.push('Informe o nome do filme.');
  // O banco guarda um original e uma versão web por filme; um segundo do mesmo tipo é recusado.
  const film = item.filmKey && filmOptions(ev).find(f => f.key === item.filmKey);
  if (film?.files.some(f => f.kind === item.kind)) {
    item.errors.push(item.kind === 'web'
      ? 'Este filme já tem uma versão web. Exclua a atual para substituir ou escolha "Novo filme".'
      : 'Este filme já tem um original. Para enviar outro, escolha "Novo filme" e dê um nome diferente.');
  }
  return item.errors.length === 0;
}

function renderUploadItem(ev, item, queue) {
  const li = h('li', { class: 'upload', dataset: { id: item.id } });
  item.el = li;
  if (!item.upload) renderUploadConfig(ev, item, queue);
  else renderUploadProgress(ev, item, item.upload.snapshot());
  return li;
}

function renderUploadConfig(ev, item, queue) {
  const li = item.el;
  const idBase = 'up-' + item.id;
  const films = filmOptions(ev);
  const titleInput = h('input', { class: 'input', id: idBase + '-title', value: item.title, maxlength: 120 });
  const kindSelect = h('select', { class: 'input', id: idBase + '-kind' },
    h('option', { value: 'original', selected: item.kind === 'original' }, 'Original (download)'),
    h('option', { value: 'web', selected: item.kind === 'web' }, 'Versão web (assistir no site)'));
  const filmSelect = films.length ? h('select', { class: 'input', id: idBase + '-film' },
    h('option', { value: '' }, 'Novo filme'),
    films.map(f => h('option', { value: f.key, selected: item.filmKey === f.key }, f.title))) : null;
  const messages = h('div', { class: 'upload-messages' });
  const startBtn = h('button', { class: 'btn btn-gold btn-small', type: 'button' }, icon('upload'), 'Enviar');

  const refresh = () => {
    item.title = titleInput.value;
    item.kind = kindSelect.value;
    const ok = validateItem(ev, item);
    setChildren(messages,
      item.errors.map(m => h('p', { class: 'msg msg-error' }, icon('alert'), m)),
      item.warnings.map(m => h('p', { class: 'msg msg-warn' }, icon('alert'), m)));
    startBtn.disabled = !ok;
  };
  titleInput.addEventListener('input', refresh);
  kindSelect.addEventListener('change', refresh);
  filmSelect?.addEventListener('change', () => {
    const film = films.find(f => f.key === filmSelect.value);
    item.filmKey = filmSelect.value || null;
    item.filmId = film?.filmId ?? null;
    if (film) { titleInput.value = film.title; }
    titleInput.disabled = !!film;
    refresh();
  });
  startBtn.addEventListener('click', () => { refresh(); if (!startBtn.disabled) startUpload(ev, item); });

  setChildren(li,
    h('div', { class: 'upload-head' },
      h('div', { class: 'upload-file' }, h('strong', {}, item.file.name), h('span', {}, formatBytes(item.file.size))),
      h('button', { class: 'icon-btn', type: 'button', 'aria-label': 'Remover da fila', onclick: () => { removeItem(ev, item); li.remove(); } }, icon('close'))),
    h('div', { class: 'upload-config' },
      filmSelect ? h('div', { class: 'field' }, h('label', { for: idBase + '-film' }, 'Filme'), filmSelect) : null,
      h('div', { class: 'field' }, h('label', { for: idBase + '-title' }, 'Nome do filme'), titleInput),
      h('div', { class: 'field' }, h('label', { for: idBase + '-kind' }, 'Tipo de arquivo'), kindSelect)),
    messages,
    h('div', { class: 'upload-actions' }, startBtn));
  refresh();
}

function removeItem(ev, item) {
  const list = uploads.get(String(ev.id)) || [];
  uploads.set(String(ev.id), list.filter(i => i !== item));
}

function startUpload(ev, item) {
  const upload = new MultipartUpload({ api, file: item.file, eventId: ev.id, kind: item.kind, title: item.title.trim(), filmId: item.filmId, resume: item.resume || null, putPart });
  item.upload = upload;
  upload.addEventListener('change', e => {
    // A reserva iniciada antes de sair pode ter acabado de receber seu identificador.
    if (signedOut && ['uploading', 'offline'].includes(e.detail.state)) return upload.pause();
    renderUploadProgress(ev, item, e.detail);
    renderStorageWidgets();
    updateWakeLock();
    if (e.detail.state === 'completed') onUploadCompleted(ev, item, e.detail.result);
  });
  renderUploadProgress(ev, item, upload.snapshot());
  upload.start();
}

const STATE_LABEL = {
  idle: 'Na fila', checking: 'Preparando envio…', uploading: 'Enviando', paused: 'Pausado', offline: 'Sem conexão — retoma sozinho quando a internet voltar',
  completing: 'Finalizando…', completed: 'Concluído', canceled: 'Cancelado', error: 'Interrompido',
  canceling: 'Cancelando…', cancel_failed: 'Cancelamento pendente'
};

function renderUploadProgress(ev, item, snap) {
  const li = item.el;
  if (!li) return;
  li.dataset.state = snap.state;
  const pct = Math.floor(snap.ratio * 100);
  const bar = h('span');
  bar.style.width = (snap.ratio * 100).toFixed(2) + '%';
  const progress = h('div', { class: 'meter meter-upload', role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100', 'aria-valuenow': String(pct), 'aria-valuetext': `${pct}% · ${formatBytes(snap.bytes)} de ${formatBytes(snap.total)}`, 'aria-label': 'Progresso de ' + item.file.name }, bar);
  const details = [
    `${formatBytes(snap.bytes)} de ${formatBytes(snap.total)}`,
    snap.state === 'uploading' && snap.speed ? formatSpeed(snap.speed) : '',
    snap.state === 'uploading' && Number.isFinite(snap.eta) ? 'faltam ' + formatEta(snap.eta) : '',
    snap.partCount ? `partes ${snap.partsDone}/${snap.partCount}` : ''
  ].filter(Boolean).join(' · ');

  const actions = [];
  const u = item.upload;
  if (['uploading', 'offline'].includes(snap.state)) actions.push(h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: () => u.pause() }, icon('pause'), 'Pausar'));
  if (['paused', 'error'].includes(snap.state)) actions.push(h('button', { class: 'btn btn-gold btn-small', type: 'button', onclick: () => u.resume() }, icon('resume'), 'Retomar'));
  if (!['completed', 'canceled', 'completing', 'canceling'].includes(snap.state)) {
    actions.push(h('button', { class: 'btn btn-ghost btn-small', type: 'button', onclick: async () => {
      const ok = await confirmAction({ title: 'Cancelar envio?', text: `As partes já enviadas de "${item.file.name}" serão descartadas. Será preciso começar do zero.`, ok: 'Cancelar envio' });
      if (ok && await u.cancel()) { removeItem(ev, item); refreshStorage(); setTimeout(() => item.el?.remove(), 600); }
    } }, 'Cancelar'));
  }

  setChildren(li,
    h('div', { class: 'upload-head' },
      h('div', { class: 'upload-file' }, h('strong', {}, item.title || item.file.name), h('span', {}, `${item.kind === 'web' ? 'Versão web' : 'Original'} · ${item.file.name}`)),
      h('span', { class: 'upload-pct', 'aria-hidden': 'true' }, snap.state === 'completed' ? icon('check') : pct + '%')),
    progress,
    h('p', { class: 'upload-detail' }, h('span', { class: 'upload-state' }, STATE_LABEL[snap.state] || snap.state), details ? ' · ' + details : ''),
    ['error', 'cancel_failed'].includes(snap.state) ? h('p', { class: 'msg msg-error', role: 'alert' }, icon('alert'), UPLOAD_ERRORS[snap.error] || errorText({ code: snap.error })) : null,
    actions.length ? h('div', { class: 'upload-actions' }, actions) : null);
}

function onUploadCompleted(ev, item, result) {
  announce(`Envio de ${item.file.name} concluído.`);
  toast(`"${item.title}" enviado com sucesso.`, 'success');
  if (result && typeof result === 'object' && result.id) {
    const list = state.files.get(String(ev.id)) || [];
    state.files.set(String(ev.id), [...list.filter(f => f.id !== result.id), result]);
  }
  const box = document.querySelector('#view-event:not([hidden]) .files-box');
  if (box && location.hash === '#/entregas/' + encodeURIComponent(ev.id)) loadFiles(ev, box);
  refreshStorage();
  setTimeout(() => { removeItem(ev, item); item.el?.remove(); }, 5000);
}

async function updateWakeLock() {
  const busy = [...uploads.values()].flat().some(i => i.upload?.state === 'uploading');
  try {
    if (busy && !wakeLock && 'wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await navigator.wakeLock.request('screen');
      wakeLock.addEventListener('release', () => { wakeLock = null; });
    } else if (!busy && wakeLock) {
      await wakeLock.release(); wakeLock = null;
    }
  } catch (_) { wakeLock = null; }
}

/* ---------- Links ---------- */

async function renderLinks(ev, box) {
  const eventId = String(ev.id);
  if (FEATURES.eventLinksList) {
    loading(box, 'Carregando links…');
    try {
      const data = await api.get('/admin/events/' + encodeURIComponent(ev.id) + '/links');
      state.links.set(eventId, Array.isArray(data) ? data : (data?.links || []));
    } catch (error) { return failure(box, error, () => renderLinks(ev, box)); }
  }
  const links = state.links.get(eventId) || [];
  const note = FEATURES.eventLinksList ? null : h('p', { class: 'panel-note' },
    (Number(ev.active_links) ? plural(Number(ev.active_links), 'link ativo', 'links ativos') + ' nesta entrega. ' : '') +
    'Abaixo aparecem os links criados nesta sessão do painel.');
  if (!links.length) {
    return setChildren(box, note, h('div', { class: 'empty empty-compact' }, icon('link', 'icon icon-lg'), h('p', {}, eventStatus(ev).key === 'expired' ? 'Nenhum link. Reative a entrega para criar um novo.' : 'Crie um link privado para enviar ao cliente. Recomendamos exigir PIN.')));
  }
  setChildren(box, note, h('ul', { class: 'link-list' }, links.map(link => {
    const revoked = !!link.revoked_at;
    const expired = !revoked && link.expires_at && parseDate(link.expires_at) < Date.now();
    const tone = revoked ? 'expired' : expired ? 'expiring' : 'active';
    return h('li', { class: 'link-row', dataset: { status: tone } },
      h('div', { class: 'link-main' },
        h('strong', {}, link.label || ('Link privado · ' + String(link.id || '').slice(0, 8))),
        h('span', {}, [
          link.created_at ? 'Criado ' + formatDateTime(link.created_at) : null,
          'válido até ' + formatDate(link.expires_at, { day: '2-digit', month: 'short', year: 'numeric' }),
          link.require_pin ? 'com PIN' : 'sem PIN',
          link.last_access_at ? 'último acesso ' + formatDateTime(link.last_access_at) : null
        ].filter(Boolean).join(' · '))),
      h('span', { class: 'pill', dataset: { tone } }, revoked ? 'Revogado' : expired ? 'Expirado' : 'Ativo'),
      revoked ? null : h('button', { class: 'btn btn-danger btn-small', type: 'button', onclick: () => revokeLink(ev, link, box) }, 'Revogar'));
  })));
}

function openLinkDialog(ev) {
  state.editing = ev;
  const form = $('#link-form');
  form.reset();
  $('#link-form-error').textContent = '';
  form.expires_at.value = toDateInput(ev.expires_at);
  form.expires_at.max = toDateInput(ev.expires_at);
  $('#ln-expires-help').textContent = 'No máximo até a validade da entrega (' + formatDate(ev.expires_at) + ').';
  $('#ln-pin-field').hidden = !form.require_pin.checked;
  $('#link-dialog').showModal();
  if (demo) form.label.focus();
  else form.expires_at.focus();
}

async function submitLink(e) {
  e.preventDefault();
  const page = navigation;
  const form = e.target;
  const ev = state.editing;
  const requestedExpiry = endOfDayIso(form.expires_at.value);
  const eventExpiry = parseDate(ev.expires_at);
  // Uma entrega pode expirar antes das 23:59 do último dia; o link nunca pode ultrapassar o horário real.
  const expires = requestedExpiry && eventExpiry && form.expires_at.value === toDateInput(ev.expires_at)
    ? new Date(Math.min(Date.parse(requestedExpiry), eventExpiry.getTime())).toISOString()
    : requestedExpiry;
  const pin = form.pin.value.trim();
  const errors = {};
  if (form.require_pin.checked && pin && !/^\d{6,12}$/.test(pin)) errors.pin = 'O PIN deve ter de 6 a 12 números.';
  if (showFieldErrors(form, errors)) return;
  if (!expires || parseDate(expires) <= Date.now()) { $('#link-form-error').textContent = 'Escolha uma validade futura.'; return; }
  if (eventExpiry && parseDate(expires) > eventExpiry) { $('#link-form-error').textContent = 'O link não pode vencer depois da entrega.'; return; }
  const body = { label: form.label.value.trim() || null, expires_at: expires, require_pin: form.require_pin.checked };
  const finalPin = form.require_pin.checked ? (pin || String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0')) : '';
  if (finalPin) body.pin = finalPin;
  const button = $('#link-submit');
  button.disabled = true; button.dataset.loading = 'true';
  try {
    const link = await api.post('/admin/events/' + encodeURIComponent(ev.id) + '/links', body);
    if (signedOut) return;
    if (page !== navigation || ev !== state.editing) {
      toast('Link criado na entrega anterior. Volte a ela para revisar os links ativos.', 'info');
      return;
    }
    const url = link.url || (link.token ? location.origin + '/delivery/#t=' + encodeURIComponent(link.token) : '');
    const stored = { ...link, label: link.label ?? body.label, expires_at: link.expires_at || expires, require_pin: link.require_pin ?? body.require_pin, created_at: link.created_at || new Date().toISOString() };
    delete stored.token; delete stored.url; delete stored.pin;
    const list = state.links.get(String(ev.id)) || [];
    state.links.set(String(ev.id), [stored, ...list]);
    upsertEvent({ ...ev, active_links: (Number(ev.active_links) || 0) + 1 });
    $('#link-dialog').close();
    showLinkResult(ev, url, link.pin || finalPin);
    const box = document.querySelector('#view-event:not([hidden]) .links-box');
    if (box) renderLinks(ev, box);
  } catch (error) {
    if (!signedOut && page === navigation && ev === state.editing &&
        !showFieldErrors(form, error.details?.fields || {})) $('#link-form-error').textContent = errorText(error);
  } finally {
    button.disabled = false; delete button.dataset.loading;
  }
}

function clearLinkResult() {
  $('#lr-url').value = '';
  $('#lr-pin').value = '';
  $('#lr-whatsapp').removeAttribute('href');
}

function showLinkResult(ev, url, pin) {
  $('#lr-url').value = url || 'O servidor não retornou o endereço do link.';
  $('#lr-pin').value = pin || '';
  $('#lr-pin-field').hidden = !pin;
  const wa = $('#lr-whatsapp');
  const phone = phoneToWhatsApp(ev.client_phone);
  const text = `Olá! Seus filmes da Stoski Films estão prontos. Acesse sua sala privada: ${url}` + (pin ? '\nO PIN será enviado em outra mensagem.' : '');
  wa.href = 'https://wa.me/' + phone + '?text=' + encodeURIComponent(text);
  wa.hidden = !url;
  $('#link-result-dialog').showModal();
}

async function revokeLink(ev, link, box) {
  const ok = await confirmAction({ title: 'Revogar este link?', text: `"${link.label || 'Link privado'}" deixará de autorizar novos acessos. Arquivos já baixados e trechos já carregados podem continuar disponíveis.`, ok: 'Revogar link' });
  if (!ok) return;
  try {
    const result = await api.post('/admin/links/' + encodeURIComponent(link.id) + '/revoke', {});
    link.revoked_at = result?.revoked_at || new Date().toISOString();
    upsertEvent({ ...ev, active_links: Math.max(0, (Number(ev.active_links) || 1) - 1) });
    toast('Link revogado.', 'success');
    renderLinks(ev, box);
  } catch (error) { toast(errorText(error), 'error'); }
}

/* ---------- Atividade ---------- */

const ACTIVITY = {
  event_created: 'Entrega criada', event_updated: 'Entrega atualizada', event_reactivated: 'Entrega reativada', deletion_scheduled: 'Exclusão manual solicitada', purge_started: 'Fim da retenção: exclusão iniciada', purge_failed: 'Falha na exclusão: nova tentativa agendada', files_purged: 'Arquivos excluídos definitivamente', orphans_removed: 'Arquivos sem registro removidos', upload_completed: 'Arquivo enviado', link_created: 'Link criado', link_revoked: 'Link revogado', exchange: 'Link aberto', pin_verified: 'PIN confirmado', archive_requested: 'ZIP solicitado', play: 'Reprodução solicitada', download: 'Download solicitado',
  'event.created': 'Entrega criada', 'event.updated': 'Entrega atualizada', 'event.extended': 'Validade prorrogada', 'event.deleted': 'Entrega excluída', 'event.expired': 'Entrega expirada',
  'file.uploaded': 'Arquivo enviado', 'file.deleted': 'Arquivo excluído', 'link.created': 'Link criado', 'link.revoked': 'Link revogado',
  'access.granted': 'Cliente entrou na sala', 'access.denied': 'Acesso negado', 'pin.failed': 'PIN incorreto', 'pin.locked': 'PIN bloqueado',
  'file.played': 'Filme assistido', 'file.downloaded': 'Original baixado', 'archive.downloaded': 'ZIP baixado'
};

function activityDetail({ type, details }) {
  if (!details) return '';
  if (type === 'files_purged') return `${plural(details.files, 'arquivo', 'arquivos')}, ${formatBytes(details.bytes)} · remoção confirmada`;
  if (type === 'purge_failed') return `Tentativa ${details.attempt}`;
  if (type === 'orphans_removed') return plural(details.objects, 'arquivo', 'arquivos');
  return '';
}

async function renderActivity(box, eventId = null, limit = 100) {
  if (!FEATURES.activityLog) {
    return setChildren(box, h('p', { class: 'panel-note' }, 'O histórico de atividades será exibido quando o servidor passar a registrá-lo.'));
  }
  loading(box, 'Carregando histórico…');
  try {
    const qs = new URLSearchParams({ limit: String(limit) });
    if (eventId) qs.set('event_id', String(eventId));
    const data = await api.get('/admin/activity?' + qs);
    const items = Array.isArray(data) ? data : (data?.items || []);
    if (!items.length) return setChildren(box, h('p', { class: 'panel-note' }, 'Nenhuma atividade registrada ainda.'));
    setChildren(box, h('ol', { class: 'timeline' }, items.map(item => h('li', { dataset: { type: String(item.type || '').split('.')[0] } },
      h('time', { datetime: item.at || item.created_at }, formatDateTime(item.at || item.created_at)),
      h('strong', {}, ACTIVITY[item.type] || item.type),
      h('span', {}, [item.event_label || (!eventId && findEvent(item.event_id)?.client_name), item.detail || activityDetail(item), item.actor].filter(Boolean).join(' · '))))));
  } catch (error) { failure(box, error, () => renderActivity(box, eventId, limit)); }
}

async function showActivity() {
  activate('activity', { kicker: 'Entregas privadas', title: 'Atividade', nav: 'activity' });
  const view = $('#view-activity');
  const box = h('div');
  setChildren(view, h('section', { class: 'panel' }, box));
  if (FEATURES.activityLog) await loadEvents().catch(() => {});
  renderActivity(box, null, 200);
}

/* ======================= Inicialização ======================= */

function bindStatic() {
  window.addEventListener('hashchange', route);
  $('#new-event-btn').addEventListener('click', () => openEventDialog());
  $('#event-form').addEventListener('submit', submitEvent);
  $('#link-form').addEventListener('submit', submitLink);
  $('#ln-require-pin').addEventListener('change', e => { $('#ln-pin-field').hidden = !e.target.checked; });
  $('#ev-expiry-chips').addEventListener('click', e => {
    const days = Number(e.target.closest('[data-days]')?.dataset.days);
    if (!days) return;
    $('#ev-expires').value = toDateInput(new Date(Date.now() + days * 86400000).toISOString());
    selectExpiryChip(days);
  });
  $('#ev-expires').addEventListener('input', () => selectExpiryChip(null));
  $$('[data-close]').forEach(btn => btn.addEventListener('click', () => btn.closest('dialog').close()));
  $$('[data-copy]').forEach(btn => btn.addEventListener('click', async () => {
    const input = $('#' + btn.dataset.copy);
    try { await navigator.clipboard.writeText(input.value); btn.textContent = 'Copiado'; }
    catch (_) { input.select(); btn.textContent = 'Selecionado'; }
    setTimeout(() => { btn.textContent = 'Copiar'; }, 2200);
  }));
  $('#link-dialog').addEventListener('close', () => { $('#ln-pin').value = ''; });
  $('#link-result-dialog').addEventListener('close', clearLinkResult);
  $('#event-search').addEventListener('input', e => { state.query = e.target.value; renderEventList(); });
  $('#event-filter').addEventListener('click', e => {
    const btn = e.target.closest('[data-filter]');
    if (!btn) return;
    state.filter = btn.dataset.filter;
    $$('#event-filter [data-filter]').forEach(b => b.setAttribute('aria-pressed', String(b === btn)));
    renderEventList();
  });
  window.addEventListener('beforeunload', e => {
    const busy = [...uploads.values()].flat().some(i => i.upload && ['uploading', 'checking', 'completing', 'offline'].includes(i.upload.state));
    if (busy) { e.preventDefault(); e.returnValue = ''; }
  });
  document.addEventListener('visibilitychange', updateWakeLock);
}

async function init() {
  demo = demoState();
  const embedded = window.top !== window && new URLSearchParams(location.search).has('embed');
  if (!demo && !embedded && location.hostname === 'stoski-films.infotech-io.com.br') {
    // As entregas só abrem dentro do painel administrativo.
    location.replace('../admin.html#entregas');
    return;
  }
  if (embedded) document.body.classList.add('dl-embed');
  bindStatic();
  if (demo) {
    const mock = await import('../demo/mock-api.js?v=20261222-retencao');
    $('#demo-banner').hidden = false;
    auth = createDemoAuth();
    const transport = mock.createDemoAdminTransport(demo);
    api = createApi({ transport });
    putPart = mock.demoPutPart;
    Object.assign(FEATURES, { eventLinksList: true, activityLog: true });
  } else {
    // O Worker não persiste o rótulo de destinatário; não prometer esse dado.
    $('#ln-label').closest('.field').hidden = true;
    try {
      auth = createAdminAuth();
    } catch (_) {
      return gate('Não foi possível carregar a autenticação', 'Verifique sua conexão e recarregue a página.', [h('button', { class: 'btn btn-ghost', type: 'button', onclick: () => location.reload() }, 'Recarregar')]);
    }
    api = createApi({
      getToken: async () => {
        const token = !signedOut && await auth.getToken();
        if (signedOut || !token) throw Object.assign(new Error('Sessão encerrada'), { code: 'unauthorized', status: 401 });
        return token;
      },
      onUnauthorized: () => !signedOut && auth.refresh()
    });
    auth.onSignedOut(endSession);
  }
  checkAccess();
}

init();
