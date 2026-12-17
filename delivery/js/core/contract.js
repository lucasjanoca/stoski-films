// Tradução entre o formato usado pelas telas de entrega e o contrato do servidor publicado
// (Worker stoski-films-delivery, /api/delivery/v1). Aplicada só nas chamadas reais; o modo
// demonstração usa o transporte simulado e não passa por aqui.

const MIME_ALLOWED = new Set(['video/mp4', 'video/webm', 'video/quicktime']);
const clean = obj => Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined));
const pick = (...values) => values.find(v => v !== undefined && v !== null);

function route(method, path) {
  const [pathname] = path.split('?');
  const parts = pathname.split('/').filter(Boolean);
  return { method, parts, pathname };
}

/** Ajusta caminho e corpo antes do envio. */
export function toServer(method, path, body) {
  const { parts } = route(method, path);
  const [area, resource, id, action] = parts;
  if (area !== 'admin' || !body || typeof body !== 'object') {
    // GET de status de upload: o servidor só lista as partes com ?after=
    if (area === 'admin' && resource === 'uploads' && id && !action && method === 'GET' && !path.includes('after=')) {
      return { path: path + (path.includes('?') ? '&' : '?') + 'after=0', body };
    }
    return { path, body };
  }

  if (resource === 'events' && !id && method === 'POST') {
    return { path, body: clean({ clientName: body.clientName ?? body.client_name, title: body.title, clientEmail: pick(body.clientEmail, body.client_email) || undefined }) };
  }
  if (resource === 'events' && id && !action && method === 'PATCH') {
    return { path, body: clean({ title: body.title, expiresAt: pick(body.expiresAt, body.expires_at) ?? undefined }) };
  }
  if (resource === 'events' && id && action === 'links' && method === 'POST') {
    return { path, body: clean({ expiresAt: pick(body.expiresAt, body.expires_at) ?? undefined, pin: body.pin || undefined, require_pin: body.pin ? true : undefined }) };
  }
  if (resource === 'uploads' && id === 'init' && method === 'POST') {
    const mime = pick(body.mime, body.content_type) || '';
    return { path, body: clean({
      eventId: pick(body.eventId, body.event_id),
      filmId: pick(body.filmId, body.film_id) || undefined,
      title: body.title,
      kind: body.kind,
      name: pick(body.name, body.filename),
      mime: MIME_ALLOWED.has(mime) ? mime : 'application/octet-stream',
      bytes: pick(body.bytes, body.size_bytes)
    }) };
  }
  if (resource === 'uploads' && id && action === 'complete' && method === 'POST') {
    return { path, body: { parts: (body.parts || []).map(p => ({ partNumber: Number(pick(p.partNumber, p.part_number)), etag: String(p.etag) })) } };
  }
  return { path, body };
}

const toFile = f => f && ({
  ...f,
  film_id: pick(f.film_id, f.filmId),
  filename: pick(f.filename, f.name),
  size_bytes: pick(f.size_bytes, f.bytes),
  size: pick(f.size, f.size_bytes, f.bytes),
  status: pick(f.status, f.state === 'deleting' ? 'deleting' : f.state === 'ready' ? 'ready' : f.state ? 'uploading' : undefined),
  mime_type: pick(f.mime_type, f.mime)
});

const toEvent = ev => ev && ({ ...ev, expires_at: pick(ev.expires_at, ev.expiresAt) });

/** Ajusta a resposta do servidor ao formato que as telas esperam. */
export function fromServer(method, path, data) {
  const { parts } = route(method, path);
  const [area, resource, id, action] = parts;

  if (area === 'admin') {
    if (resource === 'storage') {
      return { ...data, quota_bytes: pick(data?.quota_bytes, data?.limitBytes), used_bytes: pick(data?.used_bytes, data?.committedBytes), reserved_bytes: pick(data?.reserved_bytes, data?.reservedBytes) };
    }
    if (resource === 'events' && !id && Array.isArray(data)) return data.map(toEvent);
    if (resource === 'events' && id && action === 'files' && Array.isArray(data)) return data.map(toFile);
    if (resource === 'events' && id && action === 'links' && method === 'POST') {
      return { ...data, expires_at: pick(data?.expires_at, data?.expiresAt) };
    }
    if (resource === 'events' && method !== 'GET') return toEvent(data);
    if (resource === 'uploads' && (id === 'init' || (id && !action && method === 'GET'))) {
      const uploaded = Array.isArray(data?.parts) ? data.parts.map(p => ({ part_number: p.partNumber, etag: p.etag, size_bytes: p.bytes })) : data?.uploaded_parts;
      return {
        ...data,
        upload_id: pick(data?.upload_id, data?.id),
        part_size_bytes: pick(data?.part_size_bytes, data?.partSize),
        status: pick(data?.status, data?.state === 'uploading' ? 'in_progress' : data?.state),
        uploaded_parts: uploaded || []
      };
    }
    return data;
  }

  if (area === 'access' || area === 'session') {
    if (data && data.pinRequired !== undefined && data.status === undefined) return { ...data, status: data.pinRequired ? 'pin_required' : 'ok' };
    return data;
  }

  if (area === 'gallery' && data?.files) {
    const titles = new Map((data.films || []).map(f => [String(f.id), f.title]));
    return {
      ...data,
      films: undefined,
      event: toEvent(data.event || {}),
      files: data.files.map(f => ({ ...toFile(f), title: pick(f.title, titles.get(String(f.filmId)), f.name) }))
    };
  }
  return data;
}

const ERROR_CODES = {
  ADMIN_AUTH_REQUIRED: 'unauthorized',
  ADMIN_MFA_OR_ROLE_REQUIRED: 'forbidden',
  OWNER_REQUIRED: 'forbidden',
  LINK_INVALID: 'link_not_found',
  SESSION_REQUIRED: 'session_missing',
  SESSION_INVALID: 'session_expired',
  PIN_REQUIRED: 'pin_required',
  PIN_INVALID_OR_LOCKED: 'pin_invalid',
  RATE_LIMITED: 'rate_limited',
  QUOTA_EXCEEDED: 'storage_quota_exceeded',
  NOT_FOUND: 'not_found'
};

/** Converte os códigos do servidor (MAIÚSCULOS) para os que as telas tratam. */
export function errorCode(status, code) {
  if (!code) return null;
  return ERROR_CODES[code] || (/^[A-Z_]+$/.test(code) ? code.toLowerCase() : code);
}
