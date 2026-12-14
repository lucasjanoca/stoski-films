import { digest, hex, hmac, listParts, uploadUrl } from './s3.mjs';
import { archiveEligible, createZip } from './zip.mjs';

const base = '/api/delivery/v1';
const prefix = 'stoski_delivery_';
const cookie = '__Host-stoski_delivery';
const uuidPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const tokenPattern = /^[a-f0-9]{64}$/;
const partSize = 16 * 1024 * 1024;
const hour = 3600000;
const headers = {
  'Cache-Control': 'private, no-store',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; sandbox",
  'X-Frame-Options': 'DENY',
  'X-Content-Type-Options': 'nosniff',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Referrer-Policy': 'no-referrer',
  'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
};

const messages = {
  INVALID_REQUEST: 'Revise os campos da requisição.',
  HTTPS_REQUIRED: 'Use uma conexão HTTPS.',
  ORIGIN_DENIED: 'Origem da requisição não autorizada.',
  INVALID_JSON: 'O corpo precisa conter um objeto JSON válido.',
  LINK_INVALID: 'Link indisponível ou expirado.',
  SESSION_REQUIRED: 'Abra um link privado para iniciar a sessão.',
  SESSION_INVALID: 'A sessão expirou ou foi revogada.',
  PIN_REQUIRED: 'Informe o PIN para continuar.',
  PIN_INVALID_OR_LOCKED: 'PIN incorreto ou bloqueado.',
  ADMIN_AUTH_REQUIRED: 'Entre com sua conta administrativa.',
  ADMIN_MFA_OR_ROLE_REQUIRED: 'Confirme o autenticador e verifique seu acesso administrativo.',
  OWNER_REQUIRED: 'Esta ação exige um proprietário.',
  NOT_FOUND: 'Recurso indisponível.',
  QUOTA_EXCEEDED: 'O arquivo excede a cota disponível.',
  RATE_LIMITED: 'Muitas tentativas. Aguarde e tente de novo.',
  ARCHIVE_DISABLED: 'Baixe os filmes individualmente.',
  ARCHIVE_TOO_LARGE: 'Esta entrega excede o limite temporário do ZIP; baixe os originais individualmente.',
  PARTS_NOT_COMPLETE: 'Confira as partes do upload e tente concluir novamente.',
  DATABASE_UNAVAILABLE: 'Banco de dados temporariamente indisponível.',
  SERVICE_UNAVAILABLE: 'Serviço temporariamente indisponível.',
};

class ApiError extends Error {
  constructor(status, code, message = messages[code] || 'Não foi possível concluir a solicitação.') {
    super(message);
    this.status = status;
    this.code = code;
  }
}
function requireValue(condition, status = 400, code = 'INVALID_REQUEST') {
  if (!condition) throw new ApiError(status, code);
}
function id(value) {
  requireValue(typeof value === 'string' && uuidPattern.test(value));
  return value;
}
function label(value) {
  requireValue(typeof value === 'string' && value.trim().length > 0 && value.length <= 200);
  return value.trim();
}
function emailAddress(value) {
  requireValue(typeof value === 'string' && value.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value));
  return value;
}
function date(value) {
  requireValue(typeof value === 'string' && Number.isFinite(Date.parse(value)) && Date.parse(value) > Date.now());
  return new Date(value).toISOString();
}
const random = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const future = ms => new Date(Date.now() + ms).toISOString();
const nowISO = () => new Date().toISOString();
const live = value => Date.parse(value) > Date.now();
const ok = (data, extras) => Response.json({ data }, { headers: { ...headers, ...extras } });
const one = rows => rows[0];
const eq = value => 'eq.' + value;

async function body(request) {
  requireValue(request.headers.get('Content-Type')?.split(';')[0] === 'application/json');
  const reader = request.body?.getReader();
  requireValue(reader);
  const decoder = new TextDecoder();
  let data = '';
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.length;
    if (total > 262144) {
      await reader.cancel();
      throw new ApiError(413, 'REQUEST_TOO_LARGE');
    }
    data += decoder.decode(value, { stream: true });
  }
  let result;
  try { result = JSON.parse(data + decoder.decode()); }
  catch { throw new ApiError(400, 'INVALID_JSON'); }
  requireValue(result && typeof result === 'object' && !Array.isArray(result));
  return result;
}

function database(env) {
  return async (name, query = {}, method = 'GET', payload, user) => {
    const key = user ? env.SUPABASE_PUBLISHABLE_KEY : env.SUPABASE_SERVICE_KEY;
    requireValue(typeof key === 'string' && key.length > 0 && typeof env.SUPABASE_URL === 'string' && /^https:\/\/[a-z0-9.-]+$/.test(env.SUPABASE_URL), 503, 'DATABASE_UNAVAILABLE');
    const requestHeaders = { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=representation' };
    if (user || key?.startsWith('eyJ')) requestHeaders.Authorization = 'Bearer ' + (user || key);
    const url = new URL(env.SUPABASE_URL + '/rest/v1/' + name);
    url.search = new URLSearchParams(query);
    const res = await fetch(url, { redirect: 'error', method, headers: requestHeaders, body: JSON.stringify(payload) });
    if (!res.ok) {
      if (user && [401, 403].includes(res.status)) throw new ApiError(401, 'ADMIN_AUTH_REQUIRED');
      if (res.status === 413) throw new ApiError(413, 'QUOTA_EXCEEDED');
      if (res.status === 404) throw new ApiError(404, 'NOT_FOUND');
      if (res.status === 409) throw new ApiError(409, 'CONFLICT');
      if (res.status === 400 && method !== 'GET') throw new ApiError(400, 'INVALID_REQUEST');
      throw new ApiError(503, 'DATABASE_UNAVAILABLE');
    }
    return res.status === 204 ? null : res.json();
  };
}
const table = name => prefix + name;
const rpc = name => 'rpc/' + prefix + name;
const publicFile = ({ id, film_id, kind, name, mime, bytes }) => ({ id, filmId: film_id, kind, name, mime, bytes });
const adminEventSelect = 'id,title,client_id,expires_at,deleting,warned_at,client:stoski_delivery_clients(name,email)';
const adminEvent = ({ client, ...row }) => ({ ...row, client_name: client?.name || '', client_email: client?.email || '' });
const getEvent = async (db, event) => one(await db(table('events'), { id: eq(event), limit: 1 }));
const getFile = async (db, file) => one(await db(table('files'), { id: eq(file), limit: 1 }));
async function audit(db, event, action) {
  await db(table('audit'), {}, 'POST', { event_id: event, action });
}
function sessionCookie(token, seconds) {
  return { 'Set-Cookie': cookie + '=' + token + '; Path=/; Secure; HttpOnly; SameSite=Strict; Max-Age=' + seconds };
}

async function getSession(request, db, pending = false) {
  const raw = request.headers.get('Cookie')?.split(/;\s*/).find(pair => pair.startsWith(cookie + '='))?.slice(cookie.length + 1);
  requireValue(tokenPattern.test(raw || ''), 401, 'SESSION_REQUIRED');
  const hash = await digest(raw);
  const session = one(await db(table('sessions'), {
    token_hash: eq(hash), select: 'verified,expires_at,link:stoski_delivery_links(id,event_id,pin_hash,expires_at,revoked_at,event:stoski_delivery_events(id,title,expires_at,deleting))',
  }));
  const link = session?.link;
  const event = link?.event;
  requireValue(event && !event.deleting && !link.revoked_at && live(event.expires_at)
    && live(link.expires_at) && live(session.expires_at), 401, 'SESSION_INVALID');
  if (!pending) requireValue(session.verified, 403, 'PIN_REQUIRED');
  return { event, link, raw, hash, verified: session.verified };
}

async function access(request, url, route, db, env) {
  requireValue(request.headers.get('Origin') === url.origin, 403, 'ORIGIN_DENIED');
  requireValue(typeof env.PIN_PEPPER === 'string' && env.PIN_PEPPER.length > 0, 503, 'SERVICE_UNAVAILABLE');
  const fingerprint = hex(await hmac(env.PIN_PEPPER, request.headers.get('CF-Connecting-IP') || 'local'));
  requireValue(await db(rpc('attempt'), {}, 'POST', { key: fingerprint }), 429, 'RATE_LIMITED');
  const data = await body(request);
  if (route === 'exchange') {
    requireValue(typeof data.token === 'string' && tokenPattern.test(data.token), 401, 'LINK_INVALID');
    const link = one(await db(table('links'), { token_hash: eq(await digest(data.token)),
      select: 'id,event_id,pin_hash,expires_at,revoked_at,event:stoski_delivery_events(id,expires_at,deleting)' }));
    requireValue(link?.event && !link.event.deleting && !link.revoked_at &&
      live(link.expires_at) && live(link.event.expires_at), 401, 'LINK_INVALID');
    const raw = random();
    const seconds = link.pin_hash ? 600 : 28800;
    await db(table('sessions'), {}, 'POST', {
      token_hash: await digest(raw), link_id: link.id, verified: !link.pin_hash, expires_at: future(seconds * 1000),
    });
    await audit(db, link.event_id, 'exchange');
    return ok({ pinRequired: Boolean(link.pin_hash) }, sessionCookie(raw, seconds));
  }
  requireValue(typeof data.pin === 'string' && /^\d{6,12}$/.test(data.pin));
  const session = await getSession(request, db, true);
  requireValue(!session.verified, 409, 'PIN_ALREADY_VERIFIED');
  const candidate = hex(await hmac(env.PIN_PEPPER, session.link.id + ':' + data.pin));
  requireValue(await db(rpc('verify'), {}, 'POST', { session_hash: session.hash, candidate }), 403, 'PIN_INVALID_OR_LOCKED');
  await audit(db, session.event.id, 'pin_verified');
  return ok({ pinRequired: false }, sessionCookie(session.raw, 28800));
}

export function parseRange(value, size) {
  if (value === null) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(value);
  if (!match || (!match[1] && !match[2])) return false;
  const first = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]));
  const last = !match[1] || !match[2] ? size - 1 : Math.min(size - 1, Number(match[2]));
  if (!Number.isSafeInteger(first) || first >= size || last < first) return false;
  return { offset: first, length: last - first + 1 };
}
async function streamFile(request, db, env, event, fileId, action) {
  const file = one(await db(table('files'), { id: eq(fileId), event_id: eq(event), state: 'eq.ready' }));
  requireValue(file && (action !== 'play' || file.kind === 'web' && ['video/mp4','video/webm'].includes(file.mime)), 404, 'NOT_FOUND');
  const range = parseRange(request.headers.get('Range'), file.bytes);
  const output = new Headers({ ...headers, 'Accept-Ranges': 'bytes' });
  if (range === false) {
    output.set('Content-Range', 'bytes */' + file.bytes);
    return new Response(null, { status: 416, headers: output });
  }
  await audit(db, event, action);
  const object = await env.MEDIA.get(file.object_key, range ? { range } : undefined);
  requireValue(object?.body, 404, 'NOT_FOUND');
  if (object.size !== undefined && object.size !== file.bytes) {
    await object.body.cancel();
    throw new ApiError(503, 'SERVICE_UNAVAILABLE');
  }
  output.set('Content-Type', action === 'play' ? file.mime : 'application/octet-stream');
  output.set('Content-Length', String(range ? range.length : file.bytes));
  if (action === 'download') output.set('Content-Disposition',
    "attachment; filename*=UTF-8''" + encodeURIComponent(file.name.toWellFormed()).replace(/['()*]/g, c => '%' + c.charCodeAt(0).toString(16)));
  if (range) output.set('Content-Range', 'bytes ' + range.offset + '-' + (range.offset + range.length - 1) + '/' + file.bytes);
  return new Response(object.body, { status: range ? 206 : 200, headers: output });
}

async function updateFile(db, file, state, changes) {
  return one(await db(table('files'), { id: eq(file.id), state: eq(state) }, 'PATCH', changes));
}
async function purgeFile(db, env, file) {
  if (file.state !== 'deleting') file = await updateFile(db, file, file.state, { state: 'deleting' });
  if (!file) return false;
  if (file.upload_id) {
    try { await env.MEDIA.resumeMultipartUpload(file.object_key, file.upload_id).abort(); }
    catch (error) {
      if (!/no such upload|specified multipart upload does not exist|\(10024\)/i.test(String(error))) throw error;
    }
  }
  await env.MEDIA.delete(file.object_key);
  await db(table('files'), { id: eq(file.id), state: 'eq.deleting' }, 'DELETE');
  return true;
}

async function uploads(request, db, env, uploadId, action) {
  if (action === 'init') {
    const data = await body(request);
    requireValue(Number.isSafeInteger(data.bytes) && data.bytes > 0 && data.bytes <= 50000000000);
    requireValue(['original', 'web'].includes(data.kind) && ['video/mp4','video/webm','video/quicktime','application/octet-stream'].includes(data.mime));
    requireValue(data.kind !== 'web' || ['video/mp4', 'video/webm'].includes(data.mime));
    const file = await db(rpc('reserve'), {}, 'POST', {
      event: id(data.eventId), film: data.filmId ? id(data.filmId) : null,
      label: data.filmId ? '' : label(data.title), file_kind: data.kind,
      file_name: label(data.name), file_mime: data.mime, file_bytes: data.bytes,
    });
    let upload, started;
    try {
      upload = await env.MEDIA.createMultipartUpload(file.object_key, { httpMetadata: { contentType: file.mime } });
      started = await updateFile(db, file, 'reserved', { state: 'uploading', upload_id: upload.uploadId });
      requireValue(started, 409, 'UPLOAD_STATE');
    } catch (cause) {
      // Never remove a reservation that another request has already advanced.
      // A failed abort leaves the reservation for cron and the R2 lifecycle rule.
      if (upload) await upload.abort();
      await db(table('files'), { id: eq(file.id), state: 'eq.reserved' }, 'DELETE');
      throw cause;
    }
    return ok({ ...publicFile(started), partSize, expiresAt: started.expires_at, state: started.state });
  }
  const file = await getFile(db, uploadId);
  requireValue(file, 404, 'NOT_FOUND');
  if (request.method === 'GET') {
    const result = { ...publicFile(file), partSize, expiresAt: file.expires_at, state: file.state };
    const after = new URL(request.url).searchParams.get('after');
    if (after !== null && file.state === 'uploading' && live(file.expires_at)) {
      requireValue(/^\d{1,4}$/.test(after));
      Object.assign(result, await listParts(env, file, Number(after)));
    }
    return ok(result);
  }
  if (action === 'abort') {
    requireValue(!['ready','completing'].includes(file.state), 409, 'UPLOAD_STATE');
    requireValue(await purgeFile(db, env, file), 409, 'UPLOAD_STATE');
    return ok({ aborted: true });
  }
  const event = await getEvent(db, file.event_id);
  requireValue(event && !event.deleting && live(event.expires_at), 409, 'EVENT_CLOSED');
  if (action === 'complete' && file.state === 'ready') return ok(publicFile(file));
  requireValue(live(file.expires_at) && (file.state === 'uploading' ||
    action === 'complete' && file.state === 'completing'), 409, 'UPLOAD_STATE');
  const data = await body(request);
  const count = Math.ceil(file.bytes / partSize);
  if (action === 'parts') {
    requireValue(Number.isInteger(data.partNumber) && data.partNumber >= 1 && data.partNumber <= count);
    requireValue(typeof data.md5 === 'string' && /^[A-Za-z0-9+/]{21}[AQgw]==$/.test(data.md5));
    const size = Math.min(partSize, file.bytes - (data.partNumber - 1) * partSize);
    return ok(await uploadUrl(env, file, data.partNumber, size, data.md5));
  }
  requireValue(Array.isArray(data.parts) && data.parts.length === count);
  const parts = data.parts.map((part, index) => {
    requireValue(part?.partNumber === index + 1 && typeof part.etag === 'string' && /^"?[0-9a-f]{32}"?$/i.test(part.etag));
    return { partNumber: part.partNumber, etag: part.etag.replaceAll('"', '') };
  });
  if (file.state === 'uploading') requireValue(await updateFile(db, file, 'uploading', { state: 'completing' }), 409, 'UPLOAD_STATE');
  let object = await env.MEDIA.head(file.object_key);
  if (!object) {
    try { object = await env.MEDIA.resumeMultipartUpload(file.object_key, file.upload_id).complete(parts); }
    catch {
      object = await env.MEDIA.head(file.object_key);
      if (!object) throw new ApiError(409, 'PARTS_NOT_COMPLETE');
    }
  }
  if (object.size !== file.bytes) {
    await purgeFile(db, env, file.state === 'uploading' ? { ...file, state: 'completing' } : file);
    throw new ApiError(422, 'SIZE_MISMATCH');
  }
  const latest = await getEvent(db, file.event_id);
  requireValue(latest && !latest.deleting && live(latest.expires_at), 409, 'EVENT_CLOSED');
  const ready = await updateFile(db, file, 'completing', { state: 'ready', upload_id: null }) || await getFile(db, file.id);
  requireValue(ready?.state === 'ready', 409, 'UPLOAD_STATE');
  await audit(db, file.event_id, 'upload_completed');
  return ok(publicFile(ready));
}

async function admin(request, db, env, url, path) {
  const token = /^Bearer ([\w.-]+)$/.exec(request.headers.get('Authorization') || '')?.[1];
  requireValue(token, 401, 'ADMIN_AUTH_REQUIRED');
  const role = await db(rpc('admin'), {}, 'POST', {}, token);
  requireValue(['owner','editor'].includes(role), 403, 'ADMIN_MFA_OR_ROLE_REQUIRED');
  const [resource, rawId, action, surplus] = path;
  const method = request.method;
  const read = method === 'GET';
  if (!read && request.headers.has('Origin')) requireValue(request.headers.get('Origin') === url.origin, 403, 'ORIGIN_DENIED');
  requireValue(!surplus, 404, 'NOT_FOUND');
  if (resource === 'events' && !rawId && read) {
    const rows = await db(table('events'), { select: adminEventSelect, order: 'expires_at.asc', deleting: 'eq.false', limit: 100 });
    return ok(rows.map(adminEvent));
  }
  if (resource === 'events' && !rawId && method === 'POST') {
    const data = await body(request);
    const clientName = label(data.clientName);
    const clientEmail = data.clientEmail == null || data.clientEmail === '' ? null : emailAddress(data.clientEmail);
    const event = await db(rpc('new_event'), {}, 'POST', { customer: clientName, event_title: label(data.title), address: clientEmail });
    const row = Array.isArray(event) ? one(event) : event;
    requireValue(row?.id, 503, 'DATABASE_UNAVAILABLE');
    await audit(db, row.id, 'event_created');
    return ok({ ...row, client_name: clientName, client_email: clientEmail });
  }
  if (resource === 'storage' && !rawId && read) return ok(await db(rpc('storage'), {}, 'POST', {}));
  if (resource === 'uploads' && rawId === 'init' && !action && method === 'POST') return uploads(request, db, env, null, 'init');
  if (resource === 'activity' && !rawId && read) {
    const limit = Math.min(200, Math.max(1, Number(url.searchParams.get('limit')) || 100));
    requireValue(Number.isInteger(limit));
    const eventId = url.searchParams.get('event_id');
    const rows = await db(table('audit'), { select: 'id,event_id,action,occurred_at', order: 'occurred_at.desc', limit, ...(eventId ? { event_id: eq(id(eventId)) } : {}) });
    return ok(rows.map(({ action, occurred_at, ...row }) => ({ ...row, type: action, at: occurred_at })));
  }
  const target = id(rawId);
  if (resource === 'uploads' && (!action && read || method === 'POST' && ['parts','complete','abort'].includes(action))) {
    return uploads(request, db, env, target, action);
  }
  if (resource === 'links' && action === 'revoke' && method === 'POST') {
    const row = one(await db(table('links'), { id: eq(target) }, 'PATCH', { revoked_at: nowISO() }));
    requireValue(row, 404, 'NOT_FOUND');
    await audit(db, row.event_id, 'link_revoked');
    return ok({ revoked: true });
  }
  if (resource === 'files' && !action && method === 'DELETE') {
    requireValue(role === 'owner', 403, 'OWNER_REQUIRED');
    const file = await getFile(db, target);
    requireValue(file, 404, 'NOT_FOUND');
    requireValue(['ready','deleting'].includes(file.state), 409, 'UPLOAD_STATE');
    await updateFile(db, file, file.state, { state: 'deleting' });
    return ok({ scheduled: true });
  }
  if (resource === 'events') {
    const event = await getEvent(db, target);
    requireValue(event && !event.deleting, 404, 'NOT_FOUND');
    if (action === 'files' && read) {
      const files = await db(table('files'), { event_id: eq(target), order: 'id.asc', limit: 500 });
      const films = await db(table('films'), { event_id: eq(target), select: 'id,title', limit: 500 });
      const titles = new Map(films.map(f => [f.id, f.title]));
      return ok(files.map(file => ({ ...publicFile(file), state: file.state, title: titles.get(file.film_id) || file.name })));
    }
    if (action === 'links' && read) {
      const rows = await db(table('links'), { event_id: eq(target), select: 'id,expires_at,revoked_at,pin_hash', order: 'expires_at.desc', limit: 500 });
      return ok(rows.map(({ id, expires_at, revoked_at, pin_hash }) => ({ id, expires_at, revoked_at, require_pin: Boolean(pin_hash) })));
    }
    if (action === 'links' && method === 'POST') {
      const data = await body(request);
      const expires = data.expiresAt ? date(data.expiresAt) : event.expires_at;
      requireValue(live(expires) && Date.parse(expires) <= Date.parse(event.expires_at));
      requireValue(data.pin === undefined || typeof data.pin === 'string' && /^\d{6,12}$/.test(data.pin));
      requireValue(data.require_pin !== true || typeof data.pin === 'string');
      if (data.pin) requireValue(env.PIN_PEPPER?.trim(), 503, 'SERVICE_UNAVAILABLE');
      const link = crypto.randomUUID();
      const secret = random();
      await db(table('links'), {}, 'POST', { id: link, event_id: target, expires_at: expires,
        token_hash: await digest(secret), pin_hash: data.pin ? hex(await hmac(env.PIN_PEPPER, link + ':' + data.pin)) : null });
      await audit(db, target, 'link_created');
      return ok({ id: link, token: secret, expiresAt: expires, require_pin: Boolean(data.pin) });
    }
    if (!action && ['PATCH','DELETE'].includes(method)) {
      requireValue(role === 'owner', 403, 'OWNER_REQUIRED');
      const changes = { deleting: true };
      if (method === 'PATCH') {
        const data = await body(request);
        delete changes.deleting;
        if (data.title !== undefined) changes.title = label(data.title);
        if (data.expiresAt !== undefined) Object.assign(changes, { expires_at: date(data.expiresAt), warned_at: null });
        requireValue(Object.keys(changes).length > 0);
      }
      const updated = one(await db(table('events'), {
        id: eq(target), deleting: 'eq.false', expires_at: eq(event.expires_at),
      }, 'PATCH', changes));
      requireValue(updated, 409, 'EVENT_CHANGED');
      await audit(db, target, method === 'DELETE' ? 'deletion_scheduled' : 'event_updated');
      return ok(updated);
    }
  }
  throw new ApiError(404, 'NOT_FOUND');
}

async function dispatch(request, env) {
  const url = new URL(request.url);
  requireValue(url.pathname.startsWith(base + '/'), 404, 'NOT_FOUND');
  requireValue(url.protocol === 'https:', 400, 'HTTPS_REQUIRED');
  const origin = request.headers.get('Origin');
  requireValue(!origin || origin === url.origin, 403, 'ORIGIN_DENIED');
  requireValue(request.headers.get('Sec-Fetch-Site') !== 'cross-site', 403, 'ORIGIN_DENIED');
  const path = url.pathname.slice(base.length + 1).split('/');
  requireValue(path.every(x => x.length > 0 && x.length <= 200) && path.length <= 5, 404, 'NOT_FOUND');
  const db = database(env);
  if (env.REQUEST_LIMITER) {
    const source = request.headers.get('CF-Connecting-IP') || 'local';
    const result = await env.REQUEST_LIMITER.limit({ key: source });
    requireValue(result.success, 429, 'RATE_LIMITED');
  }
  if (path[0] === 'admin') return admin(request, db, env, url, path.slice(1));
  if (request.method === 'POST' && path.length === 2 && path[0] === 'access' && ['exchange','verify-pin'].includes(path[1])) {
    return access(request, url, path[1], db, env);
  }
  requireValue(request.method === 'GET', 404, 'NOT_FOUND');
  const { event, verified, link } = await getSession(request, db, path.join('/') === 'session');
  if (path.join('/') === 'session') return ok(verified ? { pinRequired: false, eventId: event.id } : { pinRequired: true });
  if (path.join('/') === 'gallery') {
    const files = await db(table('files'), { event_id: eq(event.id), state: 'eq.ready', order: 'id.asc', limit: 500 });
    const films = await db(table('films'), { event_id: eq(event.id), select: 'id,title', limit: 500 });
    const publishedFilms = new Set(files.map(file => file.film_id));
    return ok({ event: { id: event.id, title: event.title, expiresAt: new Date(Math.min(Date.parse(event.expires_at), Date.parse(link.expires_at))).toISOString() },
      films: films.filter(film => publishedFilms.has(film.id)), files: files.map(publicFile),
      archive: {enabled: archiveEligible(files.filter(f=>f.kind==='original')), size_bytes: files.filter(f=>f.kind==='original').reduce((sum,f)=>sum+Number(f.bytes),0), file_count: files.filter(f=>f.kind==='original').length} });
  }
  if (path.join('/') === 'archive') {
    const files = await db(table('files'), {event_id:eq(event.id),state:'eq.ready',kind:'eq.original',order:'id.asc',limit:21});
    requireValue(files.length>0,404,'NOT_FOUND');
    requireValue(archiveEligible(files),413,'ARCHIVE_TOO_LARGE');
    const entries=[];
    for(const file of files){
      requireValue(file.event_id===event.id&&file.state==='ready'&&file.kind==='original',404,'NOT_FOUND');
      const object=await env.MEDIA.get(file.object_key);
      requireValue(object&&Number(object.size)===Number(file.bytes),503,'SERVICE_UNAVAILABLE');
      const data=new Uint8Array(await object.arrayBuffer());
      requireValue(data.length===Number(file.bytes),503,'SERVICE_UNAVAILABLE');
      entries.push({name:file.name,data});
    }
    await getSession(request,db);
    await audit(db,event.id,'archive_downloaded');
    const zip=createZip(entries);
    return new Response(zip,{headers:{...headers,'Content-Type':'application/zip','Content-Disposition':'attachment; filename="stoski-filmes.zip"','Content-Length':String(zip.length)}});
  }
  if (path.length === 3 && path[0] === 'files' && ['play','download'].includes(path[2])) {
    return streamFile(request, db, env, event.id, id(path[1]), path[2]);
  }
  throw new ApiError(404, 'NOT_FOUND');
}

async function cleanup(env) {
  const db = database(env);
  await db(rpc('claim_expired'), {}, 'POST', {});
  const files = await db(rpc('cleanup_files'), {}, 'POST', {});
  let failed = false;
  for (const file of files) {
    try { await purgeFile(db, env, file); }
    catch { failed = true; }
  }
  await db(rpc('cleanup_metadata'), {}, 'POST', {});
  if (env.WARNING_WEBHOOK_URL && env.WARNING_WEBHOOK_TOKEN) {
    const events = await db(rpc('warnings'), {}, 'POST', {});
    for (const event of events) {
      const res = await fetch(env.WARNING_WEBHOOK_URL, {
        method: 'POST', redirect: 'error',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + env.WARNING_WEBHOOK_TOKEN,
          'Idempotency-Key': event.id + ':' + event.expires_at },
        body: JSON.stringify({ eventId: event.id, title: event.title, expiresAt: event.expires_at, email: event.email }),
      });
      if (!res.ok) continue;
      await db(table('events'), { id: eq(event.id), expires_at: eq(event.expires_at), deleting: 'eq.false' },
        'PATCH', { warned_at: nowISO() });
    }
  }
  if (failed) throw new Error('Delivery cleanup will retry incomplete deletions');
}

export default {
  async fetch(request, env) {
    const path = new URL(request.url).pathname;
    if (env.ASSETS && !path.startsWith(base + '/') && path !== base) {
      if (path.startsWith('/delivery')) {
        const asset = await env.ASSETS.fetch(request);
        const privateHeaders = new Headers(asset.headers);
        privateHeaders.set('Referrer-Policy', 'no-referrer');
        privateHeaders.set('Cache-Control', 'private, no-store');
        return new Response(asset.body, { status: asset.status, headers: privateHeaders });
      }
      return env.ASSETS.fetch(request);
    }
    try { return await dispatch(request, env); }
    catch (cause) {
      const error = cause instanceof ApiError ? cause : new ApiError(503, 'SERVICE_UNAVAILABLE');
      // Structured security events: no credentials, request bodies, raw URLs, IPs or personal data.
      if ([401,403,429].includes(error.status)) console.warn(JSON.stringify({event:'delivery_security_rejection',area:path.startsWith(base+'/admin')?'admin':'client',status:error.status,code:error.code,at:new Date().toISOString()}));
      return Response.json({ error: { code: error.code, message: error.message } }, { status: error.status, headers });
    }
  },
  async scheduled(_event, env) { await cleanup(env); },
};
