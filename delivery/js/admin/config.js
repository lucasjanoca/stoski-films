// Configuração do módulo administrativo de entregas.
// A chave abaixo é a chave PUBLICÁVEL do Supabase, já usada em js/admin.js. Ela não autoriza nada sozinha:
// o Worker valida o JWT do administrador e as permissões no servidor. Nenhum segredo deve entrar aqui.

export const SUPABASE_URL = 'https://yncspxfsvlqdnodlsosb.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_jALAHHuvrV5oxj2mugWTCQ_stD_vFyN';

// Rotas confirmadas no Worker publicado; checksum CRC32 opcional segue desativado.
// Veja "Alterações propostas no contrato" em delivery/FRONTEND-HANDOFF.md.
export const FEATURES = {
  eventLinksList: true,  // GET  /admin/events/:id/links
  activityLog: true,     // GET  /admin/activity?event_id=
  sendCrc32: false        // campo opcional checksum_crc32 em POST /admin/uploads/:id/complete
};

export const UPLOAD = {
  concurrency: 4,       // partes enviadas em paralelo
  urlBatch: 16,         // URLs pré-assinadas pedidas por chamada
  maxAttempts: 5,       // tentativas por parte (falhas de rede/5xx)
  offlineRetryMs: 30000,     // sem conexão: nova tentativa automática
  completeTimeoutMs: 120000, // união das partes no R2
  pendingTtlDays: 7     // descarta registros locais de uploads interrompidos após N dias
};

export const STORAGE_ALERTS = { warn: 0.8, critical: 0.95 };
