// MODO DEMONSTRAÇÃO — dados 100% fictícios, nada é enviado a servidores.
// Carregado somente via import dinâmico quando ?demo=... é usado em localhost/preview (ver demoState()).
// Não usar como referência de segurança: o backend real é responsabilidade do Worker.

import { ApiError } from '../core/api.js?v=20261217-homologado';

const GB = 1024 ** 3;
const DAY = 86400000;
const iso = ms => new Date(ms).toISOString();
const delay = (ms = 380) => new Promise(r => setTimeout(r, ms + Math.random() * 220));
const clone = v => JSON.parse(JSON.stringify(v));

/* ======================= Cliente ======================= */

function demoGallery(state) {
  const now = Date.now();
  const expires = state === 'expiring' ? now + 4 * DAY : now + 78 * DAY;
  const films = [
    { id: 'f1', title: 'O filme do casamento', subtitle: 'Cerimônia, festa e os momentos que passaram rápido demais.', duration_seconds: 6130, order: 0,
      poster_url: '../assets/media/hero-casamento.webp',
      web: { file_id: 'w1', size_bytes: 6.4 * GB, mime_type: 'video/mp4', available: true },
      original: { file_id: 'o1', size_bytes: 46.8 * GB, filename: 'Marina-Rafael-Filme-4K.mov', mime_type: 'video/quicktime', available: true } },
    { id: 'f2', title: 'Trailer', subtitle: 'Três minutos para rever sempre que bater a saudade.', duration_seconds: 214, order: 1,
      poster_url: '../assets/media/evento.webp',
      web: { file_id: 'w2', size_bytes: 0.31 * GB, mime_type: 'video/mp4', available: true },
      original: { file_id: 'o2', size_bytes: 2.9 * GB, filename: 'Marina-Rafael-Trailer-4K.mov', mime_type: 'video/quicktime', available: true } },
    { id: 'f3', title: 'Cerimônia completa', subtitle: 'Do cortejo à saída dos noivos, sem cortes.', duration_seconds: 3960, order: 2,
      poster_url: '../assets/media/henrique.webp',
      web: { file_id: 'w3', size_bytes: 4.1 * GB, mime_type: 'video/mp4', available: true },
      original: { file_id: 'o3', size_bytes: 38.2 * GB, filename: 'Marina-Rafael-Cerimonia-4K.mov', mime_type: 'video/quicktime', available: true } },
    { id: 'f4', title: 'Discursos e homenagens', subtitle: 'Padrinhos, pais e a surpresa dos amigos.', duration_seconds: 2280, order: 3,
      poster_url: '',
      web: null,
      original: { file_id: 'o4', size_bytes: 31.5 * GB, filename: 'Marina-Rafael-Discursos-4K.mov', mime_type: 'video/quicktime', available: true } }
  ];
  const data = {
    event: {
      id: 'ev-demo', title: 'Casamento na Fazenda Santa Clara', client_name: 'Marina & Rafael',
      event_date: '2026-10-17', location: 'Itu — SP',
      message: 'Foi uma honra contar a história de vocês. Assistam juntos, com calma, e guardem estes filmes com carinho.',
      cover: { url: '../assets/media/hero-casamento.webp' }, expires_at: iso(expires)
    },
    films: state === 'empty' ? [] : films,
    archive: state === 'noarchive' ? { enabled: false } : { enabled: true, size_bytes: films.reduce((s, f) => s + f.original.size_bytes, 0) + 2048, file_count: 4 }
  };
  return data;
}

export function createDemoClientTransport(state) {
  let pinOk = false;
  let attempts = 5;
  let exchanged = false;
  return async (method, path, body) => {
    if (state === 'loading') return new Promise(() => {});
    await delay();
    if (state === 'network') throw new ApiError('network_error', 'Sem conexão com o servidor.');
    if (state === 'error') throw new ApiError('server_error', '', 500);
    if (path === '/access/exchange') {
      exchanged = true;
      if (state === 'expired') throw new ApiError('link_expired', '', 410);
      if (state === 'revoked') throw new ApiError('link_revoked', '', 410);
      if (state === 'invalid') throw new ApiError('invalid_token', '', 404);
      return { status: state === 'pin' ? 'pin_required' : 'active' };
    }
    if (path === '/access/verify-pin') {
      if (attempts <= 0) throw new ApiError('pin_locked', '', 429);
      if (body?.pin === '2468') { pinOk = true; return { status: 'active' }; }
      attempts--;
      if (attempts <= 0) throw new ApiError('pin_locked', '', 429);
      throw new ApiError('pin_invalid', 'PIN incorreto.', 401, { attempts_remaining: attempts });
    }
    if (path === '/session') {
      if (state === 'unauthorized') throw new ApiError('session_missing', '', 401);
      if (state === 'expired') throw new ApiError('session_expired', '', 401);
      if (state === 'revoked' || state === 'invalid') throw new ApiError('session_missing', '', 401);
      if (state === 'pin' && !pinOk) return { status: exchanged ? 'pin_required' : 'pin_required' };
      return { status: 'active', expires_at: iso(Date.now() + 78 * DAY) };
    }
    if (path === '/gallery') return demoGallery(state);
    throw new ApiError('not_found', '', 404);
  };
}

/* ======================= Administração ======================= */

function seed(state) {
  const now = Date.now();
  const events = [
    { id: 'ev1', title: 'Casamento na Fazenda Santa Clara', client_name: 'Marina & Rafael', client_email: 'marina@exemplo.invalid', client_phone: '(15) 90000-0001',
      event_date: '2026-10-17', location: 'Itu — SP', message: 'Foi uma honra contar a história de vocês.', status: 'active',
      expires_at: iso(now + 78 * DAY), created_at: iso(now - 12 * DAY), file_count: 7, total_bytes: 130.21 * GB, active_links: 2 },
    { id: 'ev2', title: 'Bodas de ouro', client_name: 'Família Albuquerque', client_email: '', client_phone: '',
      event_date: '2026-09-05', location: 'Cerquilho — SP', status: 'active',
      expires_at: iso(now + 5 * DAY), created_at: iso(now - 85 * DAY), file_count: 4, total_bytes: 96.4 * GB, active_links: 1 },
    { id: 'ev3', title: 'Formatura Medicina 2026', client_name: 'Comissão Med 26', client_email: 'comissao@exemplo.invalid', client_phone: '',
      event_date: '2026-08-22', location: 'Sorocaba — SP', status: 'retention',
      expires_at: iso(now - 3 * DAY), created_at: iso(now - 93 * DAY), file_count: 6, total_bytes: 212.7 * GB, active_links: 0 },
    { id: 'ev4', title: 'Casamento civil', client_name: 'Lia & Tomás', client_email: '', client_phone: '(15) 90000-0004',
      event_date: '2026-11-28', location: 'Tietê — SP', status: 'active',
      expires_at: iso(now + 89 * DAY), created_at: iso(now - 1 * DAY), file_count: 0, total_bytes: 0, active_links: 0 },
    { id: 'ev5', client_name: 'Entrega em exclusão', client_email: '', title: 'Aniversário fictício', status: 'purge_failed', deleting: true,
      expires_at: iso(now - 30.2 * DAY), created_at: iso(now - 60 * DAY), purge_attempts: 1, purge_next_at: iso(now + 0.03 * DAY), file_count: 2, total_bytes: 8.2 * GB, active_links: 0 },
    { id: 'ev6', client_name: 'Entrega já excluída', client_email: '', title: 'Formatura fictícia', status: 'purged', deleting: true,
      expires_at: iso(now - 45 * DAY), created_at: iso(now - 135 * DAY), purged_at: iso(now - 15 * DAY), purged_files: 5, purged_bytes: 74.5 * GB, file_count: 0, total_bytes: 0, active_links: 0 }
  ];
  const files = {
    ev1: [
      { id: 'a1', film_id: 'film1', title: 'O filme do casamento', kind: 'original', filename: 'Marina-Rafael-Filme-4K.mov', size_bytes: 46.8 * GB, status: 'ready', duration_seconds: 6130 },
      { id: 'a2', film_id: 'film1', title: 'O filme do casamento', kind: 'web', filename: 'Marina-Rafael-Filme-web-1080p.mp4', size_bytes: 6.4 * GB, status: 'ready', duration_seconds: 6130 },
      { id: 'a3', film_id: 'film2', title: 'Trailer', kind: 'original', filename: 'Marina-Rafael-Trailer-4K.mov', size_bytes: 2.9 * GB, status: 'ready', duration_seconds: 214 },
      { id: 'a4', film_id: 'film2', title: 'Trailer', kind: 'web', filename: 'Marina-Rafael-Trailer-web.mp4', size_bytes: 0.31 * GB, status: 'ready', duration_seconds: 214 },
      { id: 'a5', film_id: 'film3', title: 'Cerimônia completa', kind: 'original', filename: 'Marina-Rafael-Cerimonia-4K.mov', size_bytes: 38.2 * GB, status: 'ready', duration_seconds: 3960 },
      { id: 'a6', film_id: 'film3', title: 'Cerimônia completa', kind: 'web', filename: 'Marina-Rafael-Cerimonia-web.mp4', size_bytes: 4.1 * GB, status: 'ready', duration_seconds: 3960 },
      { id: 'a7', film_id: 'film4', title: 'Discursos e homenagens', kind: 'original', filename: 'Marina-Rafael-Discursos-4K.mov', size_bytes: 31.5 * GB, status: 'ready', duration_seconds: 2280 }
    ],
    ev2: [
      { id: 'b1', film_id: 'film5', title: 'Filme das bodas', kind: 'original', filename: 'Bodas-4K.mov', size_bytes: 41.2 * GB, status: 'ready' },
      { id: 'b2', film_id: 'film5', title: 'Filme das bodas', kind: 'web', filename: 'Bodas-web.mp4', size_bytes: 5.2 * GB, status: 'ready' }
    ],
    ev3: [], ev4: []
  };
  const links = {
    ev1: [
      { id: 'l1', label: 'Noivos', require_pin: true, expires_at: iso(now + 78 * DAY), created_at: iso(now - 10 * DAY), last_access_at: iso(now - 2 * DAY), revoked_at: null },
      { id: 'l2', label: 'Mãe da noiva', require_pin: true, expires_at: iso(now + 60 * DAY), created_at: iso(now - 9 * DAY), last_access_at: null, revoked_at: null },
      { id: 'l3', label: 'Link antigo', require_pin: false, expires_at: iso(now + 78 * DAY), created_at: iso(now - 11 * DAY), last_access_at: iso(now - 10 * DAY), revoked_at: iso(now - 10 * DAY) }
    ],
    ev2: [{ id: 'l4', label: 'Família', require_pin: true, expires_at: iso(now + 5 * DAY), created_at: iso(now - 80 * DAY), last_access_at: iso(now - 30 * DAY), revoked_at: null }]
  };
  const activity = [
    { id: 1, at: iso(now - 2 * 3600000), type: 'file.downloaded', event_id: 'ev1', detail: 'O filme do casamento · original', actor: 'Noivos' },
    { id: 2, at: iso(now - 5 * 3600000), type: 'file.played', event_id: 'ev1', detail: 'Trailer', actor: 'Noivos' },
    { id: 3, at: iso(now - 26 * 3600000), type: 'pin.failed', event_id: 'ev1', detail: '1 tentativa', actor: 'Mãe da noiva' },
    { id: 4, at: iso(now - 2 * DAY), type: 'access.granted', event_id: 'ev1', actor: 'Noivos' },
    { id: 5, at: iso(now - 9 * DAY), type: 'link.created', event_id: 'ev1', detail: 'Mãe da noiva', actor: 'Henrique' },
    { id: 6, at: iso(now - 10 * DAY), type: 'link.revoked', event_id: 'ev1', detail: 'Link antigo', actor: 'Henrique' },
    { id: 7, at: iso(now - 12 * DAY), type: 'event.created', event_id: 'ev1', actor: 'Henrique' }
  ];
  const quota = 1024 * GB;
  const used = state === 'critical' ? 985 * GB : state === 'empty' ? 0 : 842 * GB;
  return {
    events: state === 'empty' ? [] : events, files, links, activity,
    storage: { quota_bytes: quota, used_bytes: used, reserved_bytes: 0 },
    uploads: new Map(), seq: 100
  };
}

export function createDemoAdminTransport(state) {
  const db = seed(state);
  const nextId = prefix => prefix + (++db.seq);
  const ev = id => db.events.find(e => e.id === id) || (() => { throw new ApiError('not_found', '', 404); })();
  const log = (type, event_id, detail) => db.activity.unshift({ id: ++db.seq, at: new Date().toISOString(), type, event_id, detail, actor: 'Você (demonstração)' });

  return async (method, rawPath, body) => {
    await delay(state === 'slow' ? 1400 : 260);
    if (state === 'forbidden') throw new ApiError('forbidden', '', 403);
    if (state === 'offline-api') throw new ApiError('not_found', '', 404);
    const [path, query = ''] = rawPath.split('?');
    const params = new URLSearchParams(query);
    let m;

    if (method === 'GET' && path === '/admin/storage') return clone(db.storage);
    if (method === 'GET' && path === '/admin/events') return clone(db.events);
    if (method === 'POST' && path === '/admin/events') {
      const created = { ...body, id: nextId('ev'), status: 'active', created_at: new Date().toISOString(), file_count: 0, total_bytes: 0, active_links: 0 };
      db.events.unshift(created); db.files[created.id] = []; log('event.created', created.id);
      return clone(created);
    }
    if ((m = path.match(/^\/admin\/events\/([^/]+)$/))) {
      const e = ev(m[1]);
      if (method === 'PATCH') {
        Object.assign(e, body);
        if (body.expires_at) e.status = new Date(body.expires_at) > Date.now() ? 'available' : 'retention';
        log(body.expires_at ? 'event.extended' : 'event.updated', e.id);
        return clone(e);
      }
      if (method === 'DELETE') {
        db.storage.used_bytes -= e.total_bytes || 0;
        e.status = 'purging'; e.deleting = true; e.purge_reason = 'manual'; log('event.deleted', e.id, e.client_name);
        return { deleted: true };
      }
    }
    if (method === 'GET' && (m = path.match(/^\/admin\/events\/([^/]+)\/files$/))) return clone(db.files[ev(m[1]).id] || []);
    if ((m = path.match(/^\/admin\/events\/([^/]+)\/links$/))) {
      const e = ev(m[1]);
      if (method === 'GET') return clone(db.links[e.id] || []);
      if (method === 'POST') {
        const token = 'demo' + Math.random().toString(36).slice(2).padEnd(24, 'x');
        const link = { id: nextId('l'), label: body.label, require_pin: body.require_pin, expires_at: body.expires_at, created_at: new Date().toISOString(), last_access_at: null, revoked_at: null };
        (db.links[e.id] ||= []).unshift(link);
        e.active_links = (e.active_links || 0) + 1; log('link.created', e.id, body.label);
        return { ...clone(link), url: location.origin + location.pathname.replace(/admin\.html$/, '') + '?demo=pin#t=' + token, pin: body.require_pin ? (body.pin || '2468') : null };
      }
    }
    if (method === 'POST' && (m = path.match(/^\/admin\/links\/([^/]+)\/revoke$/))) {
      for (const [eventId, list] of Object.entries(db.links)) {
        const link = list.find(l => l.id === m[1]);
        if (link) { link.revoked_at = new Date().toISOString(); log('link.revoked', eventId, link.label); return { id: link.id, revoked_at: link.revoked_at }; }
      }
      throw new ApiError('not_found', '', 404);
    }
    if (method === 'GET' && path === '/admin/activity') {
      const eventId = params.get('event_id');
      return clone(db.activity.filter(a => !eventId || a.event_id === eventId).slice(0, Number(params.get('limit')) || 50));
    }
    if (method === 'POST' && path === '/admin/uploads/init') {
      const free = db.storage.quota_bytes - db.storage.used_bytes;
      if (body.size_bytes > free) throw new ApiError('storage_quota_exceeded', 'Cota de armazenamento atingida.', 409);
      const id = nextId('up');
      const partSize = Math.max(8 * 1024 * 1024, Math.ceil(body.size_bytes / 9000));
      db.uploads.set(id, { ...body, id, part_size_bytes: partSize, parts: new Map(), status: 'in_progress' });
      return { upload_id: id, part_size_bytes: partSize, part_count: Math.ceil(body.size_bytes / partSize) };
    }
    if ((m = path.match(/^\/admin\/uploads\/([^/]+)(?:\/(parts|complete|abort))?$/))) {
      const up = db.uploads.get(m[1]);
      if (!up) throw new ApiError('not_found', '', 404);
      if (method === 'GET' && !m[2]) return { status: up.status, part_size_bytes: up.part_size_bytes, uploaded_parts: [...up.parts.entries()].map(([part_number, p]) => ({ part_number, etag: p.etag, size_bytes: p.size })) };
      if (m[2] === 'parts') return { parts: body.part_numbers.map(n => ({ part_number: n, url: `demo://${up.id}/${n}` })) };
      if (m[2] === 'abort') { up.status = 'aborted'; return { aborted: true }; }
      if (m[2] === 'complete') {
        up.status = 'completed';
        const e = ev(up.event_id);
        const existing = (db.files[e.id] || []).find(f => f.film_id && f.film_id === up.film_id);
        const file = { id: nextId('file'), film_id: up.film_id || existing?.film_id || nextId('film'), title: up.title, kind: up.kind, filename: up.filename, size_bytes: up.size_bytes, status: 'ready' };
        (db.files[e.id] ||= []).push(file);
        e.file_count = (e.file_count || 0) + 1; e.total_bytes = (e.total_bytes || 0) + up.size_bytes;
        db.storage.used_bytes += up.size_bytes; log('file.uploaded', e.id, up.filename);
        return clone(file);
      }
    }
    if (method === 'DELETE' && (m = path.match(/^\/admin\/files\/([^/]+)$/))) {
      for (const [eventId, list] of Object.entries(db.files)) {
        const file = list.find(f => f.id === m[1]);
        if (file) {
          db.files[eventId] = list.filter(f => f !== file);
          db.storage.used_bytes -= file.size_bytes;
          const e = db.events.find(x => x.id === eventId);
          if (e) { e.file_count--; e.total_bytes -= file.size_bytes; }
          log('file.deleted', eventId, file.filename);
          return { deleted: true };
        }
      }
      throw new ApiError('not_found', '', 404);
    }
    throw new ApiError('not_found', 'Rota não simulada: ' + method + ' ' + path, 404);
  };
}

/** Simula o PUT de uma parte a ~60 MB/s, respeitando pausa/cancelamento. */
export function demoPutPart(url, blob, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const total = blob.size;
    const rate = 60 * 1024 * 1024 / 10; // bytes por tick de 100 ms
    let sent = 0;
    const timer = setInterval(() => {
      sent = Math.min(total, sent + rate * (0.7 + Math.random() * 0.6));
      onProgress?.(sent);
      if (sent >= total) { clearInterval(timer); resolve({ etag: '"demo-' + url.split('/').pop() + '"' }); }
    }, 100);
    signal?.addEventListener('abort', () => { clearInterval(timer); reject(Object.assign(new Error('aborted'), { code: 'aborted' })); }, { once: true });
  });
}
