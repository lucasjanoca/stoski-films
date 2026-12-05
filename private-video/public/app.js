'use strict';
const admin=document.body.dataset.admin==='true';
const $=id=>document.getElementById(id);
let widget, factor, eventId=new URLSearchParams(location.search).get('event')||'', pendingUpload=null;
const message=text=>{$('message').textContent=text;};
const errors={sign_in_required:'Entre novamente para continuar.',invalid_access:'Evento ou senha inválidos.',challenge_failed:'Refaça a verificação de segurança.',rate_limited:'Muitas tentativas. Aguarde um minuto.',forbidden:'Acesso não autorizado. A administração exige duas etapas.',quota_exceeded:'O limite de 1 TB foi atingido.',private_area_not_enabled:'A área privada ainda não foi liberada.',authentication_failed:'Não foi possível confirmar seu acesso.',not_found:'Acesso indisponível, expirado ou revogado.'};
async function api(path,method='GET',data){
  const r=await fetch(path,{method,credentials:'same-origin',headers:data!==undefined?{'Content-Type':'application/json'}:{},body:data===undefined?undefined:JSON.stringify(data)});
  const result=await r.json(); if(!r.ok)throw new Error(errors[result.error]||`Não foi possível concluir (${result.error}).`);return result;
}
async function guarded(fn){try{message('');await fn();}catch(e){message(e.message);}}
function button(text,fn){const b=document.createElement('button');b.type='button';b.textContent=text;b.addEventListener('click',()=>guarded(fn));return b;}
function generate(){const bytes=crypto.getRandomValues(new Uint8Array(24));$('event-password').value=Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');}
async function showMfa(){
  $('login').hidden=true;$('mfa').hidden=false;
  const {factors}=await api('/api/admin/mfa');factor=factors.find(f=>f.type==='totp')?.id;
  if(!factor){const data=await api('/api/admin/mfa/enroll','POST',{});factor=data.id;const u=new URL(data.uri);$('enrollment').textContent=`Adicione uma conta no seu aplicativo autenticador usando esta chave: ${u.searchParams.get('secret')}. Não compartilhe esta chave.`;}
}
async function dashboard(){
  const data=await api('/api/admin/events');$('login').hidden=true;$('mfa').hidden=true;$('enrollment').textContent='';$('dashboard').hidden=false;
  $('quota').textContent=`Espaço usado ou reservado: ${(data.allocated_bytes/1e9).toFixed(2)} GB de 1.000 GB.`;
  $('events').replaceChildren();$('upload-event').replaceChildren();
  for(const e of data.events){const a=document.createElement('article'),h=document.createElement('h3'),p=document.createElement('p');h.textContent=e.title;p.textContent=`${e.status} · disponível até ${new Date(e.expires_at).toLocaleDateString('pt-BR')}`;a.append(h,p);
    a.append(button('Copiar endereço',async()=>{await navigator.clipboard.writeText(`${location.origin}/?event=${e.id}`);message('Endereço copiado.');}));
    if(e.status==='active'){a.append(button('Renovar por 90 dias',async()=>{await api(`/api/admin/events/${e.id}/renew`,'POST',{});await dashboard();}));a.append(button('Revogar acesso',async()=>{if(confirm('Bloquear o acesso deste evento agora?')){await api(`/api/admin/events/${e.id}/revoke`,'POST',{});await dashboard();}}));const o=document.createElement('option');o.value=e.id;o.textContent=e.title;$('upload-event').append(o);}
    $('events').append(a);
  }
}
async function gallery(){
  const e=await api(`/api/events/${eventId}`);$('login').hidden=true;$('gallery').hidden=false;$('title').textContent=e.title;$('expires').textContent=`Disponível até ${new Date(e.expires_at).toLocaleDateString('pt-BR')}. Baixe e guarde seus originais antes dessa data.`;$('files').replaceChildren();
  for(const f of e.files){const article=document.createElement('article'),h=document.createElement('h3'),p=document.createElement('p'),video=document.createElement('video');h.textContent=f.filename;p.textContent=`${(f.bytes/1e9).toFixed(2)} GB`;video.controls=true;video.preload='none';video.hidden=true;let timer;
    async function source(){const t=await api(`/api/files/${f.id}/ticket`,'POST',{mode:'inline'});const position=video.currentTime,playing=!video.paused;video.src=t.url;video.addEventListener('loadedmetadata',()=>{video.currentTime=position;if(playing)video.play().catch(()=>{});},{once:true});clearTimeout(timer);timer=setTimeout(()=>guarded(source),240000);}
    article.append(h,p,button('Assistir',async()=>{video.hidden=false;await source();await video.play();}),button('Baixar original',async()=>{const t=await api(`/api/files/${f.id}/ticket`,'POST',{mode:'attachment'});const a=document.createElement('a');a.href=t.url;a.download=f.filename;article.append(a);a.click();a.remove();}),video);$('files').append(article);
  }
}
async function start(){
  if(!admin)$('login').elements.event_id.value=eventId;
  const config=await api('/api/config');
  if(!config.sitekey)throw new Error('Verificação de segurança ainda não configurada.');
  if(!window.turnstile)throw new Error('Não foi possível carregar a verificação de segurança. Recarregue a página.');
  widget=window.turnstile.render('#challenge',{sitekey:config.sitekey,action:admin?'admin_login':'event_login'});
  if(admin){try{await dashboard();}catch{/* Login remains visible. */}}else if(eventId){try{await gallery();}catch{/* Login remains visible. */}}
}
$('login').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{const data=Object.fromEntries(new FormData(e.target));data.turnstile=window.turnstile.getResponse(widget);try{await api(admin?'/api/admin/login':'/api/login','POST',data);e.target.elements.password.value='';if(admin)await showMfa();else{eventId=data.event_id;await gallery();}}finally{window.turnstile.reset(widget);}});});
$('logout').addEventListener('click',()=>guarded(async()=>{await api(admin?'/api/admin/logout':'/api/logout','POST',{});location.reload();}));
if(admin){
  $('mfa').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{await api('/api/admin/mfa/verify','POST',{factor_id:factor,code:e.target.elements.code.value});e.target.reset();await dashboard();});});
  $('generate').addEventListener('click',generate);generate();
  $('create').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{const data=Object.fromEntries(new FormData(e.target));const result=await api('/api/admin/events','POST',data);$('created').textContent=`Evento criado: ${location.origin}/?event=${result.id}. Guarde a senha exibida acima antes de gerar outra.`;await dashboard();});});
  $('audit').addEventListener('click',()=>guarded(async()=>{$('audit-output').textContent=JSON.stringify(await api('/api/admin/audit'),null,2);}));
  $('upload').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{
    const file=e.target.elements.file.files[0],event=e.target.elements.event_id.value;if(!file)return;
    const key=`stoski-upload:${event}:${file.name}:${file.size}:${file.lastModified}`;let saved=localStorage.getItem(key),u;
    if(saved){u=await api(`/api/admin/uploads/${saved}`);}else{u=await api(`/api/admin/events/${event}/uploads`,'POST',{filename:file.name,bytes:file.size,content_type:file.type||'application/octet-stream'});localStorage.setItem(key,u.id);}
    pendingUpload={id:u.id,key};$('cancel-upload').hidden=false;const submit=e.target.querySelector('button');submit.disabled=true;
    try{const count=Math.ceil(file.size/u.part_size);for(let n=1;n<=count;n++){if(!(u.parts||[]).includes(n)){const r=await fetch(`/api/admin/uploads/${u.id}/parts/${n}`,{method:'PUT',body:file.slice((n-1)*u.part_size,Math.min(n*u.part_size,file.size)),credentials:'same-origin'});if(!r.ok){const err=await r.json();throw new Error(errors[err.error]||'Envio interrompido. Entre novamente se necessário e selecione o mesmo arquivo para retomar.');}}$('progress').value=n/count*100;$('upload-status').textContent=`Parte ${n} de ${count} enviada.`;}
      await api(`/api/admin/uploads/${u.id}/complete`,'POST',{});localStorage.removeItem(key);pendingUpload=null;$('cancel-upload').hidden=true;message('Original enviado e conferido.');await dashboard();
    }finally{submit.disabled=false;}
  });});
  $('cancel-upload').addEventListener('click',()=>guarded(async()=>{if(pendingUpload&&confirm('Cancelar este envio e remover as partes já enviadas?')){const r=await api(`/api/admin/uploads/${pendingUpload.id}/abort`,'POST',{});if(r.removed){localStorage.removeItem(pendingUpload.key);pendingUpload=null;$('cancel-upload').hidden=true;}message(r.removed?'Envio cancelado.':'Reserva mantida para conferência do armazenamento.');await dashboard();}}));
}
window.addEventListener('load',()=>guarded(start));
