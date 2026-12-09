'use strict';
const $=id=>document.getElementById(id);let widget,eventId=new URLSearchParams(location.search).get('event')||'';
const message=text=>{$('message').textContent=text;};
const errors={sign_in_required:'Entre novamente para continuar.',invalid_access:'Evento ou senha inválidos.',challenge_failed:'Refaça a verificação de segurança.',rate_limited:'Muitas solicitações. Aguarde um minuto.',download_budget_exceeded:'Limite diário de downloads atingido. Tente amanhã.',not_found:'Acesso indisponível, expirado ou revogado.'};
async function api(path,method='GET',data){const r=await fetch('/private-video'+path,{method,credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});const result=await r.json();if(!r.ok)throw new Error(errors[result.error]||'A área privada está temporariamente indisponível.');return result;}
async function guarded(fn){try{message('');await fn();}catch(e){message(e.message);}}
function button(text,fn){const b=document.createElement('button');b.type='button';b.textContent=text;b.addEventListener('click',()=>guarded(fn));return b;}
async function gallery(){
  const e=await api(`/api/events/${eventId}`);$('login').hidden=true;$('gallery').hidden=false;$('title').textContent=e.title;$('expires').textContent=`Disponível até ${new Date(e.expires_at).toLocaleDateString('pt-BR')}. Baixe e guarde seus originais antes dessa data.`;$('files').replaceChildren();
  for(const f of e.files){const article=document.createElement('article'),h=document.createElement('h3'),p=document.createElement('p'),video=document.createElement('video');h.textContent=f.filename;p.textContent=`${(f.bytes/1e9).toFixed(2)} GB`;video.addEventListener('error',()=>message('Não foi possível reproduzir. Tente Assistir novamente para renovar o acesso ou baixe o original e abra em um player compatível.'));video.controls=true;video.preload='none';video.hidden=true;let timer;
    async function source(){const t=await api(`/api/files/${f.id}/ticket`,'POST',{mode:'inline'});const position=video.currentTime,playing=!video.paused;video.src=t.url;video.addEventListener('loadedmetadata',()=>{video.currentTime=position;if(playing)video.play().catch(()=>{});},{once:true});clearTimeout(timer);timer=setTimeout(()=>{if(!video.paused)guarded(source);},240000);}
    article.append(h,p,button('Assistir',async()=>{video.hidden=false;await source();await video.play();}),button('Baixar original',async()=>{const t=await api(`/api/files/${f.id}/ticket`,'POST',{mode:'attachment'});const a=document.createElement('a');a.href=t.url;a.download=f.filename;article.append(a);a.click();a.remove();}),video);$('files').append(article);
  }
}

$('login').elements.event_id.value=eventId;
$('login').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{const data=Object.fromEntries(new FormData(e.target));data.turnstile=window.turnstile.getResponse(widget);try{await api('/api/login','POST',data);e.target.elements.password.value='';eventId=data.event_id;await gallery();}finally{window.turnstile.reset(widget);}});});
$('logout').addEventListener('click',()=>guarded(async()=>{await api('/api/logout','POST',{});location.reload();}));
$('zip').addEventListener('click',()=>guarded(async()=>{const t=await api('/api/events/'+eventId+'/zip','POST',{});const a=document.createElement('a');a.href=t.url;a.download='Stoski-Films.zip';document.body.append(a);a.click();a.remove();}));
window.addEventListener('load',()=>guarded(async()=>{const config=await api('/api/config');if(!config.sitekey||!window.turnstile)throw new Error('Verificação de segurança indisponível.');widget=window.turnstile.render('#challenge',{sitekey:config.sitekey,action:'event_login'});if(eventId){try{await gallery();}catch{}}}));
