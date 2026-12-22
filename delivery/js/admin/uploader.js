// Upload multipart retomável direto para o R2 via URLs pré-assinadas.
// Fluxo do contrato:
//   POST /admin/uploads/init           → { upload_id, part_size_bytes, part_count }
//   GET  /admin/uploads/:id            → { status, part_size_bytes, uploaded_parts: [{ part_number, etag, size_bytes }] }
//   POST /admin/uploads/:id/parts      → { parts: [{ part_number, url }] }
//   PUT  <url pré-assinada>            → cabeçalho ETag (CORS do R2 precisa expor ETag)
//   POST /admin/uploads/:id/complete   → arquivo criado
//   POST /admin/uploads/:id/abort
// Os bytes nunca passam pelo Worker. Nenhuma URL pré-assinada é persistida.

import { blobMd5Base64 } from './md5.js?v=20261217-homologado';
import { UPLOAD, FEATURES } from './config.js?v=20261221-retomada';
import { contentTypeFor, fingerprint } from './upload-rules.js?v=20261221-retomada';

const STORE_KEY = 'stoski_delivery_uploads_v1';

/* ---------- Registro local de uploads interrompidos (sem segredos) ---------- */

export const pendingStore = {
  all() {
    try {
      const list = JSON.parse(localStorage.getItem(STORE_KEY) || '[]');
      const limit = Date.now() - UPLOAD.pendingTtlDays * 86400000;
      return Array.isArray(list) ? list.filter(item => item && item.uploadId && item.createdAt > limit) : [];
    } catch (_) { return []; }
  },
  forEvent(eventId) { return this.all().filter(item => item.eventId === String(eventId)); },
  save(entry) {
    const list = this.all().filter(item => item.uploadId !== entry.uploadId);
    list.push(entry);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (_) { /* armazenamento cheio/bloqueado: segue sem retomada após recarregar */ }
  },
  remove(uploadId) {
    const list = this.all().filter(item => item.uploadId !== uploadId);
    try { localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (_) {}
  }
};

// Uma falha de rede não confirma que a reserva e as partes foram descartadas.
export async function discardUpload(api, uploadId) {
  const path = '/admin/uploads/' + encodeURIComponent(uploadId);
  try {
    const result = await api.post(path + '/abort', {});
    if (result?.aborted === false) return false;
  } catch (error) {
    if (error.status === 409 && error.serverCode === 'upload_state') {
      // A aba pode ter fechado após a conclusão. Confirmar sem apagar o arquivo pronto.
      const upload = await api.get(path).catch(() => null);
      if (upload?.status !== 'ready' || (upload.upload_id != null && String(upload.upload_id) !== String(uploadId))) return false;
    } else if (error.status !== 404 || error.serverCode !== 'not_found') return false;
  }
  pendingStore.remove(uploadId);
  return true;
}

/* ---------- PUT de uma parte com progresso (XHR, pois fetch não expõe progresso de envio) ---------- */

export class PartError extends Error {
  constructor(code, status = 0) { super(code); this.code = code; this.status = status; }
}

export function xhrPut(url, blob, { onProgress, signal, headers = {}, idleMs = 120000 } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    for (const [name, value] of Object.entries(headers)) xhr.setRequestHeader(name, value);
    // Prazo de inatividade por parte, sem limite de duração para envios que avançam.
    let timer;
    const watch = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        reject(new PartError('timeout'));
        xhr.abort();
      }, idleMs);
    };
    const abort = () => xhr.abort();
    xhr.onloadend = () => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    };
    xhr.upload.onprogress = e => {
      watch();
      if (e.lengthComputable) onProgress?.(e.loaded);
    };
    xhr.onload = () => {
      if (xhr.status >= 200 && xhr.status < 300) {
        const etag = xhr.getResponseHeader('ETag');
        if (!etag) return reject(new PartError('etag_not_exposed', xhr.status));
        resolve({ etag });
      } else if (xhr.status === 403 || xhr.status === 401) {
        reject(new PartError('url_expired', xhr.status));
      } else {
        reject(new PartError(xhr.status >= 500 ? 'server_error' : 'http_error', xhr.status));
      }
    };
    xhr.onerror = () => reject(new PartError('network_error'));
    xhr.ontimeout = () => reject(new PartError('network_error'));
    xhr.onabort = () => reject(new PartError('aborted'));
    if (signal) {
      // abort() antes de send() não dispara onabort: sem rejeitar aqui a promessa ficaria pendente para sempre.
      if (signal.aborted) { xhr.abort(); return reject(new PartError('aborted')); }
      signal.addEventListener('abort', abort, { once: true });
    }
    xhr.send(blob);
    watch();
  });
}

// Falhas passageiras: o envio espera a conexão voltar em vez de exigir um clique.
const TRANSIENT = new Set(['network_error', 'timeout', 'server_error', 'rate_limited', 'service_unavailable', 'database_unavailable']);

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ---------- Upload ---------- */

/**
 * Eventos (CustomEvent 'change'): detail = snapshot().
 * Estados: idle · checking · uploading · paused · offline · completing · completed · canceling · cancel_failed · canceled · error
 */
export class MultipartUpload extends EventTarget {
  constructor({ api, file, eventId, kind, title, filmId = null, resume = null, putPart = xhrPut, concurrency = UPLOAD.concurrency }) {
    super();
    this.api = api;
    this.file = file;
    this.eventId = String(eventId);
    this.kind = kind;
    this.title = title;
    this.filmId = filmId;
    this.putPart = putPart;
    this.concurrency = concurrency;
    this.uploadId = resume?.uploadId || null;
    this.partSize = resume?.partSize || 0;
    this.partCount = 0;
    this.done = new Map();        // part_number → { etag, size }
    this.inflight = new Map();    // part_number → { loaded, controller }
    this.urls = new Map();        // part_number → url (memória apenas)
    this.state = 'idle';
    this.error = null;
    this.result = null;
    this.crc32 = null;
    this._samples = [];
    this._runSeq = 0;             // muda a cada retomada; tarefas de uma execução antiga param sozinhas
    this._retryTimer = null;
    this._onOnline = () => { if (this.state === 'offline') this.resume(); };
    window.addEventListener('online', this._onOnline);
  }

  get uploadedBytes() {
    let total = 0;
    for (const part of this.done.values()) total += part.size;
    for (const part of this.inflight.values()) total += part.loaded;
    return total;
  }

  snapshot() {
    const bytes = this.uploadedBytes;
    const speed = this._speed();
    return {
      state: this.state, error: this.error, bytes, total: this.file.size,
      ratio: this.file.size ? bytes / this.file.size : 0,
      speed, eta: speed > 0 ? (this.file.size - bytes) / speed : NaN,
      partsDone: this.done.size, partCount: this.partCount, result: this.result
    };
  }

  _emit() {
    const now = performance.now();
    this._samples.push([now, this.uploadedBytes]);
    while (this._samples.length > 2 && now - this._samples[0][0] > 8000) this._samples.shift();
    this.dispatchEvent(new CustomEvent('change', { detail: this.snapshot() }));
  }

  _speed() {
    if (this._samples.length < 2 || this.state !== 'uploading') return 0;
    const [t0, b0] = this._samples[0];
    const [t1, b1] = this._samples[this._samples.length - 1];
    return t1 - t0 > 500 ? ((b1 - b0) / (t1 - t0)) * 1000 : 0;
  }

  _set(state, error = null) {
    this.state = state;
    this.error = error;
    this._emit();
  }

  async start() {
    if (!['idle', 'paused', 'offline', 'error'].includes(this.state)) return;
    this._set('checking');
    try {
      if (this.uploadId) {
        const status = await this.api.get('/admin/uploads/' + encodeURIComponent(this.uploadId));
        if (this.state !== 'checking') return;
        if (status.status && status.status !== 'in_progress') throw Object.assign(new Error('upload_closed'), { code: 'upload_closed' });
        this.partSize = Number(status.part_size_bytes) || this.partSize;
        await this._loadServerParts(status);
        if (this.state !== 'checking') return;
      } else {
        this._initializing = this.api.post('/admin/uploads/init', {
          event_id: this.eventId,
          filename: this.file.name,
          size_bytes: this.file.size,
          content_type: contentTypeFor(this.file),
          kind: this.kind,
          title: this.title,
          film_id: this.filmId || undefined,
          last_modified: this.file.lastModified || undefined
        });
        const init = await this._initializing;
        if (!init?.upload_id) throw new PartError('invalid_response');
        this.uploadId = String(init.upload_id);
        this.partSize = Number(init.part_size_bytes);
      }
      if (!Number.isSafeInteger(this.partSize) || this.partSize < 5 * 1024 * 1024) throw Object.assign(new Error('invalid_part_size'), { code: 'invalid_part_size' });
      this.partCount = Math.ceil(this.file.size / this.partSize);
      pendingStore.save({
        uploadId: this.uploadId, eventId: this.eventId, kind: this.kind, title: this.title, filmId: this.filmId,
        name: this.file.name, size: this.file.size, fingerprint: fingerprint(this.file), partSize: this.partSize, createdAt: Date.now()
      });
      if (this.state !== 'checking') return; // cancel() aguardou o identificador da reserva
      if (FEATURES.sendCrc32 && !this.crc32) this._computeCrc();
      await this._run();
    } catch (error) {
      if (!['checking', 'uploading', 'completing'].includes(this.state)) return;
      this._fail(error);
    }
  }

  /** O servidor lista as partes em páginas (100 por vez); sem percorrer todas, a retomada reenviaria o restante. */
  async _loadServerParts(first) {
    let page = first;
    let marker = 0;
    const total = this.partSize ? Math.ceil(this.file.size / this.partSize) : 0;
    while (page) {
      const parts = page.uploaded_parts || [];
      for (const part of parts) {
        const n = Number(part.part_number);
        const size = Number(part.size_bytes);
        // Nunca concluir usando uma parte sem confirmação íntegra do servidor.
        if (Number.isInteger(n) && n >= 1 && n <= total && size === this._partLength(n)
            && typeof part.etag === 'string' && part.etag.trim()) {
          this.done.set(n, { etag: part.etag, size });
        }
      }
      const next = Number(page.nextAfter) || 0;
      if (!parts.length || next <= marker || this.done.size >= total || this.state !== 'checking') return;
      marker = next;
      page = await this.api.get('/admin/uploads/' + encodeURIComponent(this.uploadId) + '?after=' + marker);
    }
  }

  _partLength(n) {
    const start = (n - 1) * this.partSize;
    return Math.min(this.partSize, this.file.size - start);
  }

  async _run() {
    clearTimeout(this._retryTimer);
    const run = ++this._runSeq;
    this.urls.clear(); // endereços guardados podem ter expirado durante a pausa
    const active = () => this.state === 'uploading' && run === this._runSeq;
    this._set('uploading');
    const queue = [];
    for (let n = 1; n <= this.partCount; n++) if (!this.done.has(n)) queue.push(n);

    const worker = async () => {
      while (active() && queue.length) {
        const n = queue.shift();
        try {
          await this._uploadPart(n, active);
        } catch (error) {
          if (!active()) return;
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length || 1) }, worker));
    if (!active()) return;
    if (this.done.size !== this.partCount) return;
    await this._complete();
  }

  async _url(n, blob) {
    if (this.urls.has(n)) return this.urls.get(n);
    // O servidor assina cada parte com o Content-MD5 dela; a URL vale por 5 minutos.
    const md5 = await blobMd5Base64(blob);
    const data = await this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/parts', { partNumber: n, md5, part_numbers: [n] });
    let entry = null;
    if (data?.url) entry = { url: data.url, headers: data.headers || { 'Content-MD5': md5 } };
    else {
      const part = (data?.parts || []).find(p => Number(p.part_number ?? p.partNumber) === n);
      if (part) entry = { url: part.url, headers: part.headers || {} };
    }
    if (!entry?.url) throw Object.assign(new Error('missing_part_url'), { code: 'missing_part_url' });
    this.urls.set(n, entry);
    return entry;
  }

  async _uploadPart(n, active) {
    const start = (n - 1) * this.partSize;
    const blob = this.file.slice(start, start + this._partLength(n));
    let attempt = 0;
    let refreshedUrl = false;
    while (active()) {
      const controller = new AbortController();
      this.inflight.set(n, { loaded: 0, controller });
      try {
        const { url, headers } = await this._url(n, blob);
        if (!active()) throw new PartError('aborted');
        const { etag } = await this.putPart(url, blob, {
          headers,
          signal: controller.signal,
          onProgress: loaded => { const entry = this.inflight.get(n); if (entry) { entry.loaded = loaded; this._throttledEmit(); } }
        });
        if (!active() || this.inflight.get(n)?.controller !== controller) return;
        this.inflight.delete(n);
        this.done.set(n, { etag, size: blob.size });
        this.urls.delete(n);
        this._emit();
        return;
      } catch (error) {
        if (this.inflight.get(n)?.controller === controller) this.inflight.delete(n);
        if (!active() || error.code === 'aborted') throw error;
        if (error.code === 'url_expired' && !refreshedUrl) { this.urls.delete(n); refreshedUrl = true; continue; }
        if (error.code === 'etag_not_exposed') throw error;
        if (error.code === 'network_error' && navigator.onLine === false) { this._goOffline(); throw error; }
        attempt++;
        const transient = TRANSIENT.has(error.code);
        // Internet caída com o Wi-Fi ligado não muda navigator.onLine: aguarda e tenta de novo sozinho.
        if (attempt >= UPLOAD.maxAttempts && transient) { this._goOffline(); throw error; }
        if (attempt >= UPLOAD.maxAttempts || (!transient && error.status && error.status < 500 && error.code !== 'url_expired')) throw error;
        this.urls.delete(n);
        await wait(Math.min(1000 * 2 ** (attempt - 1), 16000));
      }
    }
  }

  _goOffline() {
    this.state = 'offline';
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    clearTimeout(this._retryTimer);
    this._retryTimer = setTimeout(() => { if (this.state === 'offline') this.resume(); }, UPLOAD.offlineRetryMs);
    this._emit();
  }

  _throttledEmit() {
    const now = performance.now();
    if (now - (this._lastEmit || 0) > 250) { this._lastEmit = now; this._emit(); }
  }

  async _complete() {
    this._set('completing');
    if (FEATURES.sendCrc32) await this._crcReady;
    const parts = [...this.done.entries()].sort((a, b) => a[0] - b[0]).map(([part_number, p]) => ({ part_number, etag: p.etag }));
    const body = { parts };
    if (FEATURES.sendCrc32 && this.crc32) body.checksum_crc32 = this.crc32;
    // Unir milhares de partes pode demorar; a rota é idempotente, então repetir é seguro.
    for (let attempt = 1; ; attempt++) {
      try {
        this.result = await this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/complete', body, { timeout: UPLOAD.completeTimeoutMs });
        break;
      } catch (error) {
        if (this.state !== 'completing' || attempt >= 4 || !(TRANSIENT.has(error.code) || error.code === 'parts_not_complete')) throw error;
        await wait(3000 * attempt);
      }
    }
    pendingStore.remove(this.uploadId);
    this._cleanup();
    this._set('completed');
  }

  _computeCrc() {
    this._crcReady = new Promise(resolve => {
      try {
        const worker = new Worker(new URL('./crc32-worker.js', import.meta.url));
        worker.onmessage = ({ data }) => {
          if (data.type === 'done') { this.crc32 = data.crc32; worker.terminate(); resolve(); }
          if (data.type === 'error') { worker.terminate(); resolve(); }
        };
        worker.postMessage({ file: this.file });
      } catch (_) { resolve(); }
    });
  }

  pause() {
    if (this.state !== 'uploading' && this.state !== 'offline') return;
    clearTimeout(this._retryTimer);
    this.state = 'paused';
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this._emit();
  }

  resume() {
    if (!['paused', 'offline', 'error'].includes(this.state)) return;
    if (this.uploadId && this.partCount) {
      this.error = null;
      this._run().catch(error => { if (['uploading', 'completing'].includes(this.state)) this._fail(error); });
    } else {
      this.start();
    }
  }

  async cancel() {
    if (['completed', 'canceled', 'completing', 'canceling'].includes(this.state)) return false;
    this.state = 'canceling';
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this._emit();
    this._cleanup();
    if (!this.uploadId && this._initializing) await this._initializing.catch(() => {});
    if (this.uploadId && !await discardUpload(this.api, this.uploadId)) {
      this._set('cancel_failed', 'cancel_failed');
      return false;
    }
    this._set('canceled');
    return true;
  }

  _fail(error) {
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    if (this.state === 'offline') return this._emit();
    this._set('error', error?.code || error?.message || 'upload_failed');
  }

  _cleanup() {
    window.removeEventListener('online', this._onOnline);
    clearTimeout(this._retryTimer);
    this.urls.clear();
  }
}

export const UPLOAD_ERRORS = {
  cancel_failed: 'O servidor não confirmou o cancelamento. Confira a conexão e tente cancelar novamente.',
  etag_not_exposed: 'O armazenamento não expôs o cabeçalho ETag (configuração CORS do R2). Avise o suporte técnico.',
  upload_closed: 'Este envio já foi finalizado ou cancelado no servidor. Inicie um novo envio.',
  invalid_response: 'O servidor não confirmou o início do envio. Tente novamente.',
  invalid_part_size: 'O servidor retornou um tamanho de parte inválido.',
  missing_part_url: 'O servidor não forneceu o endereço de envio de uma parte.',
  network_error: 'Conexão perdida. O envio pode ser retomado.',
  parts_not_complete: 'O armazenamento ainda não confirmou todas as partes. Retome para conferir novamente.',
  server_error: 'O armazenamento recusou temporariamente o envio. Tente retomar.',
  http_error: 'O armazenamento recusou a parte enviada.',
  url_expired: 'O endereço de envio expirou. Retome para gerar um novo.',
  storage_quota_exceeded: 'Cota de armazenamento atingida.',
  conflict: 'Este filme já tem um arquivo deste tipo. Cancele e envie como "Novo filme".',
  payload_too_large: 'Arquivo acima do limite permitido.',
  unauthorized: 'Sua sessão expirou. Entre novamente e retome o envio.',
  forbidden: 'Sua conta não tem permissão para enviar arquivos.'
};
