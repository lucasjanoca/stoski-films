// Regras de validação de upload (executadas no navegador apenas para orientar o usuário;
// o backend deve repetir todas as verificações).
import { formatBytes } from '../core/format.js';
import { STORAGE_ALERTS } from './config.js';

export const MAX_FILE_BYTES = 50_000_000_000; // 50 GB
export const WEB_RECOMMENDED_MAX = 15 * 1024 ** 3;

export const ALLOWED = {
  original: ['mp4', 'mov', 'm4v', 'mxf', 'mkv', 'webm'],
  web: ['mp4', 'm4v', 'webm']
};

const MIME_BY_EXT = { mp4: 'video/mp4', m4v: 'video/x-m4v', mov: 'video/quicktime', mxf: 'application/mxf', mkv: 'video/x-matroska' };

export function extensionOf(name = '') {
  const match = /\.([a-z0-9]{1,8})$/i.exec(name);
  return match ? match[1].toLowerCase() : '';
}

export function contentTypeFor(file) {
  const ext = extensionOf(file.name);
  return ({mp4:'video/mp4',m4v:'video/mp4',mov:'video/quicktime',webm:'video/webm'})[ext] || 'application/octet-stream';
}

export function suggestKind(file) {
  const name = (file.name || '').toLowerCase();
  if (/(^|[\s._-])(web|proxy|stream|online|1080p?|720p?|h264)([\s._-]|$)/.test(name)) return 'web';
  return 'original';
}

export function suggestTitle(name = '') {
  const base = name.replace(/\.[^.]+$/, '')
    .replace(/[_.-]+/g, ' ')
    .replace(/\b(web|proxy|stream|online|original|master|final|h264|h265|hevc|prores|4k|uhd|1080p?|720p?|v\d+)\b/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return base ? base.charAt(0).toUpperCase() + base.slice(1) : 'Filme';
}

/**
 * @returns {{ ok: boolean, errors: string[], warnings: string[] }}
 */
export function validateUpload(file, kind, storage = null, reservedBytes = 0) {
  const errors = [];
  const warnings = [];
  const size = Number(file?.size) || 0;
  const ext = extensionOf(file?.name);

  if (!size) errors.push('O arquivo está vazio.');
  if (size > MAX_FILE_BYTES) errors.push(`O arquivo tem ${formatBytes(size)}; o limite por arquivo é ${formatBytes(MAX_FILE_BYTES, 0)}.`);
  if (!ALLOWED[kind]) errors.push('Escolha se o arquivo é o original ou a versão web.');
  else if (!ALLOWED[kind].includes(ext)) {
    errors.push(kind === 'web'
      ? 'A versão web precisa ser MP4 (H.264) para tocar em todos os navegadores e celulares.'
      : `Formato .${ext || '?'} não aceito. Use ${ALLOWED.original.map(e => '.' + e).join(', ')}.`);
  }
  if (kind === 'web' && size > WEB_RECOMMENDED_MAX) {
    warnings.push(`Versão web com ${formatBytes(size)} pode travar em celulares. Recomendado: H.264 1080p, cerca de 8 Mbps.`);
  }

  if (storage && Number.isFinite(Number(storage.limitBytes ?? storage.quota_bytes))) {
    const quota = Number(storage.limitBytes ?? storage.quota_bytes);
    const used = (Number(storage.committedBytes ?? storage.used_bytes) || 0) + (Number(storage.reservedBytes ?? storage.reserved_bytes) || 0) + reservedBytes;
    const free = quota - used;
    if (size > free) errors.push(`Espaço insuficiente: restam ${formatBytes(Math.max(free, 0))} de ${formatBytes(quota)}.`);
    else if ((used + size) / quota >= STORAGE_ALERTS.warn) {
      warnings.push(`Após este envio, o armazenamento ficará em ${Math.round(((used + size) / quota) * 100)}% da cota.`);
    }
  }
  return { ok: errors.length === 0, errors, warnings };
}

export function fingerprint(file) {
  return [file.name, file.size, file.lastModified].join(':');
}
