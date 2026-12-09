// Configuração do módulo administrativo de entregas.
// A chave abaixo é a chave PUBLICÁVEL do Supabase, já usada em js/admin.js. Ela não autoriza nada sozinha:
// o Worker valida o JWT do administrador e as permissões no servidor. Nenhum segredo deve entrar aqui.

export const SUPABASE_URL = 'https://yncspxfsvlqdnodlsosb.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_jALAHHuvrV5oxj2mugWTCQ_stD_vFyN';

// Rotas que ainda NÃO fazem parte do contrato acordado. Ficam desligadas até o backend confirmar.
// Veja "Alterações propostas no contrato" em delivery/FRONTEND-HANDOFF.md.
export const FEATURES = {
  eventLinksList: false,  // GET  /admin/events/:id/links
  activityLog: false,     // GET  /admin/activity?event_id=
  sendCrc32: false        // campo opcional checksum_crc32 em POST /admin/uploads/:id/complete
};

export const UPLOAD = {
  concurrency: 4,       // partes enviadas em paralelo
  urlBatch: 16,         // URLs pré-assinadas pedidas por chamada
  maxAttempts: 5,       // tentativas por parte (falhas de rede/5xx)
  pendingTtlDays: 7     // descarta registros locais de uploads interrompidos após N dias
};

export const STORAGE_ALERTS = { warn: 0.8, critical: 0.95 };
