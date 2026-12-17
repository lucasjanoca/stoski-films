// Formatação pt-BR. Tamanhos usam base 1024 com rótulo "GB" (igual ao Windows/Explorer),
// para que o valor exibido nunca pareça maior do que o espaço que o arquivo ocupa no disco do cliente.

const TZ = 'America/Sao_Paulo';
const UNITS = ['B', 'KB', 'MB', 'GB', 'TB'];

export function formatBytes(bytes, digits = 1) {
  const value = Number(bytes);
  if (!Number.isFinite(value) || value < 0) return '—';
  if (value < 1024) return value + ' B';
  let unit = 0;
  let n = value;
  while (n >= 1024 && unit < UNITS.length - 1) { n /= 1024; unit++; }
  const decimals = n >= 100 ? 0 : digits;
  return n.toLocaleString('pt-BR', { minimumFractionDigits: decimals, maximumFractionDigits: decimals }) + ' ' + UNITS[unit];
}

export function parseDate(value) {
  if (!value) return null;
  // Datas sem horário (YYYY-MM-DD) representam um dia no calendário local: fixamos meio-dia em São Paulo
  // para não "voltar" um dia ao converter de UTC.
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value) ? new Date(value + 'T12:00:00-03:00') : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

export function formatDate(value, opts = { day: 'numeric', month: 'long', year: 'numeric' }) {
  const date = parseDate(value);
  return date ? date.toLocaleDateString('pt-BR', { timeZone: TZ, ...opts }) : '—';
}

export function formatDateTime(value) {
  const date = parseDate(value);
  return date
    ? date.toLocaleString('pt-BR', { timeZone: TZ, day: '2-digit', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit' })
    : '—';
}

/** Data no formato do <input type="date"> (YYYY-MM-DD) no fuso de São Paulo. */
export function toDateInput(value) {
  const date = parseDate(value);
  if (!date) return '';
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const get = type => parts.find(p => p.type === type)?.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/** Converte YYYY-MM-DD para ISO no fim do dia em São Paulo (23:59:59, UTC-3). */
export function endOfDayIso(dateInput) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(dateInput || '')) return null;
  const date = new Date(dateInput + 'T23:59:59-03:00');
  return Number.isFinite(date.getTime()) && toDateInput(date) === dateInput ? date.toISOString() : null;
}

export function daysUntil(value, now = Date.now()) {
  const date = parseDate(value);
  if (!date) return null;
  return Math.ceil((date.getTime() - now) / 86400000);
}

export function formatDuration(seconds) {
  const s = Math.round(Number(seconds));
  if (!Number.isFinite(s) || s <= 0) return '';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h && m) return `${h}h ${String(m).padStart(2, '0')}min`;
  if (h) return `${h}h`;
  return `${Math.max(m, 1)}min`;
}

/** Timecode estilo claquete: 01:42:10 */
export function formatTimecode(seconds) {
  const s = Math.max(0, Math.round(Number(seconds) || 0));
  const h = Math.floor(s / 3600), m = Math.floor((s % 3600) / 60), r = s % 60;
  return [h, m, r].map(n => String(n).padStart(2, '0')).join(':');
}

export function formatEta(seconds) {
  if (!Number.isFinite(seconds) || seconds <= 0) return '';
  if (seconds < 60) return 'menos de 1 min';
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return h ? `${h} h ${String(m).padStart(2, '0')} min` : `${m} min`;
}

export function formatSpeed(bytesPerSecond) {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return '';
  const mbps = (bytesPerSecond * 8) / 1e6;
  return mbps.toLocaleString('pt-BR', { maximumFractionDigits: mbps < 10 ? 1 : 0 }) + ' Mbps';
}

/** Tempo estimado de download para orientar o cliente (referência: 100 Mbps). */
export function estimateDownload(bytes, mbps = 100) {
  return formatEta((Number(bytes) * 8) / (mbps * 1e6));
}

export function plural(n, one, many) {
  return n + ' ' + (n === 1 ? one : many);
}
