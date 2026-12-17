// Integração com a sessão Supabase EXISTENTE do painel (/admin.html).
// Não cria login novo, não altera autenticação: apenas lê a sessão já persistida pelo supabase-js
// (mesma origem, mesma chave de armazenamento) e envia o access_token ao Worker como Bearer.
import { SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY } from './config.js?v=20261217-homologado';

export function createAdminAuth() {
  if (!window.supabase?.createClient) {
    const error = new Error('supabase_unavailable');
    error.code = 'supabase_unavailable';
    throw error;
  }
  const client = window.supabase.createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
    auth: { persistSession: true, autoRefreshToken: true, detectSessionInUrl: false, flowType: 'pkce' }
  });

  return {
    async session() {
      const { data } = await client.auth.getSession();
      return data?.session || null;
    },
    async getToken() {
      const { data } = await client.auth.getSession();
      return data?.session?.access_token || null;
    },
    /** Tenta renovar uma vez após 401. Retorna true se houver nova sessão. */
    async refresh() {
      try {
        const { data, error } = await client.auth.refreshSession();
        return !error && !!data?.session;
      } catch (_) { return false; }
    },
    onSignedOut(callback) {
      client.auth.onAuthStateChange(event => { if (event === 'SIGNED_OUT') callback(); });
    }
  };
}

/** Autenticação fictícia usada apenas no modo demonstração. */
export function createDemoAuth() {
  return {
    async session() { return { user: { email: 'henrique@demo.invalid' } }; },
    async getToken() { return null; },
    async refresh() { return false; },
    onSignedOut() {}
  };
}
