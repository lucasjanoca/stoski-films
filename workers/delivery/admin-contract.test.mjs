import assert from 'node:assert/strict';
import { test } from 'node:test';
import worker from './index.mjs';

test('admin contract: client fields, PIN enforcement, sanitized link listing, audit permissions', async t => {
  const eventId='00000000-0000-4000-8000-000000000001';
  const linkId='00000000-0000-4000-8000-000000000002';
  const expires=new Date(Date.now()+86400000).toISOString();
  const row={id:eventId,title:'Evento',client_id:'00000000-0000-4000-8000-000000000003',expires_at:expires,deleting:false};
  let role='owner', inserted;
  t.mock.method(globalThis,'fetch',async (input,options)=>{
    const url=new URL(input);const table=url.pathname.split('/').at(-1);
    if(table==='stoski_delivery_admin')return Response.json(role);
    if(table==='stoski_delivery_new_event'){
      inserted=JSON.parse(options.body);
      return Response.json(row);
    }
    if(table==='stoski_delivery_events')return Response.json([{...row,client:{name:'Cliente',email:'teste@example.invalid'}}]);
    if(table==='stoski_delivery_links')return Response.json([{id:linkId,expires_at:expires,revoked_at:null,pin_hash:'a'.repeat(64),token_hash:'b'.repeat(64)}]);
    if(table==='stoski_delivery_audit')return Response.json(options.method==='POST'?[]:[{id:1,event_id:eventId,action:'link_created',occurred_at:expires}]);
    throw Error(table);
  });
  const env={SUPABASE_URL:'https://db.example',SUPABASE_PUBLISHABLE_KEY:'fixture',SUPABASE_SERVICE_KEY:'fixture',PIN_PEPPER:'fixture-only'};
  async function call(path,method='GET',body){
    const response=await worker.fetch(new Request('https://preview.example/api/delivery/v1'+path,{method,headers:{Authorization:'Bearer test.jwt','Content-Type':'application/json'},body:body===undefined?undefined:JSON.stringify(body)}),env);
    return {status:response.status,body:await response.json()};
  }
  let res=await call('/admin/events','POST',{clientName:'Cliente',title:'Evento'});
  assert.equal(res.status,200);assert.equal(res.body.data.client_name,'Cliente');assert.equal(inserted.address,null);
  res=await call('/admin/events');assert.equal(res.body.data[0].client_email,'teste@example.invalid');assert.equal('client' in res.body.data[0],false);
  res=await call('/admin/events/'+eventId+'/links','POST',{require_pin:true});
  assert.equal(res.status,400);assert.equal(res.body.error.code,'INVALID_REQUEST');
  res=await call('/admin/events/'+eventId+'/links');
  assert.deepEqual(res.body.data,[{id:linkId,expires_at:expires,revoked_at:null,require_pin:true}]);
  res=await call('/admin/activity?event_id='+eventId);
  assert.equal(res.body.data[0].type,'link_created');
  delete env.PIN_PEPPER;
  res=await call('/admin/events/'+eventId+'/links','POST',{pin:'123456'});
  assert.equal(res.status,503);
  role=null;
  res=await call('/admin/events/'+eventId+'/links');assert.equal(res.status,403);
  res=await call('/admin/activity');assert.equal(res.status,403);
});
