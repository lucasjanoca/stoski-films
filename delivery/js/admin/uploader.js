// Upload multipart retomável direto para o R2 via URLs pré-assinadas.
// Fluxo do contrato:
//   POST /admin/uploads/init           → { upload_id, part_size_bytes, part_count }
//   GET  /admin/uploads/:id            → { status, part_size_bytes, uploaded_parts: [{ part_number, etag, size_bytes }] }
//   POST /admin/uploads/:id/parts      → { parts: [{ part_number, url }] }
//   PUT  <url pré-assinada>            → cabeçalho ETag (CORS do R2 precisa expor ETag)
//   POST /admin/uploads/:id/complete   → arquivo criado
//   POST /admin/uploads/:id/abort
// Os bytes nunca passam pelo Worker. Nenhuma URL pré-assinada é persistida.

import { UPLOAD, FEATURES } from './config.js';
import { contentTypeFor, fingerprint } from './upload-rules.js';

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

/* ---------- PUT de uma parte com progresso (XHR, pois fetch não expõe progresso de envio) ---------- */

export class PartError extends Error {
  constructor(code, status = 0) { super(code); this.code = code; this.status = status; }
}

export function xhrPut(url, blob, { onProgress, signal } = {}) {
  return new Promise((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('PUT', url, true);
    xhr.upload.onprogress = e => { if (e.lengthComputable) onProgress?.(e.loaded); };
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
      if (signal.aborted) return xhr.abort();
      signal.addEventListener('abort', () => xhr.abort(), { once: true });
    }
    xhr.send(blob);
  });
}

const wait = ms => new Promise(resolve => setTimeout(resolve, ms));

/* ---------- Upload ---------- */

/**
 * Eventos (CustomEvent 'change'): detail = snapshot().
 * Estados: idle · checking · uploading · paused · offline · completing · completed · canceled · error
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
    if (['uploading', 'checking', 'completing', 'completed'].includes(this.state)) return;
    this._set('checking');
    try {
      if (this.uploadId) {
        const status = await this.api.get('/admin/uploads/' + encodeURIComponent(this.uploadId));
        if (status.status && status.status !== 'in_progress') throw Object.assign(new Error('upload_closed'), { code: 'upload_closed' });
        this.partSize = Number(status.part_size_bytes) || this.partSize;
        for (const part of status.uploaded_parts || []) {
          this.done.set(Number(part.part_number), { etag: part.etag, size: Number(part.size_bytes) || this._partLength(Number(part.part_number)) });
        }
      } else {
        const init = await this.api.post('/admin/uploads/init', {
          event_id: this.eventId,
          filename: this.file.name,
          size_bytes: this.file.size,
          content_type: contentTypeFor(this.file),
          kind: this.kind,
          title: this.title,
          film_id: this.filmId || undefined,
          last_modified: this.file.lastModified || undefined
        });
        this.uploadId = String(init.upload_id);
        this.partSize = Number(init.part_size_bytes);
      }
      if (this.state === 'canceled') {
        await this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/abort', {}).catch(() => {});
        return;
      }
      if (!this.partSize || this.partSize < 5 * 1024 * 1024) throw Object.assign(new Error('invalid_part_size'), { code: 'invalid_part_size' });
      this.partCount = Math.ceil(this.file.size / this.partSize);
      pendingStore.save({
        uploadId: this.uploadId, eventId: this.eventId, kind: this.kind, title: this.title, filmId: this.filmId,
        name: this.file.name, size: this.file.size, fingerprint: fingerprint(this.file), partSize: this.partSize, createdAt: Date.now()
      });
      if (FEATURES.sendCrc32 && !this.crc32) this._computeCrc();
      await this._run();
    } catch (error) {
      if (this.state === 'canceled') return;
      this._fail(error);
    }
  }

  _partLength(n) {
    const start = (n - 1) * this.partSize;
    return Math.min(this.partSize, this.file.size - start);
  }

  async _run() {
    this._set('uploading');
    const queue = [];
    for (let n = 1; n <= this.partCount; n++) if (!this.done.has(n)) queue.push(n);

    const worker = async () => {
      while (this.state === 'uploading' && queue.length) {
        const n = queue.shift();
        try {
          await this._uploadPart(n);
        } catch (error) {
          if (this.state !== 'uploading') { queue.unshift(n); return; }
          throw error;
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.concurrency, queue.length || 1) }, worker));
    if (this.state !== 'uploading') return;
    if (this.done.size !== this.partCount) return;
    await this._complete();
  }

  async _url(n) {
    if (this.urls.has(n)) return this.urls.get(n);
    this._urlPending ||= new Map();
    // Partes paralelas compartilham o mesmo pedido de lote em andamento.
    if (this._urlPending.has(n)) {
      await this._urlPending.get(n).catch(() => {});
      if (this.urls.has(n)) return this.urls.get(n);
    }
    const wanted = [];
    for (let k = n; k <= this.partCount && wanted.length < UPLOAD.urlBatch; k++) {
      if (!this.done.has(k) && !this.urls.has(k) && !this._urlPending.has(k) && (k === n || !this.inflight.has(k))) wanted.push(k);
    }
    const request = this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/parts', { part_numbers: wanted })
      .then(data => { for (const part of data.parts || []) this.urls.set(Number(part.part_number), part.url); })
      .finally(() => { for (const k of wanted) this._urlPending.delete(k); });
    for (const k of wanted) this._urlPending.set(k, request);
    await request;
    if (!this.urls.has(n)) throw Object.assign(new Error('missing_part_url'), { code: 'missing_part_url' });
    return this.urls.get(n);
  }

  async _uploadPart(n) {
    const start = (n - 1) * this.partSize;
    const blob = this.file.slice(start, start + this._partLength(n));
    let attempt = 0;
    let refreshedUrl = false;
    while (this.state === 'uploading') {
      const controller = new AbortController();
      this.inflight.set(n, { loaded: 0, controller });
      try {
        const url = await this._url(n);
        const { etag } = await this.putPart(url, blob, {
          signal: controller.signal,
          onProgress: loaded => { const entry = this.inflight.get(n); if (entry) { entry.loaded = loaded; this._throttledEmit(); } }
        });
        this.inflight.delete(n);
        this.done.set(n, { etag, size: blob.size });
        this.urls.delete(n);
        this._emit();
        return;
      } catch (error) {
        this.inflight.delete(n);
        if (this.state !== 'uploading' || error.code === 'aborted') throw error;
        if (error.code === 'url_expired' && !refreshedUrl) { this.urls.delete(n); refreshedUrl = true; continue; }
        if (error.code === 'etag_not_exposed') throw error;
        if (error.code === 'network_error' && navigator.onLine === false) {
          this.state = 'offline';
          for (const { controller } of this.inflight.values()) controller.abort();
          this.inflight.clear();
          this._emit();
          throw error;
        }
        attempt++;
        if (attempt >= UPLOAD.maxAttempts || (error.status && error.status < 500 && error.code !== 'url_expired')) throw error;
        this.urls.delete(n);
        await wait(Math.min(1000 * 2 ** (attempt - 1), 16000));
      }
    }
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
    this.result = await this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/complete', body);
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
    this.state = 'paused';
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this._emit();
  }

  resume() {
    if (!['paused', 'offline', 'error'].includes(this.state)) return;
    if (this.uploadId && this.partCount) {
      this.error = null;
      this._run().catch(error => { if (this.state !== 'canceled' && this.state !== 'paused') this._fail(error); });
    } else {
      this.start();
    }
  }

  async cancel() {
    const previous = this.state;
    this.state = 'canceled';
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    this._emit();
    if (this.uploadId && previous !== 'completed') {
      try { await this.api.post('/admin/uploads/' + encodeURIComponent(this.uploadId) + '/abort', {}); } catch (_) { /* o ciclo de vida do R2 remove partes órfãs */ }
      pendingStore.remove(this.uploadId);
    }
    this._cleanup();
  }

  _fail(error) {
    for (const { controller } of this.inflight.values()) controller.abort();
    this.inflight.clear();
    if (this.state === 'offline') return this._emit();
    this._set('error', error?.code || error?.message || 'upload_failed');
  }

  _cleanup() {
    window.removeEventListener('online', this._onOnline);
    this.urls.clear();
  }
}

export const UPLOAD_ERRORS = {
  etag_not_exposed: 'O armazenamento não expôs o cabeçalho ETag (configuração CORS do R2). Avise o suporte técnico.',
  upload_closed: 'Este envio já foi finalizado ou cancelado no servidor. Inicie um novo envio.',
  invalid_part_size: 'O servidor retornou um tamanho de parte inválido.',
  missing_part_url: 'O servidor não forneceu o endereço de envio de uma parte.',
  network_error: 'Conexão perdida. O envio pode ser retomado.',
  server_error: 'O armazenamento recusou temporariamente o envio. Tente retomar.',
  http_error: 'O armazenamento recusou a parte enviada.',
  url_expired: 'O endereço de envio expirou. Retome para gerar um novo.',
  storage_quota_exceeded: 'Cota de armazenamento atingida.',
  payload_too_large: 'Arquivo acima do limite permitido.',
  unauthorized: 'Sua sessão expirou. Entre novamente e retome o envio.',
  forbidden: 'Sua conta não tem permissão para enviar arquivos.'
};
