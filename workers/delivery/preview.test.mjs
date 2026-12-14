import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from './preview.mjs';
const origin='https://stoski-delivery-homolog.lucas-janoca.workers.dev';
test('homolog preview public and isolated from authenticated API',async()=>{
 const redir=await worker.fetch(new Request(origin+'/delivery-demo/'),{});assert.equal(redir.status,302);
 const page=await worker.fetch(new Request(origin+'/delivery-demo/?demo=youtube'),{});assert.equal(page.status,200);assert.match(await page.text(),/youtube-player/);assert.match(page.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
 const js=await worker.fetch(new Request(origin+'/delivery-demo/js/gallery.js'),{});assert.equal(js.status,200);
 const zip=await worker.fetch(new Request(origin+'/delivery-demo/sample.zip'),{});assert.equal(zip.status,200);assert.equal(zip.headers.get('Content-Type'),'application/zip');assert.equal(new DataView(await zip.arrayBuffer()).getUint32(0,true),0x04034b50);
 const denied=await worker.fetch(new Request(origin+'/api/delivery/v1/archive'),{});assert.equal(denied.status,401);
 const other=await worker.fetch(new Request('https://production.invalid/delivery-demo/sample.zip'),{});assert.equal(other.status,404);
});
