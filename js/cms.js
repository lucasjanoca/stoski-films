'use strict';

(function () {
  const SUPABASE_URL = 'https://yncspxfsvlqdnodlsosb.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_jALAHHuvrV5oxj2mugWTCQ_stD_vFyN';
  const CACHE_KEY = 'stoski_public_config_v3';

  if (!window.supabase?.createClient) return;

  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false }
  });

  const q = (selector, scope = document) => scope.querySelector(selector);
  const qa = (selector, scope = document) => [...scope.querySelectorAll(selector)];

  function text(selector, value) {
    const el = q(selector);
    if (el && value !== undefined && value !== null) el.textContent = String(value);
  }

  function instagramUrl(value) {
    try {
      const url = new URL(value);
      if (url.protocol === 'https:' && !url.username && !url.password &&
          (url.hostname === 'instagram.com' || url.hostname.endsWith('.instagram.com'))) return url.href;
    } catch (_) { /* usa o perfil oficial */ }
    return 'https://www.instagram.com/stoski_films/';
  }

  function safeUrl(value, fallback = '#') {
    if (!value) return fallback;
    const v = String(value).trim();
    if (/^(https?:\/\/|#|\/|assets\/)/i.test(v)) return v;
    return fallback;
  }

  function applyTheme(theme = {}, meta = {}) {
    const root = document.documentElement;
    if (theme.background) root.style.setProperty('--bg', theme.background);
    if (theme.surface) root.style.setProperty('--bg-2', theme.surface);
    if (theme.text) root.style.setProperty('--text', theme.text);
    if (theme.muted) root.style.setProperty('--muted', theme.muted);
    if (theme.accent) {
      root.style.setProperty('--accent', theme.accent);
      root.style.setProperty('--accent-light', theme.accent);
    }
    if (meta.themeColor) {
      const tag = q('meta[name="theme-color"]');
      if (tag) tag.content = meta.themeColor;
    }
  }

  function applyMeta(meta = {}) {
    if (meta.title) {
      document.title = meta.title;
      const ogTitle = q('meta[property="og:title"]');
      const twitterTitle = q('meta[name="twitter:title"]');
      if (ogTitle) ogTitle.content = meta.title;
      if (twitterTitle) twitterTitle.content = meta.title;
    }
    if (meta.description) {
      const d = q('meta[name="description"]');
      const og = q('meta[property="og:description"]');
      const twitter = q('meta[name="twitter:description"]');
      if (d) d.content = meta.description;
      if (og) og.content = meta.description;
      if (twitter) twitter.content = meta.description;
    }
  }

  function applyBrand(brand = {}) {
    if (brand.logo) {
      qa('.brand-logo, .footer-logo').forEach(img => { img.src = safeUrl(brand.logo, img.src); });
    }
    text('.footer-brand > span', brand.location);
  }

  function applyHero(hero = {}) {
    text('.hero .eyebrow', hero.eyebrow);
    const h1 = q('#hero-title');
    if (h1) {
      h1.textContent = '';
      h1.append(document.createTextNode(hero.titleBefore || ''));
      const em = document.createElement('em');
      em.textContent = hero.titleEmphasis || '';
      h1.append(em);
    }
    text('.hero-text', hero.text);
    const primary = q('.hero-actions .btn-primary');
    if (primary) {
      primary.textContent = hero.primaryLabel || primary.textContent;
      primary.href = safeUrl(hero.primaryHref, '#trabalhos');
    }
    const secondary = q('.hero-actions .btn-ghost');
    if (secondary) {
      secondary.textContent = hero.secondaryLabel || secondary.textContent;
      secondary.href = safeUrl(hero.secondaryHref, '#orcamento');
    }
    const proof = q('.hero-proof');
    if (proof && Array.isArray(hero.proof)) {
      proof.replaceChildren(...hero.proof.map(item => {
        const span = document.createElement('span');
        span.textContent = item;
        return span;
      }));
    }
  }

  function applyManifesto(manifesto = {}) {
    text('.manifesto .section-kicker', manifesto.kicker);
    text('.manifesto-copy h2', manifesto.title);
    text('.manifesto-copy p', manifesto.text);
  }

  function applyShowreel(showreel = {}) {
    text('#showreel-kicker', showreel.kicker);
    text('#showreel-title', showreel.title);
    text('#showreel-text', showreel.text);
    text('#showreel-button-label', showreel.buttonLabel);

    const cover = q('#showreel-cover');
    if (cover) {
      let alternatives = ['assets/media/hero-casamento.webp'];
      try {
        const v = new URL(String(showreel.video || ''));
        const host = v.hostname.toLowerCase();
        const parts = v.pathname.split('/').filter(Boolean);
        let id = '';
        if (host === 'youtu.be') id = parts[0] || '';
        if (host === 'youtube.com' || host.endsWith('.youtube.com')) {
          id = v.searchParams.get('v') || (['embed', 'shorts', 'live'].includes(parts[0]) ? parts[1] : '') || '';
        }
        if (/^[\w-]{11}$/.test(id)) {
          alternatives = [
            'https://i.ytimg.com/vi/' + id + '/sddefault.jpg',
            'https://i.ytimg.com/vi/' + id + '/hqdefault.jpg',
            'assets/media/hero-casamento.webp'
          ];
        }
      } catch (_) {
        // Use the local cover when the configured video does not belong to YouTube.
      }
      let index = 0;
      cover.onerror = () => {
        const next = alternatives[index++];
        if (next) cover.src = next;
      };
      // A capa precisa corresponder à configuração atual, inclusive após atualizar o cache.
      cover.src = safeUrl(showreel.cover, '') || alternatives[index++];
      cover.alt = (showreel.title || 'Filme em destaque da Stoski Films');
    }

    const button = q('#showreel-play');
    if (button) {
      button.hidden = !showreel.video;
      button.setAttribute('aria-label', showreel.buttonLabel || 'Assistir showreel');
    }
  }

  function applyPortfolio(portfolio = {}, social = {}) {
    text('.work .section-kicker', portfolio.kicker);
    text('#work-title', portfolio.title);
    const more = q('.work .text-link');
    if (more) {
      more.textContent = portfolio.instagramLabel || 'Ver mais no Instagram ↗';
      more.href = safeUrl(social.instagramUrl, more.href);
    }

    const grid = q('.work-grid');
    if (!grid || !Array.isArray(portfolio.items)) return;

    const filters = q('.work-filters');
    if (filters) filters.hidden = portfolio.items.length === 0;
    if (portfolio.items.length === 0) {
      grid.innerHTML = '<p class="work-empty" role="status">Confira os trabalhos recentes no Instagram oficial.</p>';
      return;
    }
    grid.innerHTML = portfolio.items.map((item, index) => {
      const id = String(item.id || index + 1);
      const large = index === 0 ? ' work-card-large' : '';
      const mediaClass = index === 0 ? 'media-wedding' : index === 1 ? 'media-portrait' : 'media-story';
      const image = safeUrl(item.image, 'assets/logo-mark.svg');
      const video = safeUrl(item.video, '');
      const play = video
        ? '<button class="work-play" type="button" data-video-project="' + escapeHtml(id) + '" aria-label="Assistir vídeo: ' + escapeHtml(item.title || 'Projeto Stoski Films') + '"><span aria-hidden="true">▶</span></button>'
        : '';
      return '<article class="work-card' + large + ' reveal visible" data-project="' + escapeHtml(id) + '">' +
        '<div class="media-placeholder ' + mediaClass + '"><img class="work-image" src="' + escapeHtml(image) + '" alt="' + escapeHtml(item.title || 'Projeto Stoski Films') + '" loading="lazy" decoding="async"><span>' + String(index + 1).padStart(2, '0') + '</span></div>' +
        play +
        '<div class="work-meta"><p>' + escapeHtml(item.category || '') + '</p><h3>' + escapeHtml(item.title || '') + '</h3><span>' + escapeHtml(item.subtitle || '') + '</span><button type="button" class="work-open" aria-label="Ver história: ' + escapeHtml(item.title || '') + '">Ver história <span aria-hidden="true">↗</span></button></div>' +
      '</article>';
    }).join('');
  }

  function applyServices(services = {}, packages = []) {
    text('.services-intro .section-kicker', services.kicker);
    text('#services-title', services.title);
    text('.services-note', services.note);
    const list = q('.services-list');
    if (!list) return;
    const items = Array.isArray(services.items) ? services.items.filter(validService) : [];
    const categories = [];
    const addCategory = value => {
      const name = String(value || '').trim();
      if (name && !categories.some(item => item.toLowerCase() === name.toLowerCase())) categories.push(name);
    };
    (Array.isArray(services.categories) ? services.categories : []).forEach(addCategory);
    (Array.isArray(packages) ? packages : []).forEach(item => addCategory(item?.name));
    items.forEach(item => addCategory(item.category || 'Outros serviços'));
    let position = 0; // numera na ordem exibida, não na ordem do cadastro
    list.innerHTML = categories.map(category => {
      const href = 'contato.html?evento=' + encodeURIComponent(category) + '#orcamento';
      const categoryItems = items.filter(item => String(item.category || 'Outros serviços').trim() === category);
      const heading = '<div class="service-category-heading"><h2>' + escapeHtml(category) +
        '</h2></div>';
      const rows = categoryItems.map(item => {
        const title = String(item.title).trim();
        return '<a class="service-row service-row-link reveal visible" href="' + escapeHtml(href) +
          '" data-category="' + escapeHtml(category) + '"><span>' + String(++position).padStart(2, '0') +
          '</span><h3>' + escapeHtml(title) + '</h3><p>' + escapeHtml(item.description) + '</p></a>';
      }).join('');
      const empty = '<a class="service-category-empty" href="' + escapeHtml(href) +
        '" data-category="' + escapeHtml(category) + '"><strong>Orçamento para ' + escapeHtml(category) +
        '</strong><span>Esta categoria está disponível. Você pode descrever o que procura no orçamento.</span></a>';
      return '<section class="service-category-group" aria-label="' + escapeHtml(category) + '">' +
        heading + (categoryItems.length ? rows : empty) + '</section>';
    }).join('');
  }

  function applyAbout(about = {}, social = {}) {
    text('.about-copy .section-kicker', about.kicker);
    text('#about-title', about.title);
    text('.about-lead', about.lead);
    const body = qa('.about-copy > p:not(.section-kicker):not(.about-lead)')[0];
    if (body && about.text !== undefined) body.textContent = about.text;
    const img = q('.henrique-photo');
    if (img && about.image) {
      // O retrato padrão em PNG pesa 2 MB; a cópia WebP (66 KB) tem as mesmas dimensões.
      const source = about.image === 'assets/media/henrique-retrato.png' ? 'assets/media/henrique-retrato.webp' : about.image;
      img.src = safeUrl(source, img.src);
      img.alt = (about.name || 'Henrique Stoski') + ', ' + (about.role || 'Videomaker');
    }
    const caption = q('.about-portrait > p');
    if (caption) {
      caption.innerHTML = escapeHtml(about.name || '') + '<br>' + escapeHtml(about.role || '');
    }
    const insta = q('.about-copy .text-link');
    if (insta) {
      insta.textContent = (social.instagramHandle || '@stoski_films') + ' ↗';
      insta.href = safeUrl(social.instagramUrl, insta.href);
    }
  }

  function applyDifferentials(items = []) {
    const grid = q('.trust-grid');
    if (!grid || !Array.isArray(items)) return;
    grid.innerHTML = items.map((item, index) =>
      '<article class="reveal visible"><span>' + String(index + 1).padStart(2, '0') + '</span><strong>' +
      escapeHtml(item.title || '') + '</strong><p>' + escapeHtml(item.text || '') + '</p></article>'
    ).join('');
  }

  function applyProcess(process = {}) {
    text('.process .section-kicker', process.kicker);
    text('#process-title', process.title);
    const grid = q('.process-grid');
    if (!grid || !Array.isArray(process.items)) return;
    grid.innerHTML = process.items.map((item, index) =>
      '<li class="reveal visible"><span>' + String(index + 1).padStart(2, '0') + '</span><h3>' +
      escapeHtml(item.title || '') + '</h3><p>' + escapeHtml(item.text || '') + '</p></li>'
    ).join('');
  }

  function applyFaq(faq = {}) {
    text('.faq-intro .section-kicker', faq.kicker);
    text('#faq-title', faq.title);
    text('.faq-intro > p:not(.section-kicker)', faq.intro);
    const list = q('.faq-list');
    if (!list || !Array.isArray(faq.items)) return;
    list.innerHTML = faq.items.map(item =>
      '<details><summary>' + escapeHtml(item.question || '') + '</summary><p>' + escapeHtml(item.answer || '') + '</p></details>'
    ).join('');
  }

  function applySocial(social = {}) {
    text('.social-showcase .section-kicker', social.showcaseKicker);
    text('#social-title', social.showcaseTitle);
    text('.social-showcase p:not(.section-kicker)', social.showcaseText);

    qa('a[href*="instagram.com"], .social-showcase .btn').forEach(link => {
      link.href = safeUrl(social.instagramUrl, link.href);
    });
    const showBtn = q('.social-showcase .btn');
    if (showBtn) showBtn.textContent = (social.instagramHandle || '@stoski_films') + ' ↗';

    const cards = qa('.budget .instagram-card');
    if (cards[0]) {
      const strong = q('strong', cards[0]);
      if (strong) strong.textContent = social.instagramHandle || '';
      cards[0].href = safeUrl(social.instagramUrl, cards[0].href);
    }
    if (cards[1]) {
      const strong = q('strong', cards[1]);
      if (strong) strong.textContent = social.whatsappDisplay || '';
      cards[1].href = whatsappUrl(social.whatsappNumber, 'Olá, Henrique! Vi seu site e gostaria de solicitar um orçamento.');
    }

    const float = q('#whatsapp-float');
    if (float) float.href = whatsappUrl(social.whatsappNumber, 'Olá, Henrique! Vi seu site e gostaria de conversar sobre um vídeo.');

    const footerWhats = q('.footer-links a[href*="api.whatsapp.com"]');
    if (footerWhats) footerWhats.href = whatsappUrl(social.whatsappNumber, '');
  }

  function validService(item) {
    const title = String(item?.title || '').trim();
    const description = String(item?.description || '').trim();
    return Boolean(title && description && title !== 'Novo serviço' && description !== 'Descreva este serviço.');
  }

  function applyBudget(budget = {}, services = {}) {
    text('.budget-intro .section-kicker', budget.kicker);
    text('#budget-title', budget.title);
    text('.budget-intro > p:not(.section-kicker)', budget.intro);
    const select = q('#service');
    if (select) {
      const previous = select.value;
      const configured = Array.isArray(budget.serviceOptions) ? budget.serviceOptions : [...select.options].map(option => option.value);
      const aliases = new Map([
        ['Filmes de casamento', 'Filme de casamento'],
        ['Eventos & celebrações', 'Filmagem de evento'],
        ['Reels & vídeos comerciais', 'Reels / vídeo comercial']
      ]);
      const items = Array.isArray(services.items) ? services.items.filter(validService) : [];
      const groups = new Map();
      const options = [];
      for (const item of items) {
        const title = String(item.title).trim();
        const category = String(item.category || 'Outros serviços').trim() || 'Outros serviços';
        const value = aliases.get(title) || title;
        if (options.includes(value)) continue;
        if (!groups.has(category)) {
          const group = document.createElement('optgroup');
          group.label = category;
          groups.set(category, group);
        }
        groups.get(category).append(new Option(value, value));
        options.push(value);
      }
      for (const item of configured) {
        const value = String(item || '').trim();
        if (!value || options.includes(value)) continue;
        const category = 'Outros serviços';
        if (!groups.has(category)) {
          const group = document.createElement('optgroup');
          group.label = category;
          groups.set(category, group);
        }
        groups.get(category).append(new Option(value, value));
        options.push(value);
      }
      select.replaceChildren(new Option('Selecione', ''), ...groups.values());
      if (options.includes(previous)) select.value = previous;
    }
  }

  function applyFooter(footer = {}) {
    const copy = q('.footer-bottom > span:first-child');
    if (copy) copy.innerHTML = '© <span id="year">' + new Date().getFullYear() + '</span> ' + escapeHtml(footer.copyright || 'Stoski Films.');
    const credit = q('.credit a');
    if (credit) {
      credit.textContent = footer.creditLabel || 'InfoTech.io';
      credit.href = safeUrl(footer.creditUrl, credit.href);
    }
  }

  function applyVisibility(visibility = {}, config = {}) {
    const map = {
      manifesto: '.manifesto',
      showreel: '.showreel',
      portfolio: '.work',
      services: '.services',
      about: '.about',
      differentials: '.trust-strip',
      process: '.process',
      quote: '.quote-band',
      faq: '.faq',
      socialShowcase: '.social-showcase',
      budget: '.budget'
    };
    Object.entries(map).forEach(([key, selector]) => {
      const el = q(selector);
      if (!el) return;
      if (key !== 'showreel' && visibility[key] === undefined) return;
      el.hidden = visibility[key] === false || (key === 'showreel' && !config.showreel?.video);
    });
  }

  function escapeHtml(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[ch]));
  }

  function whatsappUrl(number, message) {
    const digits = String(number || '').replace(/\D/g, '');
    return 'https://api.whatsapp.com/send?phone=' + encodeURIComponent(digits) + (message ? '&text=' + encodeURIComponent(message) : '');
  }

  function applyConfig(config) {
    if (!config || typeof config !== 'object') return;
    const social = { ...config.social, instagramUrl: instagramUrl(config.social?.instagramUrl) };
    applyTheme(config.theme, config.meta);
    if (document.body.dataset.page === "home") applyMeta(config.meta);
    applyBrand(config.brand);
    applyHero(config.hero);
    applyManifesto(config.manifesto);
    applyShowreel(config.showreel);
    applyPortfolio(config.portfolio, social);
    applyServices(config.services, config.budget?.packages);
    applyAbout(config.about, social);
    applyDifferentials(config.differentials);
    applyProcess(config.process);
    text('.quote-band p', config.quote ? '“' + config.quote + '”' : '');
    applyFaq(config.faq);
    applySocial(social);
    applyBudget(config.budget, config.services);
    applyFooter(config.footer);
    applyVisibility(config.visibility, config);
    window.STOSKI_CONFIG = config;
    document.dispatchEvent(new CustomEvent('stoski:config', { detail: config }));
  }

  async function boot() {
    // Use a última configuração pública imediatamente; não deixe o visitante
    // selecionar serviços estáticos antigos enquanto a versão atual é consultada.
    const catalog = q('.services-list');
    const quote = q('#event-type');
    const submit = q('#budget-form button[type="submit"]');
    window.STOSKI_CMS_LOADING = true;
    if (catalog) { catalog.setAttribute('inert', ''); catalog.hidden = true; }
    const notice = catalog ? document.createElement('p') : null;
    if (notice) { notice.setAttribute('role', 'status'); notice.textContent = 'Carregando serviços disponíveis…'; catalog.before(notice); }
    if (quote) { quote.disabled = true; }
    if (submit) submit.disabled = true;
    let timer;
    try {
      try {
        const cached = localStorage.getItem(CACHE_KEY);
        if (cached) {
          const previous = JSON.parse(cached);
          // Não republicar projetos retirados a partir de uma configuração local desatualizada.
          applyConfig({ ...previous, portfolio: { ...previous.portfolio, items: [] } });
        }
      } catch (_) {}
      const controller = new AbortController();
      const request = client.from('stoski_site_config')
        .select('data,revision,updated_at').eq('id', 1).single().abortSignal(controller.signal);
      const result = await Promise.race([
        request,
        new Promise((_, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('Tempo de resposta do catálogo excedido.')); }, 6000); })
      ]);
      if (result.error) throw result.error;
      if (result.data?.data) {
        applyConfig(result.data.data);
        try { localStorage.setItem(CACHE_KEY, JSON.stringify(result.data.data)); } catch (_) {}
      }
    } catch (error) {
      console.warn('[Stoski CMS] Usando conteúdo local porque o conteúdo remoto não pôde ser carregado.', error?.message || error);
    } finally {
      clearTimeout(timer);
      window.STOSKI_CMS_LOADING = false;
      if (catalog) { catalog.removeAttribute('inert'); catalog.hidden = false; }
      notice?.remove();
      if (quote) quote.disabled = false;
      if (submit) submit.disabled = false;
      document.dispatchEvent(new CustomEvent('stoski:config-ready'));
    }
  }

  boot();
})();
