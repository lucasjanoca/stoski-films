// Cliente HTTP do contrato /api/delivery/v1.
// Sucesso: { data: ... }  ·  Erro: { error: { code, message } }
// Nunca guarda tokens: a área do cliente usa cookie HttpOnly emitido pelo backend
// e a área administrativa recebe o JWT do Supabase a cada chamada (getToken).

import { toServer, fromServer, errorCode } from './contract.js?v=20261217-homologado';

export const API_BASE = '/api/delivery/v1';

export class ApiError extends Error {
  constructor(code, message, status = 0, details = null) {
    super(message || code);
    this.name = 'ApiError';
    this.code = code || 'unknown_error';
    this.status = status;
    this.details = details;
  }
}

const DEFAULT_TIMEOUT = 25000;

function statusFallbackCode(status) {
  if (status === 401) return 'unauthorized';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'not_found';
  if (status === 409) return 'conflict';
  if (status === 410) return 'gone';
  if (status === 413) return 'payload_too_large';
  if (status === 429) return 'rate_limited';
  if (status >= 500) return 'server_error';
  return 'unknown_error';
}

/**
 * Cria um cliente da API.
 * @param {object} options
 * @param {() => Promise<string|null>} [options.getToken] JWT do administrador (Supabase).
 * @param {(error: ApiError) => Promise<boolean>} [options.onUnauthorized] tenta renovar a sessão; true repete a chamada.
 * @param {(method, path, body) => Promise<any>} [options.transport] substitui fetch (somente demonstração).
 */
export function createApi({ getToken, onUnauthorized, transport } = {}) {
  async function request(method, path, { body, signal, timeout = DEFAULT_TIMEOUT, retried = false } = {}) {
    if (signal?.aborted) throw new ApiError('aborted', 'Operação cancelada.');
    if (transport) return transport(method, path, body);
    const originalPath = path;
    ({ path, body } = toServer(method, path, body));

    const headers = { Accept: 'application/json' };
    if (body !== undefined) headers['Content-Type'] = 'application/json';
    if (getToken) {
      const token = await getToken();
      if (token) headers.Authorization = 'Bearer ' + token;
    }

    if (signal?.aborted) throw new ApiError('aborted', 'Operação cancelada.');
    const controller = new AbortController();
    const abort = () => controller.abort(signal.reason);
    signal?.addEventListener('abort', abort, { once: true });
    const timer = setTimeout(() => controller.abort(new DOMException('timeout', 'TimeoutError')), timeout);
    let response, payload = null;
    try {
      response = await fetch(API_BASE + path, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
        credentials: 'same-origin',
        cache: 'no-store',
        redirect: 'error',
        signal: controller.signal
      });
      const type = response.headers.get('Content-Type') || '';
      if (response.status !== 204 && type.includes('application/json')) {
        try { payload = await response.json(); }
        catch (error) { if (controller.signal.aborted || !(error instanceof SyntaxError)) throw error; }
      }
    } catch (error) {
      if (signal?.aborted) throw new ApiError('aborted', 'Operação cancelada.');
      if (error?.name === 'TimeoutError' || controller.signal.reason?.name === 'TimeoutError') {
        throw new ApiError('timeout', 'O servidor demorou para responder.');
      }
      throw new ApiError('network_error', 'Sem conexão com o servidor.');
    } finally {
      clearTimeout(timer);
      signal?.removeEventListener('abort', abort);
    }

    if (!response.ok) {
      const err = payload?.error || {};
      const apiError = new ApiError(
        errorCode(response.status, err.code) || statusFallbackCode(response.status),
        err.message || '',
        response.status,
        err.details || null
      );
      // O código deduzido do HTTP não confirma a ausência de uma reserva no Worker.
      apiError.serverCode = errorCode(response.status, err.code);
      if (response.status === 401 && onUnauthorized && !retried) {
        const again = await onUnauthorized(apiError);
        if (again) return request(method, originalPath, { body, signal, timeout, retried: true });
      }
      throw apiError;
    }

    if (payload && Object.prototype.hasOwnProperty.call(payload, 'data')) return fromServer(method, originalPath, payload.data);
    if (response.status === 204) return null;
    throw new ApiError('invalid_response', 'Resposta inesperada do servidor.', response.status);
  }

  return {
    request,
    get: (path, opts) => request('GET', path, opts),
    post: (path, body, opts) => request('POST', path, { ...opts, body: body ?? {} }),
    patch: (path, body, opts) => request('PATCH', path, { ...opts, body }),
    del: (path, opts) => request('DELETE', path, opts)
  };
}

/** URL relativa para recursos servidos por streaming (sem fetch, usados em <video> e <a download>). */
export function fileUrl(fileId, action) {
  return API_BASE + '/files/' + encodeURIComponent(fileId) + '/' + action;
}

export const ARCHIVE_URL = API_BASE + '/archive';
