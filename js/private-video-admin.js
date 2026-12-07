/* Private delivery lives inside the existing CMS; private privileges require MFA. */
(() => {
  'use strict';
  const base='/private-video', $=id=>document.getElementById('pv-'+id);
  let widget,factor,started=false,pending=null,stopped=false,xhr=null;
  const message=text=>{$('message').textContent=text;};
  const errors={private_area_not_enabled:'As entregas privadas ainda aguardam ativação do armazenamento.',not_found:'Acesso expirado, revogado ou indisponível.',forbidden:'Confirme a verificação em duas etapas.',sign_in_required:'Entre novamente para continuar.',rate_limited:'Aguarde um minuto antes de tentar novamente.',quota_exceeded:'O limite de 1 TB foi atingido.',conflict:'O envio mudou ou o arquivo é diferente. Cancele o envio pendente e tente novamente.',authentication_failed:'Não foi possível confirmar seu acesso.'};
  async function api(path,method='GET',data){
    const r=await fetch(base+'/api/admin'+path,{method,credentials:'same-origin',headers:data===undefined?{}:{'Content-Type':'application/json'},body:data===undefined?undefined:JSON.stringify(data)});
    const result=await r.json().catch(()=>({error:'private_area_not_enabled'}));
    if(!r.ok)throw new Error(errors[result.error]||`Não foi possível concluir: ${result.error}.`);
    return result;
  }
  async function guarded(fn){try{message('');await fn();}catch(e){message(e.message);}}
  function button(label,fn){const b=document.createElement('button');b.type='button';b.className='btn subtle';b.textContent=label;b.addEventListener('click',()=>guarded(fn));return b;}
  function generate(){ $('password').value=Array.from(crypto.getRandomValues(new Uint8Array(24)),x=>x.toString(16).padStart(2,'0')).join(''); }
  async function mfa(){
    $('login').hidden=true;$('mfa').hidden=false;
    const {factors}=await api('/mfa');factor=factors.find(f=>f.type==='totp')?.id;
    if(!factor){const f=await api('/mfa/enroll','POST',{});factor=f.id;$('enrollment').textContent=`Adicione esta chave ao aplicativo autenticador: ${new URL(f.uri).searchParams.get('secret')}. Não compartilhe.`;}
  }
  async function files(event,container){
    container.replaceChildren();
    for(const f of await api(`/events/${event}/files`)){
      const row=document.createElement('p'),label=document.createElement('span');label.textContent=`${f.filename} · ${(f.bytes/1e9).toFixed(2)} GB · ${f.state} `;
      row.append(label,button('Excluir',async()=>{if(confirm(`Excluir definitivamente “${f.filename}”? O cliente perderá acesso imediatamente.`)){const r=await api(`/files/${f.id}/delete`,'POST',{});message(r.removed?'Arquivo excluído.':'Exclusão pendente; o sistema tentará novamente.');await files(event,container);}}));container.append(row);
    }
  }
  async function dashboard(){
    const data=await api('/events');$('login').hidden=true;$('mfa').hidden=true;$('enrollment').textContent='';$('dashboard').hidden=false;
    $('quota').textContent=`Usado ou reservado: ${(data.allocated_bytes/1e9).toFixed(2)} GB de 1.000 GB. Operações de armazenamento e processamento podem gerar custos.`;
    $('events').replaceChildren();$('event').replaceChildren();$('client').replaceChildren();
    for(const c of data.clients){const o=document.createElement('option');o.value=c.id;o.textContent=c.name;$('client').append(o);}
    const states={draft:'Em preparação',active:'Liberado',revoked:'Acesso revogado',deleting:'Exclusão em andamento',deleted:'Excluído'};
    for(const e of data.events){
      const a=document.createElement('article'),h=document.createElement('h3'),p=document.createElement('p'),list=document.createElement('div');h.textContent=`${e.client_name||'Cliente não cadastrado'} · ${e.title}`;
      p.textContent=`${states[e.status]} · ${e.expires_at?'Disponível até '+new Date(e.expires_at).toLocaleDateString('pt-BR'):'90 dias a partir da liberação'}`;a.append(h,p);
      if(['draft','active'].includes(e.status)){
        const o=document.createElement('option');o.value=e.id;o.textContent=h.textContent;$('event').append(o);
        if(e.status==='draft')a.append(button('Liberar ao cliente',async()=>{if(confirm('Liberar os arquivos prontos e iniciar os 90 dias?')){await api(`/events/${e.id}/publish`,'POST',{});await dashboard();}}));
        else a.append(button('Copiar endereço',async()=>{await navigator.clipboard.writeText(`${location.origin}${base}/?event=${e.id}`);message('Endereço copiado.');}),button('Renovar por 90 dias',async()=>{await api(`/events/${e.id}/renew`,'POST',{});await dashboard();}));
        a.append(button('Revogar acesso',async()=>{if(confirm('Revogar este evento e suas sessões?')){await api(`/events/${e.id}/revoke`,'POST',{});await dashboard();}}),button('Trocar senha',async()=>{const value=prompt('Nova senha exclusiva, com pelo menos 20 caracteres:');if(value){await api(`/events/${e.id}/password`,'POST',{password:value});message('Senha alterada; as sessões anteriores foram encerradas.');}}));
      }
      if(e.status!=='deleted')a.append(button('Gerenciar arquivos',()=>files(e.id,list)),list);
      $('events').append(a);
    }
  }
  function putPart(url,headers,blob,onProgress){return new Promise((resolve,reject)=>{
    xhr=new XMLHttpRequest();xhr.open('PUT',url);xhr.timeout=240000;
    for(const [k,v] of Object.entries(headers))xhr.setRequestHeader(k,v);
    xhr.upload.onprogress=e=>onProgress(e.loaded);
    xhr.onload=()=>{if(xhr.status>=200&&xhr.status<300)resolve(xhr.getResponseHeader('ETag'));else reject(new Error('Envio interrompido.'));};
    xhr.onerror=()=>reject(new Error('Falha de conexão.'));xhr.ontimeout=()=>reject(new Error('Tempo de envio excedido.'));xhr.onabort=()=>reject(new Error('Envio pausado ou cancelado.'));xhr.send(blob);
  });}
  async function uploadFile(file,event){
    if(!/\.(mp4|mov|webm)$/i.test(file.name)||file.size<1||file.size>40000000000)throw new Error('Selecione MP4, MOV ou WebM de até 40 GB por arquivo.');
    // A bounded fingerprint avoids resuming a different original with the same name.
    const sample=new Uint8Array(await file.slice(0,1048576).arrayBuffer());
    const fingerprint=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',sample)),b=>b.toString(16).padStart(2,'0')).join('');
    const key=`stoski-upload:${event}:${file.name}:${file.size}:${file.lastModified}:${fingerprint}`;
    let saved=localStorage.getItem(key),u=saved?await api(`/uploads/${saved}`):await api(`/events/${event}/uploads`,'POST',{filename:file.name,bytes:file.size,content_type:file.type||'application/octet-stream'});
    localStorage.setItem(key,u.id);pending={id:u.id,key};$('cancel').hidden=false;
    if(u.state==='ready'){localStorage.removeItem(key);pending=null;return;}
    const count=Math.ceil(file.size/u.part_size),began=performance.now();let sent=0,complete=0;
    const progress=loaded=>{const elapsed=Math.max(1,(performance.now()-began)/1000),speed=(sent+loaded)/elapsed,done=complete+loaded;$('progress').value=done/file.size*100;$('progress').textContent=`${Math.floor(done/file.size*100)}%`;$('upload-status').textContent=`${file.name}: ${(done/1e9).toFixed(2)} / ${(file.size/1e9).toFixed(2)} GB · ${(speed/1e6).toFixed(1)} MB/s · ${speed?Math.ceil((file.size-done)/speed/60):'—'} min restantes`;};
    for(let n=1;n<=count;n++){
      if(stopped)throw new Error('Envio pausado. Selecione os mesmos arquivos para retomar.');
      const blob=file.slice((n-1)*u.part_size,Math.min(n*u.part_size,file.size));
      // Reconfirm signed MD5 even for already acknowledged parts when resuming.
      const md5=btoa(window.SparkMD5.ArrayBuffer.hash(await blob.arrayBuffer(),true));
      if(u.state!=='completing'){
        let last;
        for(let attempt=0;attempt<3;attempt++){
          if(stopped)throw new Error('Envio pausado.');
          try{const signed=await api(`/uploads/${u.id}/parts/${n}/sign`,'POST',{md5});
            if(!(u.parts||[]).includes(n)){const etag=await putPart(signed.url,signed.headers,blob,progress);await api(`/uploads/${u.id}/parts/${n}/ack`,'POST',{md5,etag});sent+=blob.size;}
            last=null;break;
          }catch(e){last=e;if(stopped)throw e;if(attempt<2)await new Promise(r=>setTimeout(r,1000*2**attempt));}
        }
        if(last)throw last;
      }
      complete+=blob.size;progress(0);
    }
    await api(`/uploads/${u.id}/complete`,'POST',{});localStorage.removeItem(key);pending=null;$('cancel').hidden=true;
  }
  async function start(){
    if(started)return;started=true;
    try{
      const r=await fetch(base+'/api/config',{credentials:'same-origin'});if(!r.ok)throw new Error(errors.private_area_not_enabled);const config=await r.json();
      if(!window.turnstile||!config.sitekey)throw new Error('Verificação de segurança indisponível.');
      widget=window.turnstile.render('#pv-challenge',{sitekey:config.sitekey,action:'admin_login'});$('login').hidden=false;
      try{await dashboard();}catch{}
    }catch(e){started=false;message(e.message);}
  }
  document.querySelector('[data-panel="private-delivery"]').addEventListener('click',()=>guarded(start));
  $('login').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{const data=Object.fromEntries(new FormData(e.target));data.turnstile=window.turnstile.getResponse(widget);try{await api('/login','POST',data);e.target.elements.password.value='';await mfa();}finally{window.turnstile.reset(widget);}});});
  $('mfa').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{await api('/mfa/verify','POST',{factor_id:factor,code:e.target.elements.code.value});e.target.reset();await dashboard();});});
  $('client-create').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{await api('/clients','POST',Object.fromEntries(new FormData(e.target)));e.target.reset();await dashboard();});});
  $('create').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{await api('/events','POST',Object.fromEntries(new FormData(e.target)));message('Evento em preparação. Guarde a senha antes de gerar outra.');await dashboard();});});
  $('generate').addEventListener('click',generate);generate();
  $('upload').addEventListener('submit',e=>{e.preventDefault();guarded(async()=>{stopped=false;const submit=e.target.querySelector('button');submit.disabled=true;$('pause').hidden=false;const event=e.target.elements.event_id.value;try{for(const f of Array.from(e.target.elements.file.files))await uploadFile(f,event);message('Arquivos enviados e conferidos.');await dashboard();}finally{submit.disabled=false;$('pause').hidden=true;}});});
  $('pause').addEventListener('click',()=>{stopped=true;xhr?.abort();message('Envio pausado. Selecione os mesmos arquivos para retomar.');});
  $('cancel').addEventListener('click',()=>guarded(async()=>{if(pending&&confirm('Cancelar e excluir as partes deste envio?')){stopped=true;xhr?.abort();const r=await api(`/uploads/${pending.id}/abort`,'POST',{});if(r.removed){localStorage.removeItem(pending.key);pending=null;$('cancel').hidden=true;}await dashboard();}}));
  $('audit').addEventListener('click',()=>guarded(async()=>{$('audit-output').replaceChildren();for(const a of await api('/audit')){const p=document.createElement('p');p.textContent=`${new Date(a.at).toLocaleString('pt-BR')} · ${a.action} · ${a.outcome} · ${a.event_id||''}`;$('audit-output').append(p);}}));
  async function logout(){stopped=true;xhr?.abort();try{await api('/logout','POST',{});}finally{$('dashboard').hidden=true;$('mfa').hidden=true;$('login').hidden=false;$('enrollment').textContent='';$('events').replaceChildren();}}
  $('logout').addEventListener('click',()=>guarded(logout));
  document.addEventListener('stoski:logout',()=>guarded(logout));
})();
