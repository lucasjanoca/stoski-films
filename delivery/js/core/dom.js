// Utilitários de DOM sem innerHTML para dados vindos da API.

export const $ = (selector, scope = document) => scope.querySelector(selector);
export const $$ = (selector, scope = document) => [...scope.querySelectorAll(selector)];

/**
 * h('button', { class: 'btn', type: 'button', onclick: fn, dataset: { id: 1 } }, 'Texto', childNode)
 * Textos sempre entram como textContent.
 */
export function h(tag, attrs = {}, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(attrs || {})) {
    if (value === undefined || value === null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key === 'text') el.textContent = value;
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (value === true) el.setAttribute(key, '');
    else el.setAttribute(key, String(value));
  }
  appendChildren(el, children);
  return el;
}

function appendChildren(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child === undefined || child === null || child === false) continue;
    el.append(child instanceof Node ? child : document.createTextNode(String(child)));
  }
}

export function clear(el) {
  while (el.firstChild) el.firstChild.remove();
  return el;
}

export function setChildren(el, ...children) {
  clear(el);
  appendChildren(el, children);
  return el;
}

/** Anuncia mensagens para leitores de tela (região aria-live existente na página). */
export function announce(message, regionId = 'sr-status') {
  const region = document.getElementById(regionId);
  if (!region) return;
  region.textContent = '';
  requestAnimationFrame(() => { region.textContent = message; });
}

/** Move o foco para o título principal de uma tela recém-exibida. */
export function focusHeading(scope) {
  const heading = scope?.querySelector('[data-focus], h1, h2');
  if (!heading) return;
  if (!heading.hasAttribute('tabindex')) heading.setAttribute('tabindex', '-1');
  heading.focus({ preventScroll: false });
}

/** Ícones em SVG inline (paths estáticos, sem dados externos). */
const ICONS = {
  play: 'M8 5.5v13l11-6.5z',
  download: 'M12 4v11m0 0-4.5-4.5M12 15l4.5-4.5M5 19h14',
  lock: 'M7 11V8a5 5 0 0 1 10 0v3M6 11h12v9H6z',
  clock: 'M12 7v5l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
  archive: 'M4 7h16v13H4zM3 4h18v3H3zM10 11h4',
  pause: 'M8 5h3v14H8zM13 5h3v14h-3z',
  resume: 'M8 5.5v13l11-6.5z',
  close: 'M6 6l12 12M18 6 6 18',
  plus: 'M12 5v14M5 12h14',
  link: 'M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1',
  copy: 'M9 9h10v10H9zM5 15V5h10',
  trash: 'M5 7h14M10 11v6M14 11v6M7 7l1 13h8l1-13M9 7V4h6v3',
  upload: 'M12 19V8m0 0-4.5 4.5M12 8l4.5 4.5M5 5h14',
  film: 'M4 5h16v14H4zM8 5v14M16 5v14M4 9h4M4 15h4M16 9h4M16 15h4',
  alert: 'M12 8v5M12 16.5v.5M10.3 4.3 2.6 18a2 2 0 0 0 1.7 3h15.4a2 2 0 0 0 1.7-3L13.7 4.3a2 2 0 0 0-3.4 0z',
  check: 'M5 12.5l4.5 4.5L19 7.5',
  calendar: 'M5 6h14v14H5zM5 10h14M9 3v4M15 3v4',
  user: 'M12 12a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM4 20a8 8 0 0 1 16 0',
  refresh: 'M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6',
  whatsapp: 'M4 20l1.3-4A8 8 0 1 1 8 18.8z'
};

export function icon(name, cls = 'icon') {
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('focusable', 'false');
  svg.setAttribute('class', cls);
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', ICONS[name] || '');
  if (name === 'play' || name === 'resume') path.setAttribute('fill', 'currentColor');
  svg.append(path);
  return svg;
}

/** Modo demonstração só é permitido em ambientes locais/preview, nunca no domínio de produção. */
export function demoState() {
  const params = new URLSearchParams(location.search);
  if (!params.has('demo')) return null;
  const host = location.hostname;
  const allowed = host === 'localhost' || host === '127.0.0.1' || host === '[::1]' ||
    host === 'stoski-delivery-homolog.pages.dev' || host.startsWith('stoski-delivery-homolog.') && host.endsWith('.workers.dev');
  if (!allowed) return null;
  return params.get('demo') || 'ok';
}

export function prefersReducedMotion() {
  return window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
}
