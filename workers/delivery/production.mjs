import worker from './index.mjs';

const origin = 'https://stoski-films.infotech-io.com.br';
function configured(env) {
  return env.MEDIA && env.ASSETS &&
    env.SUPABASE_URL === 'https://yncspxfsvlqdnodlsosb.supabase.co' &&
    env.R2_BUCKET_NAME === 'stoski-films-privado' &&
    env.R2_ACCOUNT_ID === 'ee8efb887487e95113f2504587ff7846' &&
    env.SUPABASE_PUBLISHABLE_KEY?.startsWith('sb_publishable_') &&
    env.SUPABASE_SERVICE_KEY?.startsWith('sb_secret_') &&
    /^[0-9a-f]{64}$/i.test(env.PIN_PEPPER || '') &&
    env.R2_ACCESS_KEY_ID?.trim() && env.R2_SECRET_ACCESS_KEY?.trim();
}

const reject = status => new Response(null, { status, headers: {
  'Cache-Control': 'private, no-store', 'X-Frame-Options': 'DENY',
  'Strict-Transport-Security': 'max-age=31536000', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'",
}});

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    if (url.origin !== origin) return reject(403);
    if (!configured(env)) return reject(503);
    if (url.pathname.startsWith('/api/delivery/v1/')) return worker.fetch(request, env);
    if (!['GET','HEAD'].includes(request.method)) return reject(405);
    if (url.pathname === '/delivery') return Response.redirect(origin + '/delivery/', 308);
    if (!url.pathname.startsWith('/delivery/')) return reject(404);
    if (url.pathname === '/delivery/') url.pathname = '/delivery/index.html';
    return worker.fetch(new Request(url, { method:request.method }), env);
  },
  async scheduled(event, env) {
    if (!configured(env)) throw Error('Delivery is not configured');
    await worker.scheduled(event, env);
  },
};
