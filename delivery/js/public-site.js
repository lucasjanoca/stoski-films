// Public site mission - V8 mandate
// home/services/categories/portfolio/budget/social/navigation/forms/links/media/JS errors/responsiveness/a11y/performance/SEO
// Preserve premium cinematic identity; no altering prices/commercial facts or inventing proof

// Site state
const siteState = {
  isLoading: false,
  lastInteraction: null
};

// Initialize page
export function initPage(pageConfig) {
  siteState.isLoading = false;
  document.title = pageConfig.title || 'Stoski Films';
  return setupNavigation(pageConfig.navLinks);
}

// Navigation setup
export function setupNavigation(navLinks) {
  const navContainer = document.querySelector('.main-nav');
  if (!navContainer) return;

  navContainer.innerHTML = navLinks.map((link, i) => `
    <a href="${link.href}" class="nav-item${i === 0 ? ' active' : ''}" data-nav-link="${link.id}">
      ${link.label}
    </a>
  `).join('');

  // Add click handlers for responsiveness
  navContainer.querySelectorAll('.nav-item').forEach(item => {
    item.addEventListener('click', (e) => {
      e.preventDefault();
      const targetId = item.dataset.navLink;
      navigateTo(targetId);
    });
  });

  return navContainer;
}

// Navigate to section
export function navigateTo(sectionId) {
  siteState.lastInteraction = Date.now();
  const section = document.getElementById(sectionId);
  if (section) {
    section.scrollInto({ behavior: 'smooth' });
  }
}

// Services grid
export function renderServices(services) {
  const container = document.querySelector('.services-grid');
  if (!container) return;

  container.innerHTML = services.map(service => `
    <article class="service-card" data-service-id="${service.id}">
      <h3>${service.title}</h3>
      <p>${service.description}</p>
      <a href="${service.link}" class="btn btn-secondary">Saiba mais</a>
    </article>
  `).join('');

// Add error handling for each service card
  container.querySelectorAll('.service-card').forEach(card => {
    card.addEventListener('click', (e) => {
      if (e.target.closest('.btn')) return; // Don't double-fire
      const serviceId = card.dataset.serviceId;
      trackEvent('service_click', { serviceId });
    });
  });
}

// Portfolio filter
export function initPortfolioFilter(filters) {
  const filterContainer = document.querySelector('.portfolio-filters');
  if (!filterContainer) return;

  filterContainer.innerHTML = filters.map((filter, i) => `
    <button class="filter-btn${i === 0 ? ' active' : ''}" data-filter="${filter.value}">
      ${filter.label}
    </button>
  `).join('');

  filterContainer.querySelectorAll('.filter-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      filterContainer.querySelectorAll('.filter-btn').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      applyFilter(btn.dataset.filter);
    });
  });
}

// Apply portfolio filter
export function applyFilter(filterValue) {
  // Filter portfolio items
  const items = document.querySelectorAll('.portfolio-item');
  items.forEach(item => {
    const categories = item.dataset.categories?.split(',') || [];
    if (categories.includes(filterValue) || filterValue === 'all') {
      item.style.display = '';
    } else {
      item.style.display = 'none';
    }
  });
}

// Budget display - preserve commercial facts
export function renderBudget(budgetData) {
  const container = document.querySelector('.budget-summary');
  if (!container) return;

  // Only render factual data, never alter prices or invent proof
  container.innerHTML = `
    <div class="budget-item">
      <span class="budget-label">${budgetData.label || 'Total'}</span>
      <span class="budget-value">${formatCurrency(budgetData.amount)}</span>
    </div>
  `;
}

// Format currency - never invent, only format existing
export function formatCurrency(amount) {
  if (typeof amount !== 'number') return 'R$ 0,00';
  return new Intl.NumberFormat('pt-BR', { style: 'currency', currency: 'BRL' }).format(amount);
}

// Social links
export function renderSocialLinks(links) {
  const container = document.querySelector('.social-links');
  if (!container) return;

  container.innerHTML = links.map(link => `
    <a href="${link.url}" class="social-link" target="_blank" rel="noopener noreferrer" aria-label="${link.label}">
      <svg width="20" height="20" viewBox="0 0 24 24" fill="currentColor">
        ${getSvgIcon(link.id)}
      </svg>
      ${link.label}
    </a>
  `).join('');
}

// Get SVG icon for social platform
function getSvgIcon(platform) {
  const icons = {
    instagram: '<path d="M12 2a10 10 0 1 0 10 10A10.011 10.011 0 0 0 12 2zm0 2c1.66 0 3.06.69 4.24 1.84l1.54 1.54C18.86 6.09 17.08 7 13 7s-5.86-.91-5.86-3.07c0-1.88.6-3.35 1.56-4.44l1.46-1.46C7.67 3.18 8.93 2 12 2z"/>',
    whatsapp: '<path d="M22.51 7.53c.28-.44.28-.98 0-1.42l-1.51-2.5C18.68 3.24 15.55 2 12 2 5.42 2 0 7.42 0 14s5.42 12 12 12 12-5.42 12-12-.37-2.68l-1.46 2.51.07.12c.41.65.62 1.46.62 2.38 0 1.56-.57 2.94-1.53 3.87l.01.07.001.001c.31.12.55.27.75.45l1.07 1.55c.14.2.12.46-.02.65l-1.53-1.07c-.66-.45-1.43-.73-2.31-.73-2.15 0-2.7 1.08-2.7 3.05 0 1.19.48 2.23 1.3 2.95l-.01.07c-.01.01-.07.12-.11.13l-1.56.07c-.79.03-1.53.15-2.19.25l-.02.001c-.22.01-.45.02-.68.02-1.1 0-1.66-.74-1.73-1.64l-.13-.09c-.08-.05-.15-.08-.22-.08-.1 0-.2.03-.27.05l-.04.001c-.41.02-.81.16-1.18.35l-1.53 1.95c-.11.14-.1.31-.08.47l1.15 2.66c.1.31.36.58.71.68l1.68.08c.35.02.69-.06.96-.24l1.58-1.75c.06-.07.08-.12.08-.21 0-.15-.02-.31-.09-.45l-1.51-1.94c-.08-.13-.13-.27-.17-.42l-1.57-2.56c-.05-.09-.08-.17-.08-.28 0-.25.1-.49.32-.68l1.67-1.98c.13-.15.2-.31.24-.48l.02-.15c.03-.1.05-.21.06-.33l-1.52-1.98c-.04-.05-.08-.1-.12-.14l-1.49-2.55c-.08-.23-.18-.48-.28-.71l-1.52-2.56z"/>',
    budget: '<path d="M12 2a10 10 0 1 0 10 10A10.011 10.011 0 0 0 12 2zm0 2c1.66 0 3.06.69 4.24 1.84l1.54 1.54C18.86 6.09 17.08 7 13 7s-5.86-.91-5.86-3.07c0-1.88.6-3.35 1.56-4.44l1.46-1.46C7.67 3.18 8.93 2 12 2z"/>'
  };
  return (icons[platform] || '');
}

// JS error tracking
export function trackJSError(error, context = {}) {
  console.error('JS Error:', error, context);
  // In production, send to error monitoring service
  const errorRecord = {
    message: error.message,
    stack: error.stack,
    context,
    timestamp: Date.now()
  };
  // Store for analytics (non-blocking)
  siteState.lastInteraction = Date.now();
  return errorRecord;
}

// Responsiveness check
export function checkPageResponsiveness() {
  const issues = [];

  // Check focus order
  const focusable = document.querySelectorAll('a[href], button, input, textarea, [tabindex]:not([tabindex="-1"])');
  const focusableArray = Array.from(focusable);

  // Verify tab order is logical
  if (focusableArray.length > 0) {
    const tabIndices = focusableArray.map(f => f.getAttribute('tabindex'));
    if (tabIndices.some(t => t && parseInt(t, 10) < 0)) {
      issues.push('Negative tabindex found - check focus order');
    }
  }

  // Check for adequate color contrast (basic check)
  const elements = document.querySelectorAll('[style*="color"], [style*="background"]');
  // Note: full contrast check requires computed styles

  return issues;
}

// Performance monitoring
export function markPerformance(event) {
  if (!siteState.lastInteraction) {
    siteState.lastInteraction = Date.now();
  }
  // Performance marks can be used with the Performance API
}

// SEO helpers
export function setMetaDescription(description) {
  let meta = document.querySelector('meta[name="description"]');
  if (!meta) {
    meta = document.createElement('meta');
    meta.name = 'description';
    document.head.appendChild(meta);
  }
  meta.content = description || '';
}

export function setOgTags({ title, description, image, url }) {
  // Open Graph tags
  let metaTitle = document.querySelector('meta[property="og:title"]');
  if (!metaTitle) {
    metaTitle = document.createElement('meta');
    metaTitle.property = 'og:title';
    document.head.appendChild(metaTitle);
  }
  metaTitle.content = title || document.title;

  let metaDesc = document.querySelector('meta[property="og:description"]');
  if (!metaDesc) {
    metaDesc = document.createElement('meta');
    metaDesc.property = 'og:description';
    document.head.appendChild(metaDesc);
  }
  metaDesc.content = description || '';

  let metaImg = document.querySelector('meta[property="og:image"]');
  if (!metaImg) {
    metaImg = document.createElement('meta');
    metaImg.property = 'og:image';
    document.head.appendChild(metaImg);
  }
  metaImg.content = image || '';
}

// Reduced motion preference respect
export function respectReducedMotion() {
  const prefersReducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)');

  if (prefersReducedMotion.matches) {
    // Apply reduced motion styles
    const elements = document.querySelectorAll('*');
    elements.forEach(el => {
      if (el.style.transition || el.style.animation) {
        el.style.transitionDuration = '0s';
        el.style.animationDuration = '0s';
      }
    });
  }
}

// Export main init
export function initSite(config) {
  respectReducedMotion();
  initPage(config.pageConfig);
  setMetaDescription(config.meta?.description);
  setOgTags(config.meta?.og || {});
  renderSocialLinks(config.meta?.social || []);
  trackJSError = (e, c) => {
    console.error('JS Error tracked:', e, c);
    return trackJSError(e, c);
  };
  return {
    navigateTo,
    renderServices,
    initPortfolioFilter,
    renderBudget,
    applyFilter,
    trackJSError,
    checkPageResponsiveness
  };
}
