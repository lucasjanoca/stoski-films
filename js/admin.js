'use strict';

(function () {
  const SUPABASE_URL = 'https://yncspxfsvlqdnodlsosb.supabase.co';
  const SUPABASE_KEY = 'sb_publishable_jALAHHuvrV5oxj2mugWTCQ_stD_vFyN';
  if (!window.supabase?.createClient) {
    const screen = document.getElementById('auth-screen');
    screen.classList.remove('is-booting');
    screen.setAttribute('aria-busy', 'false');
    document.getElementById('google-login').disabled = true;
    document.getElementById('auth-status').textContent = 'Não foi possível carregar o acesso. Verifique sua conexão e recarregue a página.';
    return;
  }
  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_KEY, {
    auth: {
      persistSession: true,
      autoRefreshToken: true,
      detectSessionInUrl: true,
      flowType: 'pkce'
    }
  });

  const q = (selector, scope = document) => scope.querySelector(selector);
  const qa = (selector, scope = document) => [...scope.querySelectorAll(selector)];

  const authScreen = q('#auth-screen');
  const unauthorizedScreen = q('#unauthorized-screen');
  const dashboard = q('#dashboard');
  const authStatus = q('#auth-status');
  const globalStatus = q('#global-status');
  const saveIndicator = q('#save-indicator');
  const saveBtn = q('#save-btn');
  const mobileSaveBtn = q('#mobile-save-btn');
  const mobileSaveBar = q('#mobile-save-bar');

  let currentUser = null;
  let currentAdmin = null;
  let config = null;
  let savedConfig = null;
  let revision = 0;
  let dirty = false;
  let draftTimer = null;
  let activeUploads = 0;
  let saving = false;
  const DRAFT_PREFIX = "stoski_editor_draft_v1_";

  function deepClone(value) {
    return JSON.parse(JSON.stringify(value));
  }

  function ensurePackageConfiguration(data) {
    if (!data.budget || typeof data.budget !== 'object') data.budget = {};
    if (Array.isArray(data.budget.packages)) return false;
    const groups = new Map();
    const services = Array.isArray(data.services?.items) ? data.services.items : [];
    services.forEach(item => {
      const title = String(item?.title || '').trim();
      const name = String(item?.category || 'Outros serviços').trim() || 'Outros serviços';
      if (!title) return;
      if (!groups.has(name)) groups.set(name, []);
      if (!groups.get(name).includes(title)) groups.get(name).push(title);
    });
    const otherName = [...groups.keys()].find(name => /outros/i.test(name)) || 'Outros serviços';
    if (!groups.has(otherName)) groups.set(otherName, []);
    const legacy = new Set(['Filme de casamento','Filmes de casamento','Filmagem de evento','Eventos & celebrações','Reels / vídeo comercial','Reels & vídeos comerciais','Edição & pós-produção','Produção audiovisual']);
    const extras = Array.isArray(data.budget.serviceOptions) ? data.budget.serviceOptions : [];
    extras.forEach(raw => {
      const title = String(raw || '').trim();
      if (title && !legacy.has(title) && !groups.get(otherName).includes(title)) groups.get(otherName).push(title);
    });
    const usedIds = new Set();
    data.budget.packages = [...groups.entries()].map(([name, options], index) => {
      const base = name.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pacote-' + (index + 1);
      let id = base, suffix = 2;
      while (usedIds.has(id)) id = base + '-' + suffix++;
      usedIds.add(id);
      return { id, name, options };
    });
    delete data.budget.serviceOptions;
    return true;
  }

  function getServiceCategories(data = config) {
    return Array.isArray(data?.services?.categories) ? data.services.categories : [];
  }

  function categoryLabel(category) {
    return ({'Casamentos':'Casamento','15 anos':'15 anos','Outros serviços':'Outro serviço'})[category] || category;
  }

  function uniquePackageId(name, packages) {
    const base = String(name).normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
      .replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'pacote';
    const used = new Set(packages.map(item => String(item?.id || '')));
    let id = base, suffix = 2;
    while (used.has(id)) id = base + '-' + suffix++;
    return id;
  }

  function ensureServiceCategories(data) {
    if (!data.services || typeof data.services !== 'object') data.services = {};
    if (!data.budget || typeof data.budget !== 'object') data.budget = {};
    if (!Array.isArray(data.budget.packages)) data.budget.packages = [];
    const original = Array.isArray(data.services.categories) ? data.services.categories : null;
    const categories = [];
    const add = value => {
      const name = String(value || '').trim();
      if (name && !categories.some(item => item.toLowerCase() === name.toLowerCase())) categories.push(name);
    };
    (original || []).forEach(add);
    (Array.isArray(data.budget.packages) ? data.budget.packages : []).forEach(item => add(item?.name));
    (Array.isArray(data.services.items) ? data.services.items : []).forEach(item => add(item?.category));
    const normalizedOriginal = original && original.length === categories.length &&
      original.every((item, index) => String(item || '').trim() === categories[index]);
    let changed = !normalizedOriginal;
    if (!normalizedOriginal) data.services.categories = categories;
    for (const name of categories) {
      const exists = data.budget.packages.some(item => String(item?.name || '').trim().toLowerCase() === name.toLowerCase());
      if (!exists) {
        data.budget.packages.push({ id: uniquePackageId(name, data.budget.packages), name, options: [] });
        changed = true;
      }
    }
    return changed;
  }

  function getPath(object, path) {
    return String(path).split('.').reduce((acc, key) => acc == null ? undefined : acc[key], object);
  }

  function setPath(object, path, value) {
    const keys = String(path).split('.');
    let cursor = object;
    keys.forEach((key, index) => {
      if (index === keys.length - 1) {
        cursor[key] = value;
      } else {
        if (!cursor[key] || typeof cursor[key] !== 'object') cursor[key] = {};
        cursor = cursor[key];
      }
    });
  }

  function esc(value) {
    return String(value ?? '').replace(/[&<>"']/g, ch => ({
      '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#039;'
    }[ch]));
  }

  function showStatus(message, type = 'info', timeout = 4500) {
    if (!globalStatus) return;
    globalStatus.textContent = message || '';
    globalStatus.className = 'status global-status ' + type;
    clearTimeout(showStatus.timer);
    if (timeout) {
      showStatus.timer = setTimeout(() => {
        globalStatus.textContent = '';
        globalStatus.className = 'status global-status';
      }, timeout);
    }
  }

  function setAuthStatus(message, type = 'info') {
    if (type === 'error') setBooting(false);
    authStatus.textContent = message || '';
    authStatus.className = 'status ' + type;
  }

  function authErrorMessage(error) {
    const message = String(error?.message || '').toLowerCase();
    const code = String(error?.code || '').toLowerCase();
    if (code === 'invalid_credentials' || message.includes('invalid login credentials')) return 'E-mail ou senha incorretos.';
    if (code === 'email_not_confirmed' || message.includes('email not confirmed')) return 'Confirme seu e-mail antes de entrar.';
    if (code === 'user_already_exists' || message.includes('user already registered')) return 'Essa conta já existe. Entre com seu e-mail e senha.';
    if (code === 'weak_password' || (message.includes('password') && message.includes('characters'))) return 'A senha não atende aos requisitos de segurança.';
    if (code.includes('rate_limit') || error?.status === 429 || message.includes('rate limit')) return 'Muitas tentativas. Aguarde alguns minutos e tente novamente.';
    if (code === 'validation_failed' && message.includes('email') || message.includes('email address') && message.includes('invalid')) return 'Informe um e-mail válido.';
    if (message.includes('redirect')) return 'Não foi possível retornar ao painel. Solicite ajuda ao administrador.';
    if (message.includes('failed to fetch') || message.includes('network')) return 'Sem conexão com o serviço. Verifique sua internet e tente novamente.';
    return 'Não foi possível concluir esta ação. Tente novamente ou fale com o administrador.';
  }

  function setDirty(value = true) {
    dirty = value;
    if (saveIndicator) {
      saveIndicator.textContent = dirty ? 'Alterações não salvas' : 'Tudo salvo';
      saveIndicator.classList.toggle('dirty', dirty);
    }
    if (saveBtn) saveBtn.disabled = !dirty || !currentAdmin || saving || activeUploads > 0;
    if (mobileSaveBtn) mobileSaveBtn.disabled = !dirty || !currentAdmin || saving || activeUploads > 0;
    const discard = q('#discard-btn');
    if (discard) discard.disabled = !dirty || saving || activeUploads > 0;
    if (mobileSaveBar) mobileSaveBar.hidden = !dirty;
    document.body.classList.toggle('has-pending-changes', dirty);
  }

  function markDirty() {
    setDirty(true);
    clearTimeout(draftTimer);
    draftTimer = setTimeout(storeLocalDraft, 600);
  }

  /* Rascunho local por usuário: nunca publica automaticamente nem acessa senhas. */
  function draftKey() {
    return currentUser?.id ? DRAFT_PREFIX + currentUser.id : null;
  }

  function storeLocalDraft() {
    const key = draftKey();
    if (!key || !dirty || !config) return;
    try {
      localStorage.setItem(key, JSON.stringify({
        revision,
        savedAt: Date.now(),
        data: config
      }));
    } catch (_) { /* armazenamento privado ou indisponível */ }
  }

  function clearLocalDraft() {
    clearTimeout(draftTimer);
    const key = draftKey();
    try { if (key) localStorage.removeItem(key); } catch (_) {}
    q('#draft-restore')?.classList.add('hidden');
  }

  function getLocalDraft() {
    const key = draftKey();
    if (!key) return null;
    try {
      const entry = JSON.parse(localStorage.getItem(key) || 'null');
      if (!entry?.data || entry.revision !== revision || Date.now() - entry.savedAt > 604800000) {
        if (entry) localStorage.removeItem(key);
        return null;
      }
      return entry;
    } catch (_) { return null; }
  }

  function displayDraftRecovery() {
    q('#draft-restore')?.classList.toggle('hidden', !getLocalDraft());
  }

  function restoreLocalDraft() {
    const entry = getLocalDraft();
    if (!entry || !savedConfig) {
      q('#draft-restore')?.classList.add('hidden');
      return;
    }
    config = deepClone(entry.data);
    renderAll();
    markDirty();
    q('#draft-restore')?.classList.add('hidden');
    showStatus('Rascunho recuperado neste aparelho. Clique em Salvar e publicar quando estiver pronto.', 'success', 7000);
  }

  function discardChanges() {
    if (!dirty || !savedConfig || !window.confirm('Descartar todas as alterações que ainda não foram publicadas?')) return;
    config = deepClone(savedConfig);
    renderAll();
    setDirty(false);
    clearLocalDraft();
    showStatus('Alterações descartadas. O conteúdo publicado foi mantido.', 'success');
  }


  async function verifyAdminMfa() {
    const level = await client.auth.mfa.getAuthenticatorAssuranceLevel();
    if (level.data?.currentLevel === 'aal2') return true;
    showOnly('auth');
    setBooting(true);
    const dialog = q('#mfa-dialog');
    const form = q('#mfa-form');
    const code = q('#mfa-code');
    const status = q('#mfa-status');
    const setup = q('#mfa-setup');
    const secret = q('#mfa-secret');
    const qr = q('#mfa-qr');
    const manual = q('#mfa-manual');
    const instructions = q('#mfa-instructions');
    const clearEnrollment = () => { secret.textContent = ''; qr.removeAttribute('src'); qr.hidden = true; manual.hidden = true; manual.open = false; };
    const factors = await client.auth.mfa.listFactors();
    if (factors.error || level.error) {
      await client.auth.signOut({ scope: 'local' });
      currentUser = null; currentAdmin = null;
      setAuthStatus('Não foi possível consultar o autenticador. Entre novamente.', 'error');
      return false;
    }
    dialog.returnValue = '';
    let factor = factors.data.totp.find(item => item.status === 'verified');
    setup.hidden = Boolean(factor);
    instructions.textContent = factor ? 'Digite o código de 6 números do aplicativo autenticador.' : 'Configure o Google Authenticator ou outro aplicativo TOTP no seu celular.';
    clearEnrollment();
    status.textContent = '';
    code.value = '';
    return new Promise(resolve => {
      dialog.onclose = () => {
        clearEnrollment();
        code.value = '';
        if (dialog.returnValue !== 'verified') {
          void client.auth.signOut({ scope: 'local' });
          resolve(false);
          return;
        }
        resolve(true);
      };
      q('#mfa-cancel').onclick = () => dialog.close('cancel');
      setup.onclick = async () => {
        setup.disabled = true;
        try {
          const stale = factors.data.all.filter(item => item.factor_type === 'totp' && item.status === 'unverified' && item.friendly_name === 'Stoski Films');
          for (const item of stale) {
            const { error } = await client.auth.mfa.unenroll({ factorId: item.id });
            if (error) throw error;
          }
          const result = await client.auth.mfa.enroll({ factorType: 'totp', issuer: 'Stoski Films', friendlyName: 'Stoski Films' });
          if (result.error) throw result.error;
          factor = result.data;
          if (!dialog.open) return;
          const qrCode = factor.totp.qr_code;
          if (typeof qrCode === 'string' && /^data:image\/(?:svg\+xml|png)[;,]/i.test(qrCode)) { qr.src = qrCode; qr.hidden = false; }
          secret.textContent = factor.totp.secret;
          manual.hidden = false;
          instructions.textContent = qr.hidden ? 'Adicione a chave manual no aplicativo e confirme o código de 6 números.' : 'Escaneie o QR Code no autenticador e confirme o código de 6 números.';
          if (qr.hidden) manual.open = true;
          setup.hidden = true;
          code.focus();
        } catch {
          status.textContent = 'Falha ao configurar o autenticador. Tente novamente.';
        } finally {
          setup.disabled = false;
        }
      };
      form.onsubmit = async event => {
        event.preventDefault();
        if (!factor) {
          status.textContent = 'Configure o aplicativo autenticador primeiro.';
          return;
        }
        const submit = q('#mfa-confirm');
        submit.disabled = true;
        try {
          const { error } = await client.auth.mfa.challengeAndVerify({ factorId: factor.id, code: code.value });
          if (error) throw error;
          const assurance = await client.auth.mfa.getAuthenticatorAssuranceLevel();
          if (assurance.error || assurance.data?.currentLevel !== 'aal2') throw new Error('MFA');
          if (dialog.open) dialog.close('verified');
        } catch {
          status.textContent = 'Código inválido ou expirado. Aguarde o próximo código e tente novamente.';
        } finally {
          submit.disabled = false;
        }
      };
      dialog.showModal();
    });
  }


  function setBooting(on) {
    authScreen.classList.toggle('is-booting', on);
    authScreen.setAttribute('aria-busy', String(on));
  }

  function showOnly(view) {
    setBooting(false);
    authScreen.classList.toggle('hidden', view !== 'auth');
    unauthorizedScreen.classList.toggle('hidden', view !== 'unauthorized');
    dashboard.classList.toggle('hidden', view !== 'dashboard');
  }

  async function init() {
    bindStaticEvents();
    const callback = new URL(location.href);
    const tokenHash = callback.searchParams.get('token_hash');
    const type = callback.searchParams.get('type');
    if (tokenHash && (type === 'invite' || type === 'recovery')) {
      callback.searchParams.delete('token_hash');
      callback.searchParams.delete('type');
      history.replaceState(null, '', callback);
      const { error } = await client.auth.verifyOtp({ token_hash: tokenHash, type });
      if (error) {
        setAuthStatus('Este link expirou ou já foi utilizado. Solicite outro ao responsável.', 'error');
        return;
      }
      openPasswordDialog();
      return;
    }
    client.auth.onAuthStateChange((event, session) => {
      if (event === 'PASSWORD_RECOVERY') {
        openPasswordDialog();
        return;
      }
      if (session?.user && currentUser?.id !== session.user.id) {
        const user = session.user;
        // Auth callbacks stay synchronous; panel queries run after the Auth lock is released.
        window.setTimeout(() => {
          if (currentUser?.id === user.id) return;
          enterWithUser(user).catch(error => {
            console.error(error);
            showOnly('unauthorized');
            showStatus('Não foi possível carregar o painel. Tente entrar novamente.', 'error');
          });
        }, 0);
      }
      if (!session?.user && currentUser) {
        currentUser = null;
        currentAdmin = null;
        showOnly('auth');
      }
    });
    const authQuery = new URLSearchParams(location.search);
    const authHash = new URLSearchParams(location.hash.slice(1));
    const hasAuthError = ['error', 'error_code', 'error_description'].some(key =>
      authQuery.has(key) || authHash.has(key));
    if (hasAuthError) {
      // OAuth and recovery errors are never displayed verbatim.
      setAuthStatus('Não foi possível concluir o acesso. Tente novamente.', 'error');
      const clean = new URL(location.href);
      for (const key of ['error', 'error_code', 'error_description']) {
        clean.searchParams.delete(key);
        authHash.delete(key);
      }
      clean.hash = authHash.toString();
      history.replaceState(null, '', clean);
    }
    const { data } = await client.auth.getSession();
    if (data?.session?.user && !q('#password-dialog').open) await enterWithUser(data.session.user);
    else showOnly('auth');
  }

  function bindStaticEvents() {
    q('#google-login')?.addEventListener('click', loginWithGoogle);
    q('#service-create-form')?.addEventListener('submit', addServiceToCatalog);
    q('#create-service-category')?.addEventListener('click', () => {
      const dialog = q('#service-category-dialog');
      if (dialog && !dialog.open) dialog.showModal();
      q('#service-category-name')?.focus();
    });
    q('#service-category-form')?.addEventListener('submit', createServiceCategory);
    q('#service-category-close')?.addEventListener('click', () => q('#service-category-dialog')?.close());
    q('#service-category-cancel')?.addEventListener('click', () => q('#service-category-dialog')?.close());
    q('#budget-package-select')?.addEventListener('change', renderPackageEditor);
    q('#logout-btn')?.addEventListener('click', logout);
    q('#unauthorized-logout')?.addEventListener('click', logout);
    saveBtn?.addEventListener('click', saveConfig);
    mobileSaveBtn?.addEventListener('click', saveConfig);
    q('#add-admin-btn')?.addEventListener('click', openAdminDialog);
    q('#admin-cancel-btn')?.addEventListener('click', () => q('#admin-dialog')?.close());
    q('#admin-form')?.addEventListener('submit', addAdmin);
    q('#media-preview-close')?.addEventListener('click', closeMediaPreview);
    q('#password-form')?.addEventListener('submit', updateRecoveredPassword);
    q('#password-dialog')?.addEventListener('close', () => {
      q('#new-password').value = '';
      q('#confirm-password').value = '';
      void client.auth.signOut({ scope: 'local' });
    });
    q('#password-cancel')?.addEventListener('click', () => q('#password-dialog')?.close());
    q('#password-cancel-footer')?.addEventListener('click', () => q('#password-dialog')?.close());

    q('#admin-nav')?.addEventListener('click', event => {
      const button = event.target.closest('[data-panel]');
      if (!button) return;
      activatePanel(button.dataset.panel);
    });

    q('#mobile-menu')?.addEventListener('click', openSidebar);
    q('#sidebar-close')?.addEventListener('click', closeSidebar);
    q('#sidebar-backdrop')?.addEventListener('click', closeSidebar);
    q('#discard-btn')?.addEventListener('click', discardChanges);
    q('#restore-draft-btn')?.addEventListener('click', restoreLocalDraft);
    q('#delete-draft-btn')?.addEventListener('click', () => { clearLocalDraft(); showStatus('Rascunho local descartado.', 'success'); });
    q('#project-search')?.addEventListener('input', filterProjectCards);
    document.addEventListener('toggle', event => { if (event.target.matches?.('.project-editor-details') && event.target.open) { qa('.project-editor-details').forEach(other => { if (other !== event.target) other.open = false; }); } }, true);

    document.addEventListener('input', onFieldInput);
    document.addEventListener('change', onFieldInput);
    document.addEventListener('click', onDynamicClick);

    window.addEventListener('beforeunload', event => {
      if (!dirty) return;
      storeLocalDraft();
      event.preventDefault();
      event.returnValue = '';
    });
  }

  async function loginWithGoogle() {
    const button = q('#google-login');
    const passwordButton = q('#login-form button[type="submit"]');
    if (!button || button.disabled || passwordButton?.disabled) return;
    const origin = 'https://stoski-films.infotech-io.com.br';
    if (location.origin !== origin) {
      setAuthStatus('Entre pelo endereço oficial da Stoski Films para usar o Google.', 'error');
      return;
    }
    button.disabled = true;
    if (passwordButton) passwordButton.disabled = true;
    setAuthStatus('');
    setBooting(true);
    try {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: origin + '/admin.html',
          queryParams: { prompt: 'select_account' }
        }
      });
      if (error) setBooting(false);
      if (error) setAuthStatus(error.status === 429
        ? 'Muitas tentativas. Aguarde e tente novamente.'
        : 'Não foi possível entrar com Google. Tente novamente.', 'error');
    } catch (_) {
      setBooting(false);
      setAuthStatus('Não foi possível conectar ao Google. Tente novamente.', 'error');
    } finally {
      button.disabled = false;
      if (passwordButton) passwordButton.disabled = false;
    }
  }

  function openPasswordDialog() {
    setBooting(false);
    const dialog = q('#password-dialog');
    if (dialog && !dialog.open) dialog.showModal();
    q('#new-password')?.focus();
    setAuthStatus('Link validado. Defina sua nova senha na janela aberta.', 'success');
  }

  async function updateRecoveredPassword(event) {
    event.preventDefault();
    const first = q('#new-password')?.value || '';
    const second = q('#confirm-password')?.value || '';
    const status = q('#password-status');

    if (first.length < 10) {
      status.textContent = 'Use uma senha com pelo menos 10 caracteres.';
      status.className = 'status error';
      return;
    }
    if (first !== second) {
      status.textContent = 'As duas senhas precisam ser iguais.';
      status.className = 'status error';
      return;
    }

    const { error } = await client.auth.updateUser({ password: first });
    if (error) {
      status.textContent = authErrorMessage(error);
      status.className = 'status error';
      return;
    }

    q('#new-password').value = '';
    q('#confirm-password').value = '';
    status.textContent = '';
    await client.auth.signOut({ scope: 'global' });
    q('#password-dialog')?.close();
    setAuthStatus('Senha atualizada. Entre novamente com e-mail, senha e autenticador.', 'success');
  }

  async function logout() {
    await client.auth.signOut();
    currentUser = null;
    currentAdmin = null;
    config = null;
    savedConfig = null;
    setDirty(false);
    showOnly('auth');
  }

  async function enterWithUser(user) {
    if (currentUser?.id === user.id || q('#password-dialog').open) return;
    currentUser = user;
    const { data, error } = await client
      .from('stoski_admins')
      .select('id,user_id,email,name,role,active')
      .eq('user_id', user.id)
      .eq('active', true)
      .maybeSingle();

    if (error) {
      console.warn(error);
      currentAdmin = null;
      showOnly('unauthorized');
      return;
    }

    currentAdmin = data;
    if (!currentAdmin) {
      showOnly('unauthorized');
      return;
    }

    if (!await verifyAdminMfa()) return;

    q('#user-name').textContent = currentAdmin.name || (currentAdmin.role === 'owner' ? 'Proprietário' : 'Editor');
    q('#user-email').textContent = user.email || '';
    document.body.dataset.role = currentAdmin.role;
    qa('.owner-only').forEach(el => el.classList.toggle('hidden-owner', currentAdmin.role !== 'owner'));

    showOnly('dashboard');
    if (location.hash === '#entregas') {
      history.replaceState(null, '', location.pathname + location.search);
      activatePanel('deliveries');
    }
    await loadConfig();
    await loadAdmins();
  }

  async function loadConfig() {
    showStatus('Carregando conteúdo…', 'info', 0);
    const { data, error } = await client
      .from('stoski_site_config')
      .select('data,revision,updated_at')
      .eq('id', 1)
      .single();

    if (error || !data?.data) {
      showStatus('Não foi possível carregar o conteúdo. Recarregue a página antes de editar.', 'error', 0);
      return;
    }

    config = deepClone(data.data);
    const migratedPackages = ensurePackageConfiguration(config);
    const migratedCategories = ensureServiceCategories(config);
    savedConfig = deepClone(data.data);
    revision = data.revision || 1;
    renderAll();
    setDirty(false);
    displayDraftRecovery();
    if (migratedPackages || migratedCategories) {
      markDirty();
      showStatus('Categorias e pacotes sincronizados. Clique em “Salvar e publicar” para gravar a nova estrutura.', 'info', 0);
    } else {
      showStatus('Painel carregado.', 'success');
    }
  }

  function renderAll() {
    if (!config) return;

    qa('[data-path]').forEach(input => {
      if (input.dataset.objectIndex !== undefined) return;
      const value = getPath(config, input.dataset.path);
      if (input.type === 'checkbox') input.checked = Boolean(value);
      else if (value !== undefined && value !== null) input.value = value;
      else input.value = '';
    });

    qa('[data-string-list]').forEach(renderStringList);
    qa('[data-object-list]').forEach(renderObjectList);
    populateNewServiceCategorySelect();
    renderPackageEditor();
    updateStats();
    refreshMediaPreviews();
    filterProjectCards();
  }

  function refreshMediaPreviews() {
    [
      ['#showreel-cover-preview', getPath(config, 'showreel.cover')],
      ['#about-photo-preview', getPath(config, 'about.image')]
    ].forEach(([selector, value]) => {
      const img = q(selector);
      if (!img) return;
      const url = String(value || '').trim();
      const safe = /^(https?:\/\/|assets\/)/i.test(url);
      img.hidden = !safe;
      if (safe) img.src = url;
      else img.removeAttribute('src');
    });
  }

  function filterProjectCards() {
    const input = q('#project-search');
    const query = String(input?.value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
    const cards = qa('#project-list .portfolio-editor');
    let count = 0;
    cards.forEach(card => {
      const index = Number(card.dataset.projectIndex);
      const item = getPath(config, 'portfolio.items')?.[index] || {};
      const haystack = [item.title, item.category, item.subtitle].join(' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
      const match = !query || haystack.includes(query);
      card.hidden = !match;
      if (match) count++;
    });
    const label = q('#project-results');
    if (label) label.textContent = query
      ? count + ' de ' + cards.length + ' trabalho(s) encontrado(s)'
      : cards.length + ' trabalho(s) cadastrado(s)';
  }

  function updateProjectSummary(card) {
    if (!card) return;
    const index = Number(card.dataset.projectIndex);
    const item = getPath(config, 'portfolio.items')?.[index];
    if (!item) return;
    const title = q('.project-editor-copy strong', card);
    const sub = q('.project-editor-copy small', card);
    if (title) title.textContent = item.title?.trim() || 'Novo trabalho';
    if (sub) sub.textContent = (item.category?.trim() || 'Sem categoria') + ' · ' + (item.video ? 'Vídeo adicionado' : 'Sem vídeo');
  }

  function updateStats() {
    q('#stat-services').textContent = getPath(config, 'services.items')?.length ?? 0;
    q('#stat-projects').textContent = getPath(config, 'portfolio.items')?.length ?? 0;
    q('#stat-faqs').textContent = getPath(config, 'faq.items')?.length ?? 0;
  }

  function renderPackageEditor() {
    const select = q('#budget-package-select'), list = q('#package-options-list'), add = q('#add-package-option');
    if (!select || !list || !add) return;
    const packages = Array.isArray(config?.budget?.packages) ? config.budget.packages : [];
    const previous = select.value;
    select.replaceChildren(...packages.map((item, index) => new Option(item.name || 'Pacote ' + (index + 1), String(index))));
    select.disabled = packages.length === 0;
    add.disabled = packages.length === 0;
    if (!packages.length) {
      list.replaceChildren();
      q('#package-options-title').textContent = 'Nenhum pacote cadastrado';
      return;
    }
    const selectedIndex = packages[Number(previous)] ? Number(previous) : 0;
    select.value = String(selectedIndex);
    const selectedPackage = packages[selectedIndex];
    const path = 'budget.packages.' + selectedIndex + '.options';
    list.dataset.stringList = path;
    add.dataset.addString = path;
    q('#package-options-title').textContent = 'Opções para ' + (selectedPackage.name || 'este pacote');
    renderStringList(list, path);
  }

  function renderStringList(container, pathOverride) {
    const path = pathOverride || container.dataset.stringList;
    const list = getPath(config, path);
    const values = Array.isArray(list) ? list : [];
    container.innerHTML = values.map((value, index) =>
      '<div class="repeat-row">' +
        '<input type="text" value="' + esc(value) + '" data-string-path="' + esc(path) + '" data-index="' + index + '">' +
        '<div class="repeat-actions">' +
          '<button class="icon-btn" type="button" data-move-string="up" data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Subir">↑</button>' +
          '<button class="icon-btn" type="button" data-move-string="down" data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Descer">↓</button>' +
          '<button class="icon-btn danger-icon" type="button" data-remove-string data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Remover">×</button>' +
        '</div>' +
      '</div>'
    ).join('');
  }

  function renderObjectList(container) {
    const path = container.dataset.objectList;
    const template = container.dataset.template;
    const list = getPath(config, path);
    const values = Array.isArray(list) ? list : [];

    container.innerHTML = values.map((item, index) => {
      const controls =
        '<div class="card-actions">' +
          '<button class="icon-btn" type="button" data-move-item="up" data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Subir">↑</button>' +
          '<button class="icon-btn" type="button" data-move-item="down" data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Descer">↓</button>' +
          '<button class="icon-btn danger-icon" type="button" data-remove-item data-list-path="' + esc(path) + '" data-index="' + index + '" aria-label="Excluir">×</button>' +
        '</div>';

      if (template === 'service') {
        return '<article class="repeat-card">' + controls +
          '<span class="card-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          objectInput(path, index, 'title', 'Nome do serviço', item.title) +
          serviceCategoryField(path, index, item.category) +
          objectTextarea(path, index, 'description', 'Descrição', item.description, 3) +
        '</article>';
      }

      if (template === 'simple') {
        return '<article class="repeat-card">' + controls +
          '<span class="card-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          objectInput(path, index, 'title', 'Título', item.title) +
          objectTextarea(path, index, 'text', 'Texto', item.text, 3) +
        '</article>';
      }

      if (template === 'faq') {
        return '<article class="repeat-card">' + controls +
          '<span class="card-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          objectInput(path, index, 'question', 'Pergunta', item.question) +
          objectTextarea(path, index, 'answer', 'Resposta', item.answer, 4) +
        '</article>';
      }

      if (template === 'portfolio') {
        return '<article class="repeat-card portfolio-editor" data-project-index="' + index + '">' +
          '<details class="project-editor-details"' + (index === 0 ? ' open' : '') + '>' +
          '<summary class="project-editor-summary"><span class="project-editor-thumbnail">' +
          (item.image && /^(https?:\/\/|assets\/)/i.test(item.image) ? '<img src="' + esc(item.image) + '" alt="">' : '▶') +
          '</span><span class="project-editor-copy"><strong>' + esc(item.title || 'Novo trabalho') + '</strong><small>' + esc(item.category || 'Sem categoria') + ' · ' + (item.video ? 'Vídeo adicionado' : 'Sem vídeo') + '</small></span><span class="project-editor-arrow" aria-hidden="true">⌄</span></summary>' +
          '<div class="project-editor-body">' + controls +
          '<span class="card-index">' + String(index + 1).padStart(2, '0') + '</span>' +
          '<div class="form-grid two">' +
            objectInput(path, index, 'title', 'Nome do trabalho', item.title) +
            '<label><span>Categoria</span><input type="text" list="portfolio-category-options" value="' + esc(item.category || '') + '" data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="category" placeholder="Ex.: Eventos"></label>' +
          '</div>' +
          objectTextarea(path, index, 'story', 'Descrição do trabalho', item.story, 4) +
          '<details class="advanced-fields"><summary>Mais detalhes (opcional)</summary><div class="form-grid two">' +
            objectInput(path, index, 'subtitle', 'Subtítulo', item.subtitle) +
            objectInput(path, index, 'id', 'Identificador do projeto', item.id || String(index + 1)) +
          '</div></details>' +
          '<div class="upload-field compact">' +
            '<div><span>Imagem de capa</span><small>Essa imagem aparece antes do vídeo.</small></div>' +
            '<input type="text" aria-label="Endereço da imagem de capa" value="' + esc(item.image || '') + '" data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="image">' +
            '<label class="btn file-btn small">Enviar imagem<input type="file" accept="image/*" data-upload-object="' + esc(path) + '" data-index="' + index + '" data-key="image"></label>' +
          '</div>' +
          (item.image ? '<img class="image-preview" src="' + esc(item.image) + '" alt="Prévia do projeto">' : '') +
          '<div class="upload-field compact video-upload-field">' +
            '<div><span>Vídeo do projeto</span><small><b>YouTube não listado recomendado.</b> Cole o link; MP4/WebM curto continua como alternativa.</small></div>' +
            '<input type="url" aria-label="Endereço do vídeo" value="' + esc(item.video || '') + '" placeholder="https://youtu.be/SEU_VIDEO" data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="video">' +
            '<div class="media-actions">' +
              '<button class="btn small" type="button" data-preview-object="' + esc(path) + '" data-index="' + index + '" data-key="video">Testar vídeo</button>' +
              '<label class="btn file-btn small">MP4/WebM<input type="file" accept="video/mp4,video/webm,.mp4,.webm" data-upload-object="' + esc(path) + '" data-index="' + index + '" data-key="video"></label>' +
            '</div>' +
          '</div>' +
          (item.video ? '<div class="video-linked"><span>Vídeo configurado</span><small>O botão ▶ aparecerá nesse projeto no site.</small></div>' : '') +
          '</div></details></article>';
      }

      return '';
    }).join('');
  }

  function objectInput(path, index, key, label, value) {
    return '<label><span>' + esc(label) + '</span><input type="text" value="' + esc(value || '') + '" data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="' + esc(key) + '"></label>';
  }

  function serviceCategoryField(path, index, value) {
    const categories = getServiceCategories();
    const selected = categories.includes(value) ? value : '';
    return '<label><span>Categoria</span><select data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="category">' +
      categories.map(category => '<option value="' + esc(category) + '"' + (selected === category ? ' selected' : '') + '>' + esc(categoryLabel(category)) + '</option>').join('') +
      '</select></label>';
  }

  function populateNewServiceCategorySelect(selectedValue) {
    const select = q('#new-service-category');
    if (!select) return;
    const current = selectedValue ?? select.value;
    select.replaceChildren(new Option('Selecione a categoria', ''), ...getServiceCategories().map(category =>
      new Option(categoryLabel(category), category)
    ));
    select.value = getServiceCategories().includes(current) ? current : '';
  }

  function objectTextarea(path, index, key, label, value, rows) {
    return '<label><span>' + esc(label) + '</span><textarea rows="' + rows + '" data-object-path="' + esc(path) + '" data-index="' + index + '" data-key="' + esc(key) + '">' + esc(value || '') + '</textarea></label>';
  }

  function onFieldInput(event) {
    if (!config) return;
    const target = event.target;

    if (target.dataset.adminRole && event.type === 'change') {
      changeAdminRole(target.dataset.adminRole, target.value);
      return;
    }

    if (target.dataset.path) {
      const value = target.type === 'checkbox' ? target.checked : target.value;
      setPath(config, target.dataset.path, value);
      if (['showreel.cover', 'about.image'].includes(target.dataset.path)) refreshMediaPreviews();
      markDirty();
      return;
    }

    if (target.dataset.stringPath) {
      const list = getPath(config, target.dataset.stringPath);
      if (Array.isArray(list)) {
        list[Number(target.dataset.index)] = target.value;
        markDirty();
      }
      return;
    }

    if (target.dataset.objectPath) {
      const list = getPath(config, target.dataset.objectPath);
      const item = Array.isArray(list) ? list[Number(target.dataset.index)] : null;
      if (item) {
        item[target.dataset.key] = target.value;
        updateProjectSummary(target.closest('.portfolio-editor'));
        markDirty();
      }
    }
  }

  async function onDynamicClick(event) {
    const shortcut = event.target.closest('[data-open-panel]');
    if (shortcut) {
      const destination = shortcut.dataset.openPanel;
      if (q('.nav-item[data-panel="' + cssEscape(destination) + '"]')) activatePanel(destination);
      return;
    }

    const addString = event.target.closest('[data-add-string]');
    if (addString) {
      const path = addString.dataset.addString;
      let list = getPath(config, path);
      if (!Array.isArray(list)) {
        list = [];
        setPath(config, path, list);
      }
      list.push('');
      renderStringList(q('[data-string-list="' + cssEscape(path) + '"]'));
      markDirty();
      return;
    }

    const removeString = event.target.closest('[data-remove-string]');
    if (removeString) {
      if (!window.confirm('Excluir esta opção do formulário?')) return;
      const list = getPath(config, removeString.dataset.listPath);
      list?.splice(Number(removeString.dataset.index), 1);
      renderStringList(q('[data-string-list="' + cssEscape(removeString.dataset.listPath) + '"]'));
      markDirty();
      return;
    }

    const moveString = event.target.closest('[data-move-string]');
    if (moveString) {
      moveArrayItem(moveString.dataset.listPath, Number(moveString.dataset.index), moveString.dataset.moveString);
      renderStringList(q('[data-string-list="' + cssEscape(moveString.dataset.listPath) + '"]'));
      return;
    }

    const addItem = event.target.closest('[data-add-item]');
    if (addItem) {
      addObjectItem(addItem.dataset.addItem);
      return;
    }

    const removeItem = event.target.closest('[data-remove-item]');
    if (removeItem) {
      const path = removeItem.dataset.listPath;
      if (!window.confirm('Excluir este item? Ele só será removido do site após salvar e publicar.')) return;
      const list = getPath(config, path);
      list?.splice(Number(removeItem.dataset.index), 1);
      renderObjectList(q('[data-object-list="' + cssEscape(path) + '"]'));
      updateStats();
      filterProjectCards();
      markDirty();
      return;
    }

    const moveItem = event.target.closest('[data-move-item]');
    if (moveItem) {
      const path = moveItem.dataset.listPath;
      moveArrayItem(path, Number(moveItem.dataset.index), moveItem.dataset.moveItem);
      renderObjectList(q('[data-object-list="' + cssEscape(path) + '"]'));
      filterProjectCards();
      return;
    }

    const previewPath = event.target.closest('[data-preview-path]');
    if (previewPath) {
      const value = getPath(config, previewPath.dataset.previewPath);
      openMediaPreview(value);
      return;
    }

    const previewObject = event.target.closest('[data-preview-object]');
    if (previewObject) {
      const list = getPath(config, previewObject.dataset.previewObject);
      const item = Array.isArray(list) ? list[Number(previewObject.dataset.index)] : null;
      openMediaPreview(item?.[previewObject.dataset.key]);
      return;
    }

    const adminDelete = event.target.closest('[data-admin-delete]');
    if (adminDelete) {
      await deleteAdmin(adminDelete.dataset.adminDelete);
      return;
    }

    const adminToggle = event.target.closest('[data-admin-toggle]');
    if (adminToggle) {
      await toggleAdmin(adminToggle.dataset.adminToggle, adminToggle.dataset.active !== 'true');
      return;
    }

    const adminRole = event.target.closest('[data-admin-role]');
    if (adminRole) {
      await changeAdminRole(adminRole.dataset.adminRole, adminRole.value);
      return;
    }
  }

  function createServiceCategory(event) {
    event.preventDefault();
    if (!config) return;
    const input = q('#service-category-name');
    const requestedName = input?.value.trim() || '';
    if (!requestedName) {
      input?.focus();
      return;
    }
    const categories = getServiceCategories();
    const existing = categories.find(item => item.toLowerCase() === requestedName.toLowerCase());
    const dialog = q('#service-category-dialog');
    if (existing) {
      populateNewServiceCategorySelect(existing);
      q('#new-service-category').value = existing;
      dialog?.close();
      q('#service-category-form')?.reset();
      showStatus('Essa categoria já existe; ela foi selecionada no cadastro.', 'info');
      return;
    }

    categories.push(requestedName);
    setPath(config, 'services.categories', categories);
    if (!Array.isArray(config.budget?.packages)) setPath(config, 'budget.packages', []);
    const packages = config.budget.packages;
    const packageExists = packages.some(item => String(item?.name || '').trim().toLowerCase() === requestedName.toLowerCase());
    if (!packageExists) {
      packages.push({ id: uniquePackageId(requestedName, packages), name: requestedName, options: [] });
    }

    renderObjectList(q('[data-object-list="services.items"]'));
    populateNewServiceCategorySelect(requestedName);
    renderPackageEditor();
    markDirty();
    q('#service-category-form')?.reset();
    dialog?.close();
    showStatus('Categoria criada e pacote vazio adicionado em Contato e orçamento. Adicione as opções do pacote lá e salve para publicar.', 'success', 8000);
  }

  function addServiceToCatalog(event) {
    event.preventDefault();
    if (!config) return;
    const form = event.currentTarget;
    const titleField = q('#new-service-title', form);
    const categoryField = q('#new-service-category', form);
    const descriptionField = q('#new-service-description', form);
    const title = titleField?.value.trim() || '';
    const category = categoryField?.value || '';
    const description = descriptionField?.value.trim() || '';
    if (!title || !category || !description) {
      form.reportValidity();
      return;
    }
    if (!Array.isArray(config.services?.items)) setPath(config, 'services.items', []);
    config.services.items.push({ title, category, description });
    renderObjectList(q('[data-object-list="services.items"]'));
    updateStats();
    markDirty();
    form.reset();
    titleField?.focus();
    showStatus('Serviço adicionado à vitrine. Clique em Salvar e publicar para publicar as alterações.', 'success', 7000);
  }

  function addObjectItem(path) {
    let list = getPath(config, path);
    if (!Array.isArray(list)) {
      list = [];
      setPath(config, path, list);
    }

    if (path === 'services.items') list.push({ title: '', description: '', category: 'Outros serviços' });
    else if (path === 'portfolio.items') list.push({
      id: String(Date.now()), category: '', title: '', subtitle: '', image: '', video: '', story: ''
    });
    else if (path === 'faq.items') list.push({ question: 'Nova pergunta?', answer: 'Digite a resposta.' });
    else list.push({ title: 'Novo item', text: 'Digite o texto.' });

    renderObjectList(q('[data-object-list="' + cssEscape(path) + '"]'));
    updateStats();
    markDirty();
    if (path === 'services.items') {
      const cards = qa('[data-object-list="services.items"] .repeat-card');
      const latest = cards[cards.length - 1];
      q('[data-key="title"]', latest)?.focus();
      latest?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
    if (path === 'portfolio.items') {
      const search = q('#project-search');
      if (search) search.value = '';
      const cards = qa('#project-list .portfolio-editor');
      qa('.project-editor-details').forEach(item => { item.open = false; });
      const latest = cards[cards.length - 1];
      const detail = q('.project-editor-details', latest);
      if (detail) detail.open = true;
      filterProjectCards();
      q('[data-key="title"]', latest)?.focus();
      latest?.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }
  }

  function moveArrayItem(path, index, direction) {
    const list = getPath(config, path);
    if (!Array.isArray(list)) return;
    const target = direction === 'up' ? index - 1 : index + 1;
    if (target < 0 || target >= list.length) return;
    [list[index], list[target]] = [list[target], list[index]];
    markDirty();
  }

  function cssEscape(value) {
    return String(value).replace(/"/g, '\\"');
  }

  async function saveConfig() {
    if (!dirty || !config || saving) return;
    if (activeUploads > 0) { showStatus('Aguarde o envio da imagem ou do vídeo antes de publicar.', 'error', 7000); return; }
    const packages = Array.isArray(config?.budget?.packages) ? config.budget.packages : [];
    const invalidPackage = packages.findIndex(item => !String(item?.name || '').trim() ||
      !Array.isArray(item?.options) || !item.options.some(option => String(option || '').trim()));
    if (invalidPackage !== -1) {
      activatePanel('contact');
      renderPackageEditor();
      q('#budget-package-select').value = String(invalidPackage);
      renderPackageEditor();
      q('#add-package-option').focus();
      showStatus('Cada pacote precisa ter um nome e pelo menos uma opção antes de publicar.', 'error', 8000);
      return;
    }
    const services = getPath(config, 'services.items') || [];
    qa('[data-object-path="services.items"]').forEach(field => {
      const item = services[Number(field.dataset.index)];
      if (item && ['title', 'description', 'category'].includes(field.dataset.key)) item[field.dataset.key] = field.value;
    });
    const incomplete = services.findIndex(item => {
      const title = String(item.title || '').trim();
      const description = String(item.description || '').trim();
      return !title || !description || title === 'Novo serviço' || description === 'Descreva este serviço.';
    });
    if (incomplete !== -1) {
      activatePanel('services');
      const card = qa('[data-object-list="services.items"] .repeat-card')[incomplete];
      const item = services[incomplete];
      const title = String(item.title || '').trim();
      q('[data-key="' + (!title || title === 'Novo serviço' ? 'title' : 'description') + '"]', card)?.focus();
      card?.scrollIntoView({ behavior: 'smooth', block: 'center' });
      showStatus('Preencha o nome e a descrição do serviço ' + (incomplete + 1) + ' antes de publicar.', 'error', 8000);
      return;
    }
    const projects = getPath(config, 'portfolio.items') || [];
    const missing = projects.findIndex(item => !String(item.title || '').trim() || !String(item.category || '').trim());
    if (missing !== -1) {
      activatePanel('portfolio');
      const search = q('#project-search');
      if (search) search.value = '';
      filterProjectCards();
      const card = qa('#project-list .portfolio-editor')[missing];
      if (card) { q('.project-editor-details', card).open = true; q('[data-key="' + (!String(projects[missing].title || '').trim() ? 'title' : 'category') + '"]', card)?.focus(); }
      showStatus('Informe nome e categoria do trabalho antes de publicar.', 'error', 8000);
      return;
    }

    const ids = new Set(['showreel']);
    for (const [index, project] of projects.entries()) {
      const id = String(project.id || index + 1);
      if (ids.has(id)) {
        activatePanel('portfolio');
        const search = q('#project-search');
        if (search) search.value = '';
        filterProjectCards();
        const card = qa('#project-list .portfolio-editor')[index];
        card?.querySelectorAll('details').forEach(el => { el.open = true; });
        card?.querySelector('[data-key="id"]')?.focus();
        showStatus('O identificador do trabalho ' + (index + 1) + ' já está em uso. Escolha um identificador único em Mais detalhes.', 'error', 0);
        return;
      }
      ids.add(id);
    }
    const invalidVideos = validateVideoConfig();
    if (invalidVideos.length) {
      showStatus('Corrija o link de vídeo em: ' + invalidVideos.join(', ') + '.', 'error', 8000);
      return;
    }

    saving = true;
    setDirty(true);
    const publishing = deepClone(config);
    saveBtn.disabled = true;
    if (mobileSaveBtn) mobileSaveBtn.disabled = true;
    saveBtn.textContent = 'Publicando…';
    if (mobileSaveBtn) mobileSaveBtn.textContent = 'Publicando…';
    showStatus('Salvando e publicando alterações…', 'info', 0);

    let data;
    try {
      const result = await client
        .rpc('stoski_publish', { expected_revision: revision, content: publishing })
        .single();
      if (result.error) throw result.error;
      data = result.data;
      if (!data?.data || data.revision == null) throw new Error('invalid_response');
    } catch (error) {
      storeLocalDraft();
      const conflict = /revision|conflict|conflito/i.test(error?.message || '');
      showStatus(conflict
        ? 'O site mudou desde a última leitura. Guarde suas alterações e recarregue a página para comparar as versões.'
        : 'Não foi possível confirmar a publicação. Verifique a conexão e o site antes de tentar novamente.', 'error', 0);
      return;
    } finally {
      saveBtn.textContent = 'Salvar e publicar';
      if (mobileSaveBtn) mobileSaveBtn.textContent = 'Salvar e publicar';
      saving = false;
      setDirty(dirty);
    }

    const moreChanges = JSON.stringify(config) !== JSON.stringify(publishing);
    savedConfig = deepClone(data.data);
    revision = data.revision;
    if (moreChanges) {
      markDirty();
      showStatus('Publicado! As alterações feitas durante o envio continuam pendentes. Publique novamente para incluí-las.', 'success', 9000);
    } else {
      config = deepClone(data.data);
      renderAll();
      setDirty(false);
      clearLocalDraft();
      showStatus('Publicado com sucesso. Abra Ver página para conferir o resultado.', 'success', 7000);
    }
  }

  async function uploadFile(file, targetPath, objectMeta = null) {
    if (!file) return;

    const isImage = file.type.startsWith('image/');
    const isVideo = ['video/mp4', 'video/webm'].includes(file.type);
    if (!isImage && !isVideo) {
      showStatus('Formato não permitido. Use imagem, MP4 ou WebM.', 'error');
      return;
    }

    const maxBytes = isVideo ? 50 * 1024 * 1024 : 10 * 1024 * 1024;
    if (file.size > maxBytes) {
      showStatus(isVideo ? 'O vídeo deve ter no máximo 50 MB.' : 'A imagem deve ter no máximo 10 MB.', 'error');
      return;
    }

    const ext = (file.name.split('.').pop() || (isVideo ? 'mp4' : 'jpg')).replace(/[^a-z0-9]/gi, '').toLowerCase();
    const allowedExt = isVideo ? ['mp4','webm'] : ['jpg','jpeg','png','webp','avif'];
    if (!allowedExt.includes(ext)) {
      showStatus('Extensão de arquivo não permitida.', 'error');
      return;
    }

    const base = file.name.replace(/\.[^.]+$/, '').replace(/[^a-z0-9_-]+/gi, '-').slice(0, 70) || (isVideo ? 'video' : 'imagem');
    const folder = isVideo ? 'uploads/videos/' : 'uploads/images/';
    const path = folder + Date.now() + '-' + base + '.' + ext;

    if (saving) {
      showStatus('Aguarde o fim da publicação e selecione o arquivo novamente.', 'info');
      return;
    }
    // O índice pode mudar enquanto o arquivo é enviado.
    const target = objectMeta ? getPath(config, objectMeta.path)?.[objectMeta.index] : config;
    const original = objectMeta ? target?.[objectMeta.key] : getPath(config, targetPath);
    if (!target) return;
    activeUploads++;
    setDirty(dirty);
    try {
    showStatus(isVideo ? 'Enviando vídeo…' : 'Enviando imagem…', 'info', 0);
    const { error } = await client.storage.from('stoski-media').upload(path, file, {
      cacheControl: '86400',
      upsert: false,
      contentType: file.type
    });

    if (error) {
      showStatus('O envio falhou. Confira o formato, o tamanho e sua conexão antes de tentar novamente.', 'error', 0);
      return;
    }

    const { data } = client.storage.from('stoski-media').getPublicUrl(path);
    const publicUrl = data?.publicUrl;
    if (!publicUrl) {
      showStatus('Upload concluído, mas não foi possível obter a URL.', 'error');
      return;
    }

    if (objectMeta) {
      const list = getPath(config, objectMeta.path);
      if (!list?.includes(target) || target[objectMeta.key] !== original) {
        showStatus('O projeto foi removido ou a mídia mudou durante o envio. O arquivo não foi vinculado.', 'error', 0);
        return;
      }
      target[objectMeta.key] = publicUrl;
      renderObjectList(q('[data-object-list="' + cssEscape(objectMeta.path) + '"]'));
    } else {
      if (config !== target || getPath(config, targetPath) !== original) {
        showStatus('A mídia mudou durante o envio. O arquivo não foi vinculado.', 'error', 0);
        return;
      }
      setPath(config, targetPath, publicUrl);
      const input = q('[data-path="' + cssEscape(targetPath) + '"]');
      if (input) input.value = publicUrl;
    }

    markDirty();
    refreshMediaPreviews();
    showStatus((isVideo ? 'Vídeo' : 'Imagem') + ' enviado. Clique em “Salvar e publicar” para aplicar.', 'success');
    } catch (_) {
      showStatus('Não foi possível concluir o envio. Verifique a conexão e tente novamente.', 'error', 0);
    } finally {
      activeUploads = Math.max(0, activeUploads - 1);
      setDirty(dirty);
    }
  }

  document.addEventListener('change', async event => {
    const target = event.target;
    if (target.dataset.uploadTarget) {
      await uploadFile(target.files?.[0], target.dataset.uploadTarget);
      target.value = '';
    }
    if (target.dataset.uploadObject) {
      await uploadFile(target.files?.[0], null, {
        path: target.dataset.uploadObject,
        index: Number(target.dataset.index),
        key: target.dataset.key
      });
      target.value = '';
    }
  });

  function normalizeVideoUrl(raw) {
    const value = String(raw || '').trim();
    if (!value) return { type: 'none', url: '' };

    try {
      const url = new URL(value);
      const host = url.hostname.toLowerCase();
      const youtubeHost = host === 'youtu.be' || host === 'youtube.com' || host.endsWith('.youtube.com');
      const vimeoHost = host === 'vimeo.com' || host.endsWith('.vimeo.com');

      if (youtubeHost) {
        let id = '';
        if (host === 'youtu.be') id = url.pathname.split('/').filter(Boolean)[0] || '';
        else {
          if (url.pathname === '/watch') id = url.searchParams.get('v') || '';
          const parts = url.pathname.split('/').filter(Boolean);
          if (['shorts','embed','live'].includes(parts[0])) id = parts[1] || id;
        }
        if (/^[A-Za-z0-9_-]{6,20}$/.test(id)) {
          return { type: 'embed', url: 'https://www.youtube-nocookie.com/embed/' + encodeURIComponent(id) + '?autoplay=1&playsinline=1&rel=0' };
        }
        return { type: 'invalid', url: '' };
      }

      if (vimeoHost) {
        const parts = url.pathname.split('/').filter(Boolean);
        const id = parts.find(part => /^\d+$/.test(part));
        if (id) return { type: 'embed', url: 'https://player.vimeo.com/video/' + encodeURIComponent(id) + '?autoplay=1&playsinline=1&dnt=1' };
        return { type: 'invalid', url: '' };
      }

      if (['http:','https:'].includes(url.protocol)) return { type: 'file', url: url.href };
    } catch (_) {}

    return { type: 'invalid', url: '' };
  }

  function validateVideoConfig() {
    const invalid = [];

    const showreel = getPath(config, 'showreel.video');
    if (showreel && normalizeVideoUrl(showreel).type === 'invalid') invalid.push('Showreel');

    const projects = getPath(config, 'portfolio.items');
    if (Array.isArray(projects)) {
      projects.forEach((item, index) => {
        if (item?.video && normalizeVideoUrl(item.video).type === 'invalid') {
          invalid.push(item.title || ('Projeto ' + (index + 1)));
        }
      });
    }

    return invalid;
  }

  function closeMediaPreview() {
    const dialog = q('#media-preview-dialog');
    const video = q('#admin-video-preview');
    const frame = q('#admin-video-embed');
    if (video) {
      try { video.pause(); } catch (_) {}
      video.removeAttribute('src');
      video.load();
      video.hidden = true;
    }
    if (frame) {
      frame.src = 'about:blank';
      frame.hidden = true;
    }
    if (dialog?.open) dialog.close();
  }

  function openMediaPreview(raw) {
    const dialog = q('#media-preview-dialog');
    const video = q('#admin-video-preview');
    const frame = q('#admin-video-embed');
    const error = q('#admin-video-error');
    const parsed = normalizeVideoUrl(raw);

    if (!dialog || !video || !frame || !error) return;

    video.hidden = true;
    frame.hidden = true;
    error.hidden = true;
    error.textContent = '';

    if (parsed.type === 'embed') {
      frame.src = parsed.url;
      frame.hidden = false;
    } else if (parsed.type === 'file') {
      video.src = parsed.url;
      video.hidden = false;
    } else {
      error.textContent = parsed.type === 'none'
        ? 'Cole ou envie um vídeo primeiro.'
        : 'Link de vídeo inválido. Use YouTube, Vimeo ou um link direto de MP4/WebM.';
      error.hidden = false;
    }

    dialog.showModal();
  }

  async function loadAdmins() {
    if (!currentAdmin || currentAdmin.role !== 'owner') return;
    const list = q('#admin-list');
    const { data, error } = await client
      .from('stoski_admins')
      .select('id,user_id,email,name,role,active,created_at')
      .order('created_at', { ascending: true });

    if (error) {
      list.innerHTML = '<p class="empty">Não foi possível carregar administradores.</p>';
      return;
    }

    list.innerHTML = (data || []).map(item =>
      '<article class="admin-row">' +
        '<div class="admin-identity"><strong>' + esc(item.name || 'Administrador') + '</strong><span>' + esc(item.email) + '</span></div>' +
        '<select aria-label="Perfil de acesso" data-admin-role="' + esc(item.id) + '" ' + (item.user_id === currentUser.id ? 'disabled' : '') + '>' +
          '<option value="editor"' + (item.role === 'editor' ? ' selected' : '') + '>Editor</option>' +
          '<option value="owner"' + (item.role === 'owner' ? ' selected' : '') + '>Proprietário</option>' +
        '</select>' +
        '<button class="btn small" type="button" data-admin-toggle="' + esc(item.id) + '" data-active="' + item.active + '" ' + (item.user_id === currentUser.id ? 'disabled' : '') + '>' +
          (item.active ? 'Desativar' : 'Ativar') +
        '</button>' +
        '<button class="icon-btn danger-icon" type="button" data-admin-delete="' + esc(item.id) + '" ' + (item.user_id === currentUser.id ? 'disabled' : '') + ' aria-label="Excluir">×</button>' +
      '</article>'
    ).join('');
  }

  function openAdminDialog() {
    q('#admin-name-input').value = '';
    q('#admin-email-input').value = '';
    q('#admin-role-input').value = 'editor';
    q('#admin-dialog').showModal();
  }

  async function addAdmin(event) {
    event.preventDefault();
    const name = q('#admin-name-input').value.trim();
    const email = q('#admin-email-input').value.trim().toLowerCase();
    const role = q('#admin-role-input').value;
    if (!email) return;

    const { error } = await client.from('stoski_admins').insert({
      name,
      email,
      role,
      active: true
    });

    if (error) {
      showStatus('Não foi possível adicionar a conta. Confira o e-mail e as permissões.', 'error');
      return;
    }

    q('#admin-dialog').close();
    await loadAdmins();
    showStatus('Administrador adicionado. Ele pode criar a conta usando esse mesmo e-mail.', 'success', 7000);
  }

  async function deleteAdmin(id) {
    if (!window.confirm('Remover este administrador?')) return;
    const { error } = await client.from('stoski_admins').delete().eq('id', id);
    if (error) showStatus('Não foi possível alterar o acesso. Confira as permissões e tente novamente.', 'error');
    else {
      await loadAdmins();
      showStatus('Administrador removido.', 'success');
    }
  }

  async function toggleAdmin(id, active) {
    const { error } = await client.from('stoski_admins').update({ active, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) showStatus('Não foi possível alterar o acesso. Confira as permissões e tente novamente.', 'error');
    else await loadAdmins();
  }

  async function changeAdminRole(id, role) {
    const { error } = await client.from('stoski_admins').update({ role, updated_at: new Date().toISOString() }).eq('id', id);
    if (error) showStatus('Não foi possível alterar o acesso. Confira as permissões e tente novamente.', 'error');
    else {
      await loadAdmins();
      showStatus('Permissão atualizada.', 'success');
    }
  }

  function activatePanel(name) {
    document.body.dataset.panel = name;
    if (name === 'deliveries') {
      const frame = q('#deliveries-frame');
      if (frame && !frame.getAttribute('src')) frame.setAttribute('src', frame.dataset.src);
    }
    qa('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.panel === name));
    qa('.panel').forEach(panel => panel.classList.toggle('active', panel.dataset.panelId === name));
    const active = q('.nav-item[data-panel="' + cssEscape(name) + '"]');
    const moreMenu = active?.closest('.nav-more');
    if (moreMenu) moreMenu.open = true;
    q('#panel-title').textContent = active?.lastChild?.textContent.trim() || active?.textContent.trim() || 'Painel';
    const page = ({ overview:'index.html', portfolio:'portfolio.html', videos:'portfolio.html', services:'servicos.html', faq:'servicos.html', process:'servicos.html', contact:'contato.html', about:'index.html', differentials:'index.html', sections:'index.html' })[name] || 'index.html';
    const previewLink = q('#panel-preview-link');
    if (previewLink) { previewLink.href = page; previewLink.setAttribute('aria-label', 'Abrir página do site correspondente a ' + name); }
    closeSidebar();
    window.scrollTo({ top: 0, behavior: 'smooth' });
  }

  function openSidebar() {
    q('#sidebar').classList.add('open');
    q('#sidebar-backdrop').classList.add('show');
    document.body.classList.add('sidebar-open');
  }

  function closeSidebar() {
    q('#sidebar').classList.remove('open');
    q('#sidebar-backdrop').classList.remove('show');
    document.body.classList.remove('sidebar-open');
  }

  init().catch(() => {
    showOnly('auth');
    setAuthStatus('Não foi possível abrir o painel. Confira sua conexão e recarregue a página.', 'error');
  });
})();
