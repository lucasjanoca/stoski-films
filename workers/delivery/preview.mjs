// Isolated, explicit public preview. No customer data and no auth bypass for the real API.
import backend from './index.mjs';
import {files} from './preview-assets.mjs';
const demoHost='stoski-delivery-homolog.lucas-janoca.workers.dev';
const previewHeaders={'Strict-Transport-Security':'max-age=31536000','Permissions-Policy':'camera=(), microphone=(), geolocation=(), payment=()','Cache-Control':'no-store','X-Content-Type-Options':'nosniff','X-Robots-Tag':'noindex, nofollow, noarchive','Referrer-Policy':'strict-origin-when-cross-origin','X-Frame-Options':'DENY','Content-Security-Policy':"default-src 'self'; frame-ancestors 'none'; base-uri 'none'; object-src 'none'; script-src 'self'; style-src 'self' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' data: blob:; frame-src https://www.youtube-nocookie.com; connect-src 'self'; media-src 'self'; form-action 'self'"};
export default {
 async fetch(request,env){
  const url=new URL(request.url);
  if(url.hostname!==demoHost) return backend.fetch(request,env);
  if(url.protocol!=='https:')return Response.redirect('https://'+demoHost+url.pathname+url.search,308);
  const path=url.pathname;
  if(path==='/delivery-demo'||path==='/delivery-demo/'&&url.searchParams.get('demo')!=='youtube')return Response.redirect(url.origin+'/delivery-demo/?demo=youtube',302);
  if(path==='/delivery-demo/sample.zip'){
   if(request.method!=='GET'&&request.method!=='HEAD')return new Response(null,{status:405});
   return new Response(null,{status:302,headers:{...previewHeaders,Location:"https://github.com/lucasjanoca/stoski-films/releases/download/delivery-demo-films-v1/stoski-filmes-demo.zip"}});
  }
  if(Object.hasOwn(files,path)){
   if(request.method!=='GET'&&request.method!=='HEAD')return new Response(null,{status:405});
   const asset=files[path];return new Response(request.method==='HEAD'?null:asset.body,{headers:{...previewHeaders,'Content-Type':asset.type}});
  }
  if(path.startsWith('/delivery-demo/'))return new Response('Não encontrado',{status:404,headers:previewHeaders});
  return backend.fetch(request,env);
 },
 scheduled: backend.scheduled
};
