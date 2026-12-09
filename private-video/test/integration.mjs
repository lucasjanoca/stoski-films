import {test,before,after,beforeEach} from 'node:test';
import assert from 'node:assert/strict';
import {readFile,readdir} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import pg from 'pg';
import {build} from 'esbuild';
import {createHash} from 'node:crypto';
import {AwsClient} from 'aws4fetch';
import {ZipReader,Uint8ArrayReader,Uint8ArrayWriter} from '@zip.js/zip.js/index-native.js';
import {Miniflare,convertV4MiniflareOptions} from 'miniflare';
import {hash,passwordHash,randomToken} from '../src/worker.mjs';
const connectionString=process.env.TEST_DATABASE_URL||'postgres://postgres@127.0.0.1:55439/stoski_video_test';
if(new URL(connectionString).pathname!=='/stoski_video_test')throw new Error('Refusing to modify a non-test database');
const pool=new pg.Pool({connectionString,max:16});let mf,bucket;
const A='11111111-1111-4111-8111-111111111111',B='22222222-2222-4222-8222-222222222222';
const user='33333333-3333-4333-8333-333333333333',session='44444444-4444-4444-8444-444444444444';
const identity={user_id:user,session_id:session,aal:'aal2'};
const password='test-only-password-not-a-real-secret';
const testExpiry=Math.floor(Date.now()/1000)+3600;
const token=aal=>`test.${Buffer.from(JSON.stringify({sub:user,session_id:session,aal,exp:testExpiry})).toString('base64url')}.test`;
const adminCookie=()=>`__Host-stoski_admin=${token('aal2')}`;
async function rpc(op,p={},role='service_role'){
  const client=await pool.connect();try{await client.query('begin');await client.query(`set local role ${role}`);const {rows}=await client.query('select public.stoski_video_rpc($1,$2) as value',[op,p]);await client.query('commit');return rows[0].value;}catch(e){await client.query('rollback');throw e;}finally{client.release();}
}
const run=(op,p={})=>rpc(op,{...p,...identity});
async function outbound(req){
  const u=new URL(req.url);
  if(u.hostname==='challenges.cloudflare.com'){
    const b=await req.json();
    if(b.response==='upstream-error')return new Response('failed',{status:503});
    return Response.json({success:!['invalid','replay'].includes(b.response),hostname:b.response==='wrong-host'?'other.test':'private.test',action:b.response==='wrong-action'?'signup':b.response?.startsWith('admin')?'admin_login':'event_login'});
  }
  if(u.pathname==='/auth/v1/user'){
    const t=req.headers.get('authorization')?.slice(7);if(![token('aal1'),token('aal2')].includes(t))return Response.json({}, {status:401});
    return Response.json({id:user,factors:[]});
  }
  if(u.pathname==='/auth/v1/token')return Response.json({access_token:token('aal1'),refresh_token:'must-never-reach-browser'});
  if(u.pathname==='/auth/v1/factors')return Response.json({id:A,totp:{uri:'otpauth://totp/Test?secret=TESTONLY'}});
  if(u.pathname===`/auth/v1/factors/${A}/challenge`)return Response.json({id:B});
  if(u.pathname===`/auth/v1/factors/${A}/verify`){const b=await req.json();if(b.code!=='123456')return Response.json({}, {status:401});return Response.json({access_token:token('aal2'),refresh_token:'must-never-reach-browser'});}
  if(u.pathname==='/rest/v1/rpc/stoski_video_rpc'){
    const {op,p}=await req.json();try{return Response.json(await rpc(op,p));}catch(e){return Response.json({code:e.code,message:e.message},{status:400});}
  }
  throw new Error(`Unexpected test network request: ${u.pathname}`);
}
async function req(path,{method='GET',cookie='',data,raw,headers={}}={}){
  const h={Origin:'https://private.test','CF-Connecting-IP':'192.0.2.1',...headers};if(cookie)h.Cookie=cookie;
  if(data!==undefined)h['Content-Type']='application/json';
  return mf.dispatchFetch(`https://private.test${path.startsWith('/private-video/')?path:'/private-video'+path}`,{method,headers:h,body:data!==undefined?JSON.stringify(data):raw});
}
async function login(event=A){const r=await req('/api/login',{method:'POST',data:{event_id:event,password,turnstile:randomToken()}});assert.equal(r.status,200,await r.clone().text());assert.match(r.headers.get('Set-Cookie'),/Path=\/; HttpOnly; Secure; SameSite=Strict; Max-Age=43200/);return r.headers.get('Set-Cookie').split(';')[0];}
async function readyFile(event=A,bytes='original-video-bytes'){
  const f=await run('admin_reserve',{event_id:event,filename:'filme original.mp4',content_type:'video/mp4',bytes:bytes.length});
  await pool.query("update stoski_video.files set state='ready',upload_id='completed-test' where id=$1",[f.id]);await bucket.put(f.object_key,bytes);return f;
}
async function ticket(cookie,file){const r=await req(`/api/files/${file.id}/ticket`,{method:'POST',cookie,data:{mode:'attachment'}});assert.equal(r.status,200);return (await r.json()).url;}

const md5=data=>createHash('md5').update(data).digest('base64');
// This emulates S3 signature/checksum enforcement. It is not a live R2 test.
async function simulateS3(address,headers,data){
  const u=new URL(address),signature=u.searchParams.get('X-Amz-Signature');u.searchParams.delete('X-Amz-Signature');
  const client=new AwsClient({accessKeyId:'test-access-id',secretAccessKey:'test-signing-secret',service:'s3',region:'auto'});
  const signed=await client.sign(u,{method:'PUT',headers:{...headers,'Content-Length':String(data.length)},aws:{signQuery:true,allHeaders:true,datetime:u.searchParams.get('X-Amz-Date')}});
  assert.equal(new URL(signed.url).searchParams.get('X-Amz-Signature'),signature,'signature must bind path, length and part');
  const stamp=u.searchParams.get('X-Amz-Date'),date=Date.parse(stamp.replace(/(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z/,'$1-$2-$3T$4:$5:$6Z'));
  assert.ok(Date.now()<date+Number(u.searchParams.get('X-Amz-Expires'))*1000,'expired signature');
  assert.equal(md5(data),headers['Content-MD5'],'checksum mismatch');
  const key=u.pathname.split('/').slice(2).map(decodeURIComponent).join('/');
  return bucket.resumeMultipartUpload(key,u.searchParams.get('uploadId')).uploadPart(Number(u.searchParams.get('partNumber')),data);
}
async function directPart(id,n,data){
  const bytes=Buffer.from(data),cookie=adminCookie(),checksum=md5(bytes);
  let r=await req(`/api/admin/uploads/${id}/parts/${n}/sign`,{method:'POST',cookie,data:{md5:checksum}});assert.equal(r.status,200,await r.clone().text());
  const signed=await r.json(),part=await simulateS3(signed.url,signed.headers,bytes);
  r=await req(`/api/admin/uploads/${id}/parts/${n}/ack`,{method:'POST',cookie,data:{md5:checksum,etag:part.etag}});assert.equal(r.status,200,await r.clone().text());
}

before(async()=>{
  await pool.query(await readFile(new URL('./bootstrap.sql',import.meta.url),'utf8'));
  await pool.query('drop function if exists public.stoski_video_rpc(text,jsonb); drop schema if exists stoski_video cascade');
  for(const file of (await readdir(new URL('../supabase/migrations/',import.meta.url))).filter(f=>f.endsWith('.sql')).sort())await pool.query(await readFile(new URL('../supabase/migrations/'+file,import.meta.url),'utf8'));
  const bundled=await build({entryPoints:[fileURLToPath(new URL('../src/worker.mjs',import.meta.url))],bundle:true,write:false,format:'esm',platform:'browser',external:['node:crypto'],target:'es2022'});
  mf=new Miniflare(convertV4MiniflareOptions({modules:true,script:bundled.outputFiles[0].text,compatibilityDate:'2026-12-01',compatibilityFlags:['nodejs_compat'],r2Buckets:['VIDEOS'],
    bindings:{R2_ACCOUNT_ID:'a'.repeat(32),R2_BUCKET:'test-videos',R2_ACCESS_KEY_ID:'test-access-id',R2_SECRET_ACCESS_KEY:'test-signing-secret',PRIVATE_VIDEO_ENABLED:'true',APP_ORIGIN:'https://private.test',SUPABASE_URL:'https://db.test',SUPABASE_BACKEND_KEY:'test-backend',SUPABASE_PUBLIC_KEY:'test-public',TURNSTILE_SECRET:'test-secret',TURNSTILE_HOSTNAME:'private.test'},outboundService:outbound}));
  bucket=await mf.getR2Bucket('VIDEOS');
});
beforeEach(async()=>{
  await pool.query('truncate stoski_video.events,stoski_video.files,stoski_video.sessions,stoski_video.parts,stoski_video.tickets,stoski_video.audit,stoski_video.rate_limits cascade');
  await pool.query('truncate stoski_video.admins,public.stoski_admins,auth.sessions,auth.users');
  await pool.query('insert into auth.users(id) values($1)',[user]);await pool.query("insert into auth.sessions(id,user_id,aal) values($1,$2,'aal2')",[session,user]);
  await pool.query('insert into public.stoski_admins(user_id,active) values($1,true)',[user]);
  await pool.query('insert into stoski_video.admins(user_id) values($1)',[user]);
  const salt=randomToken(),ph=await passwordHash(password,salt);await pool.query("insert into stoski_video.events(id,title,password_hash,password_salt,status,expires_at) values($1,'A',$3,$4,'active',now()+interval '90 days'),($2,'B',$3,$4,'active',now()+interval '90 days')",[A,B,ph,salt]);
});
after(async()=>{await mf?.dispose();await pool.end();});

test('drafts deny guest access and start 90-day retention only when released',async()=>{
  const client=await run('admin_client',{name:'Cliente <script>alert(1)</script>'});
  const e=await run('admin_create',{client_id:client.id,title:'Evento privado',password_hash:await passwordHash(password,'test'),password_salt:'test'});
  assert.equal(e.expires_at,null);
  assert.equal(await rpc('credentials',{event_id:e.id}),null);
  await assert.rejects(()=>rpc('session_create',{event_id:e.id,version:1,session_hash:randomToken()}),/not_found/);
  await assert.rejects(()=>run('admin_publish',{event_id:e.id}),/incomplete/);
  await readyFile(e.id);
  await run('admin_publish',{event_id:e.id});
  const row=(await pool.query('select expires_at,released_at from stoski_video.events where id=$1',[e.id])).rows[0];
  assert.equal(row.expires_at-row.released_at,90*86400*1000);
  assert.equal((await req(`/api/events/${e.id}`,{cookie:await login(e.id)})).status,200);
  await assert.rejects(()=>run('admin_publish',{event_id:e.id}),/conflict/);
});

test('ZIP64 streams exact originals and rejects anonymous, cross-event, expired and revoked tickets',async()=>{
  const first=await readyFile(A,'first-original'),second=await readyFile(A,'second-original');
  const cookie=await login(),other=await login(B);
  assert.equal((await req(`/api/events/${A}/zip`,{method:'POST',data:{}})).status,401);
  // Rate counters are reset only in the isolated test DB to test each boundary independently.
  await pool.query('truncate stoski_video.rate_limits');
  assert.equal((await req(`/api/events/${A}/zip`,{method:'POST',cookie:other,data:{}})).status,404);
  await pool.query('truncate stoski_video.rate_limits');
  let r=await req(`/api/events/${A}/zip`,{method:'POST',cookie,data:{}});assert.equal(r.status,200);const {url}=await r.json();
  assert.equal((await req(url)).status,401);assert.equal((await req(url,{cookie:other})).status,404);
  r=await req(url,{cookie});assert.equal(r.status,200);assert.match(r.headers.get('Cache-Control'),/no-store/);
  const bytes=new Uint8Array(await r.arrayBuffer());assert.notEqual(Buffer.from(bytes).indexOf(Buffer.from([0x50,0x4b,0x06,0x06])),-1,'ZIP64 end record');
  const reader=new ZipReader(new Uint8ArrayReader(bytes),{useWebWorkers:false});const entries=await reader.getEntries();assert.equal(entries.length,2);
  for(const [f,value] of [[first,'first-original'],[second,'second-original']]){const entry=entries.find(e=>e.filename.startsWith(f.id));assert.equal(Buffer.from(await entry.getData(new Uint8ArrayWriter(),{checkSignature:true})).toString(),value);}
  await reader.close();
  await pool.query("update stoski_video.zip_tickets set expires_at=now()-interval '1 second'");assert.equal((await req(url,{cookie})).status,404);
  await pool.query("update stoski_video.zip_tickets set expires_at=now()+interval '1 minute'");await run('admin_revoke',{event_id:A});assert.equal((await req(url,{cookie})).status,404);
});

test('download grant budget is atomic and never grants more than 2 TB per event per day',async()=>{
  const results=await Promise.allSettled(Array.from({length:6},()=>pool.query('select stoski_video.download_budget($1,$2)',[A,500000000000])));
  assert.equal(results.filter(x=>x.status==='fulfilled').length,4);
  assert.equal(Number((await pool.query('select bytes from stoski_video.download_budgets where event_id=$1',[A])).rows[0].bytes),2000000000000);
});

test('40 GB boundary and format validation reject oversized or executable uploads before reservation',async()=>{
  const cookie=adminCookie();
  for(const data of [{filename:'large.mp4',content_type:'video/mp4',bytes:40000000001},{filename:'page.html',content_type:'video/mp4',bytes:10},{filename:'file.mp4',content_type:'text/html',bytes:10}]){
    assert.equal((await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data})).status,400);
  }
  assert.equal((await run('admin_list')).allocated_bytes,0);
  const f=await run('admin_reserve',{event_id:A,filename:'boundary.mp4',content_type:'video/mp4',bytes:40000000000});assert.equal(f.bytes,40000000000);
});

test('manual delete blocks issued links and removes synthetic R2 data idempotently',async()=>{
  const cookie=adminCookie();let r=await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data:{filename:'delete.mp4',content_type:'video/mp4',bytes:16}});const f=await r.json();
  await directPart(f.id,1,'0123456789abcdef');await req(`/api/admin/uploads/${f.id}/complete`,{method:'POST',cookie,data:{}});
  const guest=await login(),url=await ticket(guest,f);
  for(let i=0;i<2;i++){r=await req(`/api/admin/files/${f.id}/delete`,{method:'POST',cookie,data:{}});assert.equal(r.status,200);assert.equal((await r.json()).removed,true);}
  assert.equal((await req(url,{cookie:guest})).status,404);assert.equal((await run('admin_list')).allocated_bytes,0);
  assert.equal((await run('admin_audit')).filter(a=>a.action==='storage_deleted').length,1);
});

test('anonymous and authenticated SQL roles cannot call backend API or read private schema',async()=>{
  for(const role of ['anon','authenticated']){
    await assert.rejects(()=>rpc('admin_list',identity,role),{code:'42501'});
    const c=await pool.connect();try{await c.query('begin');await c.query(`set local role ${role}`);await assert.rejects(()=>c.query('select * from stoski_video.events'),{code:'42501'});}finally{await c.query('rollback');c.release();}
  }
});
test('forced RLS still denies client reads after accidental SELECT grants',async()=>{
  const c=await pool.connect();try{await c.query('begin');await c.query('grant usage on schema stoski_video to authenticated; grant select on stoski_video.events to authenticated; set local role authenticated');assert.equal((await c.query('select * from stoski_video.events')).rowCount,0);}finally{await c.query('rollback');c.release();}
});
test('administrator requires verified AAL2, active membership and live auth session',async()=>{
  assert.equal(await run('admin_check'),true);
  await assert.rejects(()=>rpc('admin_check',{...identity,aal:'aal1'}),{code:'42501'});
  await pool.query("update auth.sessions set aal='aal1'");await assert.rejects(()=>run('admin_check'),{code:'42501'});
  await pool.query("update auth.sessions set aal='aal2'; update public.stoski_admins set active=false");await assert.rejects(()=>run('admin_check'),{code:'42501'});
  await pool.query('update public.stoski_admins set active=true; delete from auth.sessions');await assert.rejects(()=>run('admin_check'),{code:'42501'});
});
test('old CMS membership alone cannot grant private-video admin access',async()=>{
  await pool.query('delete from stoski_video.admins');
  await assert.rejects(()=>run('admin_check'),{code:'42501'});
  await assert.rejects(()=>run('admin_candidate'),{code:'42501'});
});
test('anonymous HTTP access, forged admin token and cross-origin mutations are denied',async()=>{
  assert.equal((await req(`/api/events/${A}`)).status,401);
  assert.equal((await req('/api/admin/events',{cookie:'__Host-stoski_admin=forged'})).status,401);
  assert.equal((await req('/api/admin/events',{cookie:`__Host-stoski_admin=${token('aal1')}`})).status,403);
  assert.equal((await req('/api/login',{method:'POST',headers:{Origin:'https://evil.test'},data:{}})).status,403);
});
test('Turnstile rejects invalid, wrong-host, wrong-action, upstream failure and repeated tokens',async()=>{
  for(const turnstile of ['invalid','wrong-host','wrong-action','upstream-error'])assert.equal((await req('/api/login',{method:'POST',data:{event_id:A,password,turnstile}})).status,403);
  const turnstile=randomToken();assert.equal((await req('/api/login',{method:'POST',data:{event_id:A,password,turnstile}})).status,200);
  assert.equal((await req('/api/login',{method:'POST',data:{event_id:A,password,turnstile}})).status,403);
});
test('rate limiting remains atomic across simultaneous callers',async()=>{
  const values=await Promise.all(Array.from({length:30},()=>rpc('rate',{key:'race',limit:8})));assert.equal(values.filter(Boolean).length,8);
});
test('secure cookie, isolated events, manipulated file IDs and token theft',async()=>{
  const cookieA=await login(),cookieB=await login(B),fileA=await readyFile(),fileB=await readyFile(B);
  assert.equal((await req(`/api/events/${A}`,{cookie:cookieA})).status,200);
  assert.equal((await req(`/api/events/${B}`,{cookie:cookieA})).status,404);
  assert.equal((await req(`/api/files/${fileB.id}/ticket`,{cookie:cookieA,method:'POST',data:{mode:'attachment'}})).status,404);
  assert.equal((await req('/api/events/not-a-uuid',{cookie:cookieA})).status,400);
  const url=await ticket(cookieA,fileA);
  assert.equal((await req(url)).status,401);assert.equal((await req(url,{cookie:cookieB})).status,404);
  const r=await req(url,{cookie:cookieA});assert.equal(r.status,200);assert.equal(await r.text(),'original-video-bytes');assert.match(r.headers.get('Cache-Control'),/no-store/);
});
test('original download supports range and suffix without changing bytes',async()=>{
  const cookie=await login(),file=await readyFile(),url=await ticket(cookie,file);
  let r=await req(url,{cookie,headers:{Range:'bytes=3-8'}});assert.equal(r.status,206);assert.equal(await r.text(),'ginal-');assert.equal(r.headers.get('Content-Range'),'bytes 3-8/20');
  r=await req(url,{cookie,headers:{Range:'bytes=-5'}});assert.equal(await r.text(),'bytes');
  assert.equal((await req(url,{cookie,headers:{Range:'bytes=100-'}})).status,416);
});
test('expired links, expired sessions, password rotation and revocation deny subsequent reads',async()=>{
  const cookie=await login(),file=await readyFile();let url=await ticket(cookie,file);
  await pool.query("update stoski_video.tickets set expires_at=now()-interval '1 second'");assert.equal((await req(url,{cookie})).status,404);
  url=await ticket(cookie,file);await run('admin_password',{event_id:A,password_hash:'0'.repeat(64),password_salt:'new'});assert.equal((await req(url,{cookie})).status,404);
  await pool.query('update stoski_video.sessions set version=(select version from stoski_video.events where id=$1)',[A]);
  await pool.query("update stoski_video.sessions set expires_at=now()-interval '1 second'");assert.equal((await req(`/api/events/${A}`,{cookie})).status,404);
});
test('logout and event revocation revoke already issued URLs',async()=>{
  let cookie=await login();const file=await readyFile();let url=await ticket(cookie,file);
  await req('/api/logout',{method:'POST',cookie,data:{}});assert.equal((await req(url,{cookie})).status,404);
  cookie=await login();url=await ticket(cookie,file);await run('admin_revoke',{event_id:A});assert.equal((await req(url,{cookie})).status,404);
});
test('simultaneous reservations never allocate more than decimal 1 TB',async()=>{
  const results=await Promise.allSettled(Array.from({length:30},()=>run('admin_reserve',{event_id:A,filename:'large.mp4',content_type:'video/mp4',bytes:40000000000})));
  assert.equal(results.filter(r=>r.status==='fulfilled').length,25);
  assert.equal((await run('admin_list')).allocated_bytes,1000000000000);
  const f=results.find(r=>r.status==='fulfilled').value;await run('admin_abort',{file_id:f.id});
  await assert.rejects(()=>run('admin_reserve',{event_id:A,filename:'small.mp4',content_type:'video/mp4',bytes:1}),/quota_exceeded/);
  await rpc('cleanup_done',{file_id:f.id});assert.equal((await run('admin_list')).allocated_bytes,960000000000);
});
test('direct signed multipart validates length/checksum and resumes acknowledged parts',async()=>{
  const cookie=adminCookie();let r=await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data:{filename:'original.mp4',content_type:'video/mp4',bytes:16}});assert.equal(r.status,201);const u=await r.json();
  assert.equal((await req(`/api/admin/uploads/${u.id}/parts/2/sign`,{method:'POST',cookie,data:{md5:md5('invalid')}})).status,409);
  assert.equal((await req(`/api/admin/uploads/${u.id}/complete`,{method:'POST',cookie,data:{}})).status,409);
  const signed=await req(`/api/admin/uploads/${u.id}/parts/1/sign`,{method:'POST',cookie,data:{md5:md5('0123456789abcdef')}});
  const grant=await signed.json();assert.match(new URL(grant.url).searchParams.get('X-Amz-SignedHeaders'),/content-length/);assert.match(new URL(grant.url).searchParams.get('X-Amz-SignedHeaders'),/content-md5/);
  await assert.rejects(()=>simulateS3(grant.url,grant.headers,Buffer.from('too short')),/signature/);
  await assert.rejects(()=>simulateS3(grant.url,grant.headers,Buffer.from('0123456789abcdeg')),/checksum/);
  const altered=new URL(grant.url);altered.searchParams.set('partNumber','2');await assert.rejects(()=>simulateS3(altered.href,grant.headers,Buffer.from('0123456789abcdef')),/signature/);
  assert.equal((await req(`/api/admin/uploads/${u.id}/parts/1/sign`,{method:'POST',cookie,data:{md5:md5('changed-original')}})).status,409);
  await directPart(u.id,1,'0123456789abcdef');
  r=await req(`/api/admin/uploads/${u.id}`,{cookie});assert.deepEqual((await r.json()).parts,[1]);
  r=await req(`/api/admin/uploads/${u.id}/complete`,{method:'POST',cookie,data:{}});assert.equal(r.status,200,await r.clone().text());
  const guest=await login();r=await req(await ticket(guest,u),{cookie:guest});assert.equal(await r.text(),'0123456789abcdef');
});
test('90-day renewal, expiry denial, cleanup claim and irreversible deletion boundary',async()=>{
  const cookie=await login();await readyFile();await pool.query("update stoski_video.events set expires_at=now()+interval '1 day' where id=$1",[A]);await run('admin_renew',{event_id:A});
  const {rows}=await pool.query('select extract(epoch from expires_at-now()) as seconds from stoski_video.events where id=$1',[A]);assert.ok(Number(rows[0].seconds)>89*86400);
  await pool.query("update stoski_video.events set expires_at=now()-interval '1 second' where id=$1",[A]);assert.equal((await req(`/api/events/${A}`,{cookie})).status,404);
  await assert.rejects(()=>run('admin_renew',{event_id:A}),/expired/);const files=await rpc('cleanup_claim');assert.equal(files.length,1);assert.equal(files[0].state,'deleting');await assert.rejects(()=>run('admin_renew',{event_id:A}),/not_found/);
});
test('expiry scheduler physically deletes completed R2 objects before releasing capacity',async()=>{
  const cookie=adminCookie();let r=await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data:{filename:'expired.mp4',content_type:'video/mp4',bytes:16}});const f=await r.json();
  await directPart(f.id,1,'0123456789abcdef');
  assert.equal((await req(`/api/admin/uploads/${f.id}/complete`,{method:'POST',cookie,data:{}})).status,200);
  const key=(await pool.query('select object_key from stoski_video.files where id=$1',[f.id])).rows[0].object_key;
  assert.ok(await bucket.head(key));await pool.query("update stoski_video.events set expires_at=now()-interval '1 second' where id=$1",[A]);
  await (await mf.getWorker()).scheduled({cron:'*/15 * * * *'});
  assert.equal(await bucket.head(key),null);assert.equal((await run('admin_list')).allocated_bytes,0);
  assert.ok((await run('admin_audit')).some(a=>a.action==='storage_deleted'));
});
test('scheduler aborts abandoned multipart parts; missing upload IDs conservatively retain reservation',async()=>{
  const cookie=adminCookie();let r=await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data:{filename:'abandoned.mp4',content_type:'video/mp4',bytes:16}});const f=await r.json();await directPart(f.id,1,'0123456789abcdef');
  await run('admin_reserve',{event_id:A,filename:'unknown.mp4',content_type:'video/mp4',bytes:20});
  await pool.query("update stoski_video.files set upload_expires_at=now()-interval '1 second'");
  await (await mf.getWorker()).scheduled({cron:'*/15 * * * *'});
  assert.equal((await run('admin_list')).allocated_bytes,20);
});
test('retry after storage completion and lost database acknowledgement finalizes once',async()=>{
  const f=await run('admin_reserve',{event_id:A,filename:'retry.mp4',content_type:'video/mp4',bytes:16});
  const u=await bucket.createMultipartUpload(f.object_key);await run('admin_attach',{file_id:f.id,upload_id:u.uploadId});const part=await u.uploadPart(1,'0123456789abcdef');await run('admin_part',{file_id:f.id,number:1,etag:part.etag});await run('admin_complete',{file_id:f.id});await u.complete([part]);
  const r=await req(`/api/admin/uploads/${f.id}/complete`,{method:'POST',cookie:adminCookie(),data:{}});assert.equal(r.status,200);assert.equal((await run('admin_list')).allocated_bytes,16);
});
test('oversized actual R2 object never becomes downloadable',async()=>{
  const f=await run('admin_reserve',{event_id:A,filename:'wrong.mp4',content_type:'video/mp4',bytes:16});
  await pool.query("update stoski_video.files set state='completing',upload_id='fake' where id=$1",[f.id]);await pool.query('insert into stoski_video.parts values($1,1,$2)',[f.id,'fake']);await bucket.put(f.object_key,'0123456789abcdefTOO-LONG');
  assert.equal((await req(`/api/admin/uploads/${f.id}/complete`,{method:'POST',cookie:adminCookie(),data:{}})).status,409);
  const guest=await login();assert.equal((await req(`/api/files/${f.id}/ticket`,{method:'POST',cookie:guest,data:{mode:'attachment'}})).status,404);
});
test('unknown event and wrong password return same status without metadata',async()=>{
  for(const event_id of [A,crypto.randomUUID()]){const r=await req('/api/login',{method:'POST',data:{event_id,password:'wrong',turnstile:randomToken()}});assert.equal(r.status,401);assert.deepEqual(await r.json(),{error:'invalid_access'});}
});
test('admin login and MFA exchange keep access and refresh tokens out of response bodies',async()=>{
  let r=await req('/api/admin/login',{method:'POST',data:{email:'test@example.invalid',password:'test-only',turnstile:'admin-'+randomToken()}});assert.equal(r.status,200);assert.deepEqual(await r.json(),{mfa_required:true});assert.match(r.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Strict; Max-Age=300/);
  const cookie=r.headers.get('Set-Cookie').split(';')[0];
  r=await req('/api/admin/mfa/enroll',{method:'POST',cookie,data:{}});assert.equal(r.status,200);
  r=await req('/api/admin/mfa/verify',{method:'POST',cookie,data:{factor_id:A,code:'000000'}});assert.equal(r.status,401);
  r=await req('/api/admin/mfa/verify',{method:'POST',cookie,data:{factor_id:A,code:'123456'}});assert.equal(r.status,200);assert.deepEqual(await r.json(),{});assert.match(r.headers.get('Set-Cookie'),/HttpOnly; Secure; SameSite=Strict; Max-Age=3600/);
});
test('two-part upload preserves SHA-256 of a 32 MiB plus 17 byte original',async()=>{
  const bytes=Buffer.alloc(33554432+17,0x53),cookie=adminCookie();
  let r=await req(`/api/admin/events/${A}/uploads`,{method:'POST',cookie,data:{filename:'two-parts.mp4',content_type:'video/mp4',bytes:bytes.length}});assert.equal(r.status,201);const f=await r.json();
  for(let n=1;n<=2;n++){await directPart(f.id,n,bytes.subarray((n-1)*f.part_size,Math.min(n*f.part_size,bytes.length)));}
  assert.equal((await req(`/api/admin/uploads/${f.id}/complete`,{method:'POST',cookie,data:{}})).status,200);
  const key=(await pool.query('select object_key from stoski_video.files where id=$1',[f.id])).rows[0].object_key;
  const object=await bucket.get(key);assert.deepEqual(Buffer.from(await crypto.subtle.digest('SHA-256',await object.arrayBuffer())),Buffer.from(await crypto.subtle.digest('SHA-256',bytes)));
});
