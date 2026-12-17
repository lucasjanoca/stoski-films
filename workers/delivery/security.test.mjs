import assert from 'node:assert/strict';
import {test} from 'node:test';
import worker from './index.mjs';
const origin='https://preview.example',base='/api/delivery/v1';
test('rejects forged cross-site requests before database or R2 access',async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('must not reach provider');});
 for(const [method,path,headers] of [
  ['POST','/access/exchange',{Origin:'https://evil.invalid','Content-Type':'application/json'}],
  ['POST','/admin/events',{Origin:'https://evil.invalid',Authorization:'Bearer fake.jwt','Content-Type':'application/json'}],
  ['GET','/gallery',{'Sec-Fetch-Site':'cross-site',Cookie:'__Host-stoski_delivery='+'a'.repeat(64)}],
  ['OPTIONS','/admin/events',{Origin:'https://evil.invalid','Access-Control-Request-Method':'POST'}]
 ]){
  const response=await worker.fetch(new Request(origin+base+path,{method,headers,body:method==='POST'?'{}':undefined}),{});
  assert.equal(response.status,403);assert.equal(response.headers.get('Access-Control-Allow-Origin'),null);
  assert.equal((await response.json()).error.code,'ORIGIN_DENIED');
 }
 assert.equal(calls,0);
});
test('HTTP rejected, missing secret fails closed and no detail leaks',async t=>{
 let calls=0;t.mock.method(globalThis,'fetch',async()=>{calls++;throw Error('secret provider detail');});
 const insecure=await worker.fetch(new Request('http://preview.example'+base+'/session'),{});
 assert.equal(insecure.status,400);
 const res=await worker.fetch(new Request(origin+base+'/session',{headers:{Cookie:'__Host-stoski_delivery='+'a'.repeat(64)}}),{SUPABASE_URL:'https://db.example'});
 assert.equal(res.status,503);assert.equal((await res.json()).error.code,'DATABASE_UNAVAILABLE');
 assert.equal(calls,0);assert.equal(res.headers.get('Cache-Control'),'private, no-store');
 assert.match(res.headers.get('Content-Security-Policy'),/frame-ancestors 'none'/);
});
