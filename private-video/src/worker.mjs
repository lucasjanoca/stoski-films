import { timingSafeEqual } from 'node:crypto';
import {signPart,zipStream} from './delivery.mjs';
const PREFIX='/private-video';

const encoder = new TextEncoder();
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TOKEN = /^[0-9a-f]{64}$/;
const JSON_LIMIT = 8192;
const COOKIE = '__Host-stoski_event';
const ADMIN_COOKIE = '__Host-stoski_admin';
const TYPES = new Set(['video/mp4','video/quicktime','video/webm','application/octet-stream']);
const SECURE_HEADERS = {
  'Cache-Control': 'private, no-store, max-age=0',
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Strict-Transport-Security': 'max-age=31536000',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  'Content-Security-Policy': "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; connect-src 'self'; img-src 'self' data:; style-src 'self'; media-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'"
};
export class HttpError extends Error {
  constructor(status, code) { super(code); this.status = status; }
}
const fail = (status, code) => { throw new HttpError(status, code); };
export function id(value) { if (!UUID.test(value || '')) fail(400,'invalid_id'); return value; }
export function randomToken() { return hex(crypto.getRandomValues(new Uint8Array(32))); }
const hex = bytes => Array.from(new Uint8Array(bytes), b => b.toString(16).padStart(2,'0')).join('');
export async function hash(value) { return hex(await crypto.subtle.digest('SHA-256',encoder.encode(value))); }
export async function passwordHash(password, salt) {
  const key = await crypto.subtle.importKey('raw',encoder.encode(password),'PBKDF2',false,['deriveBits']);
  return hex(await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:encoder.encode(salt),iterations:100000},key,256));
}
export async function passwordMatches(password, record) {
  const actual = await passwordHash(password, record?.password_salt || 'unavailable-event-dummy-salt');
  const expected = record?.password_hash || '0'.repeat(64);
  return timingSafeEqual(encoder.encode(actual),encoder.encode(expected)) && !!record;
}
function cookie(request, name) {
  const pairs = (request.headers.get('Cookie') || '').split(';').map(v=>v.trim());
  return pairs.find(v=>v.startsWith(`${name}=`))?.slice(name.length+1) || '';
}
function setCookie(name,value,seconds) {
  return `${name}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${seconds}`;
}
function json(data,status=200,headers={}) { return Response.json(data,{status,headers}); }
function secure(response) {
  const h = new Headers(response.headers);
  for (const [k,v] of Object.entries(SECURE_HEADERS)) h.set(k,v);
  return new Response(response.body,{status:response.status,headers:h});
}
export async function readLimited(request, limit) {
  const length = Number(request.headers.get('Content-Length'));
  if (Number.isFinite(length) && length>limit) fail(413,'body_too_large');
  if (!request.body) return new Uint8Array();
  const reader=request.body.getReader(); const chunks=[]; let total=0;
  try {
    while (true) {
      const {value,done}=await reader.read(); if (done) break;
      total+=value.byteLength;
      if (total>limit) { await reader.cancel(); fail(413,'body_too_large'); }
      chunks.push(value);
    }
  } finally { reader.releaseLock(); }
  const bytes=new Uint8Array(total); let offset=0;
  for (const chunk of chunks) { bytes.set(chunk,offset); offset+=chunk.length; }
  return bytes;
}
async function body(request) {
  if (!request.headers.get('Content-Type')?.startsWith('application/json')) fail(415,'json_required');
  try { return JSON.parse(new TextDecoder().decode(await readLimited(request,JSON_LIMIT))); }
  catch(error) { if (error instanceof HttpError) throw error; fail(400,'invalid_json'); }
}
async function rpc(env, op, p={}) {
  const headers={'Content-Type':'application/json',apikey:env.SUPABASE_BACKEND_KEY};
  if (!env.SUPABASE_BACKEND_KEY.startsWith('sb_secret_')) headers.Authorization=`Bearer ${env.SUPABASE_BACKEND_KEY}`;
  const r=await fetch(`${env.SUPABASE_URL}/rest/v1/rpc/stoski_video_rpc`,{
    method:'POST',headers,body:JSON.stringify({op,p}),signal:AbortSignal.timeout(15000)
  });
  if (!r.ok) {
    const err=await r.json().catch(()=>({}));
    if (err.code==='42501') fail(403,'forbidden');
    if (err.code==='P0002') fail(404,'not_found');
    if (err.message==='download_budget_exceeded') fail(429,'download_budget_exceeded');
    if (['quota_exceeded','incomplete','conflict','expired','size_mismatch'].includes(err.message)) fail(409,err.message);
    fail(503,'database_unavailable');
  }
  return r.json();
}
async function rate(env, request, scope, limit) {
  const address=request.headers.get('CF-Connecting-IP') || 'unknown';
  if (!await rpc(env,'rate',{key:`${scope}:${await hash(address)}`,limit})) fail(429,'rate_limited');
}
export async function verifyTurnstile(env, token, action, address) {
  if (typeof token!=='string' || !token || token.length>2048 || !env.TURNSTILE_SECRET || !env.TURNSTILE_HOSTNAME) fail(403,'challenge_failed');
  let result;
  try {
    const r=await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify',{
      method:'POST',headers:{'Content-Type':'application/json'},
      body:JSON.stringify({secret:env.TURNSTILE_SECRET,response:token,remoteip:address || undefined}),signal:AbortSignal.timeout(10000)
    });
    if (!r.ok) fail(403,'challenge_failed');
    result=await r.json();
  } catch { fail(403,'challenge_failed'); }
  if (result.success!==true || result.action!==action || result.hostname!==env.TURNSTILE_HOSTNAME) fail(403,'challenge_failed');
  // Siteverify is single-use. Locally serialize accepted token hashes too.
  if (!await rpc(env,'consume_challenge',{hash:await hash(token)})) fail(403,'challenge_failed');
}
async function eventSession(request) {
  const value=cookie(request,COOKIE); if (!TOKEN.test(value)) fail(401,'sign_in_required');
  return hash(value);
}
async function authFetch(env,path,token,method='GET',data) {
  const headers={apikey:env.SUPABASE_PUBLIC_KEY,'Content-Type':'application/json'};
  if (token) headers.Authorization=`Bearer ${token}`;
  const r=await fetch(`${env.SUPABASE_URL}/auth/v1/${path}`,{
    method,headers,
    body:data===undefined?undefined:JSON.stringify(data),signal:AbortSignal.timeout(15000)
  });
  if (!r.ok) fail(401,'authentication_failed');
  if (r.status===204) return {};
  return r.json();
}
async function adminIdentity(request,env,requireMfa=true) {
  const token=cookie(request,ADMIN_COOKIE); if (!token || token.length>6000) fail(401,'sign_in_required');
  // getUser verifies signature with Supabase. Only decode claims AFTER this call.
  const user=await authFetch(env,'user',token);
  let claims;
  try { claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))); }
  catch { fail(401,'authentication_failed'); }
  if (claims.sub!==user.id || !Number.isFinite(claims.exp) || claims.exp*1000<=Date.now()) fail(401,'authentication_failed');
  const identity={user_id:id(user.id),session_id:id(claims.session_id),aal:claims.aal};
  await rpc(env,requireMfa?'admin_check':'admin_candidate',identity);
  return {identity,token,user};
}
function authCookie(token,seconds=3600) { return setCookie(ADMIN_COOKIE,token,seconds); }
export function partLength(file,number) {
  const count=Math.ceil(file.bytes/file.part_size);
  if (!Number.isInteger(number) || number<1 || number>count) fail(400,'invalid_part');
  return number===count ? file.bytes-(number-1)*file.part_size : file.part_size;
}
export function rangeOf(header,size) {
  if (!header) return null;
  const m=/^bytes=(\d*)-(\d*)$/.exec(header);
  if (!m || (!m[1]&&!m[2])) fail(416,'invalid_range');
  let start=m[1]?Number(m[1]):Math.max(0,size-Number(m[2]));
  let end=m[1]?(m[2]?Math.min(size-1,Number(m[2])):size-1):size-1;
  if (!Number.isSafeInteger(start)||!Number.isSafeInteger(end)||start>end||start>=size||start<0) fail(416,'invalid_range');
  return {offset:start,length:end-start+1};
}
function filename(value) {
  if (typeof value!=='string' || value.length<1 || value.length>180 || /[\x00-\x1f\x7f/\\]/.test(value)) fail(400,'invalid_filename');
  return value;
}
async function newPassword(data) {
  if (typeof data.password!=='string' || data.password.length<20 || data.password.length>256) fail(400,'password_minimum_20');
  const salt=randomToken();
  return {password_salt:salt,password_hash:await passwordHash(data.password,salt)};
}
async function removeStoredFile(env,file) {
  if (file.state==='deleted') return true;
  // A crashed createMultipartUpload may leave no upload ID in SQL. Retain the
  // reservation until an operator reconciles it; never guess that storage is free.
  if (!file.upload_id) return false;
  await env.VIDEOS.resumeMultipartUpload(file.object_key,file.upload_id).abort();
  await env.VIDEOS.delete(file.object_key);
  await rpc(env,'cleanup_done',{file_id:file.id});
  return true;
}
async function handle(request,env,ctx) {
  if (env.PRIVATE_VIDEO_ENABLED!=='true') fail(503,'private_area_not_enabled');
  if (!env.VIDEOS || !env.SUPABASE_BACKEND_KEY || !env.SUPABASE_PUBLIC_KEY || !env.TURNSTILE_SECRET) fail(503,'configuration_incomplete');
  const url=new URL(request.url);
  if (url.origin!==env.APP_ORIGIN) fail(403,'invalid_host');
  if (!['GET','HEAD','POST','PUT'].includes(request.method)) fail(405,'method_not_allowed');
  if (['POST','PUT'].includes(request.method) && request.headers.get('Origin')!==env.APP_ORIGIN) fail(403,'invalid_origin');
  if (request.headers.get('Sec-Fetch-Site')==='cross-site') fail(403,'cross_site_request');
  if (!url.pathname.startsWith(`${PREFIX}/`)) fail(404,'not_found');
  const path=url.pathname.slice(PREFIX.length);
  if (path==='/api/config' && request.method==='GET') return json({sitekey:env.TURNSTILE_SITE_KEY});
  if (!path.startsWith('/api/') && !path.startsWith('/media/') && !path.startsWith('/zip/')) {
    if (!['GET','HEAD'].includes(request.method)) fail(405,'method_not_allowed');
    const assetUrl=new URL(request.url);assetUrl.pathname=path;
    return env.ASSETS.fetch(new Request(assetUrl,request));
  }
  await rate(env,request,'api',240);
  if (path==='/api/login' && request.method==='POST') {
    await rate(env,request,'login',8);
    const data=await body(request); id(data.event_id);
    if (typeof data.password!=='string'||data.password.length>256) fail(400,'invalid_password');
    await verifyTurnstile(env,data.turnstile,'event_login',request.headers.get('CF-Connecting-IP'));
    // An event-wide budget also constrains distributed guessing.
    if (!await rpc(env,'rate',{key:`event:${data.event_id}`,limit:20})) fail(429,'rate_limited');
    const record=await rpc(env,'credentials',{event_id:data.event_id});
    if (!await passwordMatches(data.password,record)) {
      await rpc(env,'login_denied'); fail(401,'invalid_access');
    }
    const token=randomToken();
    const result=await rpc(env,'session_create',{event_id:data.event_id,version:record.version,session_hash:await hash(token)});
    return json(result,200,{'Set-Cookie':setCookie(COOKIE,token,43200)});
  }
  if (path==='/api/logout' && request.method==='POST') {
    await rpc(env,'logout',{session_hash:await eventSession(request)});
    return json({},200,{'Set-Cookie':setCookie(COOKIE,'',0)});
  }
  let match;
  if ((match=/^\/api\/events\/([^/]+)$/.exec(path)) && request.method==='GET') {
    return json(await rpc(env,'event',{event_id:id(match[1]),session_hash:await eventSession(request)}));
  }
  if ((match=/^\/api\/files\/([^/]+)\/ticket$/.exec(path)) && request.method==='POST') {
    const data=await body(request); if (!['inline','attachment'].includes(data.mode)) fail(400,'invalid_mode');
    const token=randomToken();
    await rpc(env,'ticket',{file_id:id(match[1]),mode:data.mode,ticket_hash:await hash(token),session_hash:await eventSession(request)});
    return json({url:`${PREFIX}/media/${token}`,expires_in:300});
  }
  if ((match=/^\/api\/events\/([^/]+)\/zip$/.exec(path)) && request.method==='POST') {
    await rate(env,request,'zip',2);
    const token=randomToken();
    await rpc(env,'zip_ticket',{event_id:id(match[1]),ticket_hash:await hash(token),session_hash:await eventSession(request)});
    return json({url:`${PREFIX}/zip/${token}`,expires_in:300});
  }
  if ((match=/^\/zip\/([^/]+)$/.exec(path)) && request.method==='GET') {
    if (!TOKEN.test(match[1])) fail(404,'not_found');
    const p={ticket_hash:await hash(match[1]),session_hash:await eventSession(request)};
    const bundle=await rpc(env,'zip_media',{...p,start:true});
    const stream=zipStream(bundle.files,f=>env.VIDEOS.get(f.object_key),()=>rpc(env,'zip_media',{...p,continuation:true}),()=>console.error(JSON.stringify({event:'zip_stream_failed'})));
    ctx.waitUntil(stream.task);
    return new Response(stream.body,{headers:{'Content-Type':'application/zip','Content-Disposition':'attachment; filename="Stoski-Films.zip"'}});
  }
  if ((match=/^\/media\/([^/]+)$/.exec(path)) && ['GET','HEAD'].includes(request.method)) {
    if (!TOKEN.test(match[1])) fail(404,'not_found');
    const file=await rpc(env,'media',{ticket_hash:await hash(match[1]),session_hash:await eventSession(request)});
    const range=rangeOf(request.headers.get('Range'),Number(file.bytes));
    const h=new Headers({'Content-Type':file.content_type,'Accept-Ranges':'bytes',
      'Content-Disposition':`${file.mode}; filename="video"; filename*=UTF-8''${encodeURIComponent(file.filename).replace(/'/g,'%27')}`,
      'Content-Length':String(range?range.length:file.bytes)});
    if (range) h.set('Content-Range',`bytes ${range.offset}-${range.offset+range.length-1}/${file.bytes}`);
    if (request.method==='HEAD') return new Response(null,{status:range?206:200,headers:h});
    const object=await env.VIDEOS.get(file.object_key,range?{range}:undefined);
    if (!object || !object.body) fail(404,'not_found');
    return new Response(object.body,{status:range?206:200,headers:h});
  }
  if (path==='/api/admin/login' && request.method==='POST') {
    await rate(env,request,'admin_login',5);
    const data=await body(request);
    if (typeof data.email!=='string'||data.email.length>320||typeof data.password!=='string'||data.password.length>256) fail(400,'invalid_login');
    await verifyTurnstile(env,data.turnstile,'admin_login',request.headers.get('CF-Connecting-IP'));
    const result=await authFetch(env,'token?grant_type=password',null,'POST',{email:data.email,password:data.password});
    const probe=new Request(request.url,{headers:{Cookie:`${ADMIN_COOKIE}=${result.access_token}`}});
    await adminIdentity(probe,env,false);
    return json({mfa_required:true},200,{'Set-Cookie':authCookie(result.access_token,300)});
  }
  if (path==='/api/admin/logout' && request.method==='POST') {
    const token=cookie(request,ADMIN_COOKIE);
    if (token) await authFetch(env,'logout?scope=local',token,'POST');
    return json({},200,{'Set-Cookie':setCookie(ADMIN_COOKIE,'',0)});
  }
  if (path.startsWith('/api/admin/mfa')) {
    const {token,user}=await adminIdentity(request,env,false);
    await rate(env,request,'mfa',8);
    if (path==='/api/admin/mfa' && request.method==='GET') return json({factors:(user.factors||[]).filter(f=>f.status==='verified').map(f=>({id:f.id,type:f.factor_type}))});
    if (path==='/api/admin/mfa/enroll' && request.method==='POST') {
      if ((user.factors||[]).some(f=>f.status==='verified')) fail(409,'factor_already_enrolled');
      const result=await authFetch(env,'factors',token,'POST',{factor_type:'totp',friendly_name:'Stoski vídeos privados'});
      return json({id:result.id,uri:result.totp.uri});
    }
    if (path==='/api/admin/mfa/verify' && request.method==='POST') {
      const data=await body(request); id(data.factor_id);
      if (!/^\d{6}$/.test(data.code||'')) fail(400,'invalid_code');
      const challenge=await authFetch(env,`factors/${data.factor_id}/challenge`,token,'POST',{});
      const result=await authFetch(env,`factors/${data.factor_id}/verify`,token,'POST',{challenge_id:challenge.id,code:data.code});
      const probe=new Request(request.url,{headers:{Cookie:`${ADMIN_COOKIE}=${result.access_token}`}});
      await adminIdentity(probe,env,true);
      return json({},200,{'Set-Cookie':authCookie(result.access_token)});
    }
    fail(404,'not_found');
  }
  if (path.startsWith('/api/admin/')) {
    const {identity}=await adminIdentity(request,env);
    const run=(op,p={})=>rpc(env,op,{...p,...identity});
    if (path==='/api/admin/events' && request.method==='GET') return json(await run('admin_list'));
    if (path==='/api/admin/audit' && request.method==='GET') return json(await run('admin_audit'));
    if (path==='/api/admin/events' && request.method==='POST') {
      const data=await body(request);
      if (typeof data.title!=='string'||data.title.length<1||data.title.length>160) fail(400,'invalid_title');
      return json(await run('admin_create',{title:data.title,client_id:id(data.client_id),...await newPassword(data)}),201);
    }
    if (path==='/api/admin/clients' && request.method==='POST') {
      const data=await body(request);
      if(typeof data.name!=='string'||!data.name.trim()||data.name.length>160)fail(400,'invalid_name');
      return json(await run('admin_client',{name:data.name.trim()}),201);
    }
    if ((match=/^\/api\/admin\/events\/([^/]+)\/files$/.exec(path)) && request.method==='GET') return json(await run('admin_files',{event_id:id(match[1])}));
    if ((match=/^\/api\/admin\/files\/([^/]+)\/delete$/.exec(path)) && request.method==='POST') {
      const f=await run('admin_delete',{file_id:id(match[1])});
      return json({removed:await removeStoredFile(env,f)});
    }
    if ((match=/^\/api\/admin\/events\/([^/]+)\/(revoke|renew|password|publish)$/.exec(path)) && request.method==='POST') {
      const p={event_id:id(match[1])};
      if (match[2]==='password') Object.assign(p,await newPassword(await body(request)));
      return json(await run(`admin_${match[2]}`,p));
    }
    if ((match=/^\/api\/admin\/events\/([^/]+)\/uploads$/.exec(path)) && request.method==='POST') {
      const data=await body(request); filename(data.filename);
      if (!TYPES.has(data.content_type)||!Number.isSafeInteger(data.bytes)||data.bytes<1||data.bytes>40000000000||!(/\.(mp4|mov|webm)$/i.test(data.filename))) fail(400,'invalid_file');
      const file=await run('admin_reserve',{event_id:id(match[1]),filename:data.filename,content_type:data.content_type,bytes:data.bytes});
      const upload=await env.VIDEOS.createMultipartUpload(file.object_key,{httpMetadata:{contentType:file.content_type,cacheControl:'private, no-store'}});
      try { await run('admin_attach',{file_id:file.id,upload_id:upload.uploadId}); }
      catch(error) { await upload.abort(); throw error; }
      return json({id:file.id,part_size:file.part_size,bytes:file.bytes,parts:[]},201);
    }
    if ((match=/^\/api\/admin\/uploads\/([^/]+)(?:\/(parts\/\d+\/(sign|ack)|complete|abort))?$/.exec(path))) {
      const fileId=id(match[1]); const operation=match[2];
      if (!operation && request.method==='GET') {
        const f=await run('admin_upload',{file_id:fileId});
        return json({id:f.id,bytes:f.bytes,part_size:f.part_size,filename:f.filename,state:f.state,parts:f.parts.map(p=>p.partNumber)});
      }
      if (operation?.startsWith('parts/') && request.method==='POST') {
        const number=Number(operation.split('/')[1]);
        const data=await body(request);
        if(!/^[A-Za-z0-9+/]{22}==$/.test(data.md5||''))fail(400,'invalid_checksum');
        const f=await run('admin_sign_part',{file_id:fileId,number,md5:data.md5});
        const expected=partLength(f,number);
        if(match[3]==='sign')return json(await signPart(env,f,number,data.md5,expected));
        const etag=typeof data.etag==='string'?data.etag.replace(/^"|"$/g,''):'';
        if(!/^[A-Za-z0-9_+/=-]{1,256}$/.test(etag))fail(400,'invalid_etag');
        // R2 complete verifies these ETags against actual stored parts. A false
        // acknowledgement cannot make an unuploaded or altered object ready.
        // Treat the ETag as opaque. Content-MD5 is checked by S3 against the
        // signed request, and completion checks that the stored ETag exists.
        await run('admin_part',{file_id:fileId,number,etag});
        return json({part:number});
      }
      if (operation==='complete' && request.method==='POST') {
        const f=await run('admin_complete',{file_id:fileId});
        let object=await env.VIDEOS.head(f.object_key);
        if (!object) object=await env.VIDEOS.resumeMultipartUpload(f.object_key,f.upload_id).complete(f.parts);
        if (Number(object.size)!==Number(f.bytes)) fail(409,'size_mismatch');
        await run('admin_finalize',{file_id:fileId,bytes:object.size});
        return json({id:fileId});
      }
      if (operation==='abort' && request.method==='POST') {
        const f=await run('admin_abort',{file_id:fileId});
        return json({removed:await removeStoredFile(env,f)});
      }
    }
  }
  fail(404,'not_found');
}
export default {
  async fetch(request,env,ctx) {
    try { return secure(await handle(request,env,ctx)); }
    catch(error) {
      const status=error instanceof HttpError?error.status:503;
      // Never log URL, query, cookie, credentials, Supabase errors or bodies.
      if (status>=500) console.error(JSON.stringify({event:'private_video_failure',status}));
      return secure(json({error:error instanceof HttpError?error.message:'service_unavailable'},status));
    }
  },
  async scheduled(_event,env) {
    if (env.PRIVATE_VIDEO_ENABLED!=='true') return;
    const files=await rpc(env,'cleanup_claim');
    for (const file of files) {
      try { await removeStoredFile(env,file); }
      catch { await rpc(env,'cleanup_failed',{file_id:file.id});console.error(JSON.stringify({event:'storage_cleanup_failed',file_id:file.id})); }
    }
  }
};
