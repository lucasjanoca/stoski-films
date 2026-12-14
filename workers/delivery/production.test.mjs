import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import worker from './production.mjs';
import { uploadUrl } from './s3.mjs';

const config = JSON.parse(readFileSync(new URL('./wrangler.production.json',import.meta.url)));
const origin = 'https://stoski-films.infotech-io.com.br';
const env = {
  ...config.vars, MEDIA:{}, ASSETS:{fetch: request => new Response(new URL(request.url).pathname)},
  SUPABASE_SERVICE_KEY: 'sb_secret_fixture', PIN_PEPPER:'a'.repeat(64),
  R2_ACCESS_KEY_ID:'fixture', R2_SECRET_ACCESS_KEY:'fixture',
};
test('produção falha fechada sem cada segredo ou binding, inclusive no cron',async () => {
  for (const key of [...config.secrets.required,'ASSETS','MEDIA',...Object.keys(config.vars)]) {
    const incomplete = {...env, [key]:undefined};
    for (const path of ['/delivery/','/api/delivery/v1/session']) {
      const res=await worker.fetch(new Request(origin+path),incomplete);
      assert.equal(res.status,503);
      assert.equal(await res.text(),'');
    }
    await assert.rejects(worker.scheduled({},incomplete));
  }
  for (const key of ['R2_ACCESS_KEY_ID','R2_SECRET_ACCESS_KEY','R2_ACCOUNT_ID','R2_BUCKET_NAME']) {
    await assert.rejects(uploadUrl({...env,[key]:''},{object_key:'fixture'},1,1,'test'),/signer unavailable/);
  }
});
test('produção só atende o domínio aprovado e entrega HTML privado sem cache',async () => {
  assert.equal(config.workers_dev,false);
  assert.equal(config.preview_urls,false);
  assert.equal(config.r2_buckets[0].bucket_name,env.R2_BUCKET_NAME);
  assert.equal((await worker.fetch(new Request('https://preview.example/delivery/'),env)).status,403);
  assert.equal((await worker.fetch(new Request(origin+'/'),env)).status,404);
  const res=await worker.fetch(new Request(origin+'/delivery/'),env);
  assert.equal(await res.text(),'/delivery/index.html');
  assert.equal(res.headers.get('cache-control'),'private, no-store');
  assert.equal(res.headers.get('referrer-policy'),'no-referrer');
});
