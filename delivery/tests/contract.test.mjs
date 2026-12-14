import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createHash } from 'node:crypto';
import { md5Digest, md5Base64 } from '../js/admin/md5.js';
import { validateUpload, contentTypeFor } from '../js/admin/upload-rules.js';
import { formatDate, endOfDayIso, toDateInput } from '../js/core/format.js';
import { normalizeGallery } from '../js/gallery.js';
import { MultipartUpload } from '../js/admin/uploader.js';

test('MD5 incremental por parte coincide com Node Crypto em limites de bloco', () => {
  for (const n of [0,1,3,55,56,57,63,64,65,127,128,129,1024,1025,1024*1024,5*1024*1024,16*1024*1024]) {
    const bytes = Uint8Array.from({length:n}, (_,i)=>(i*37+19)&255);
    assert.equal(Buffer.from(md5Digest(bytes)).toString('hex'), createHash('md5').update(bytes).digest('hex'));
    assert.equal(md5Base64(bytes), createHash('md5').update(bytes).digest('base64'));
  }
});
test('limite exato 50 GB, cota e MIME', () => {
  assert.equal(validateUpload({name:'a.mov',size:50_000_000_000},'original').ok,true);
  assert.equal(validateUpload({name:'a.mov',size:50_000_000_001},'original').ok,false);
  assert.equal(validateUpload({name:'a.mp4',size:1},'web',{limitBytes:0,committedBytes:0,reservedBytes:0}).ok,false);
  assert.equal(validateUpload({name:'a.mp4',size:11},'web',{limitBytes:100,committedBytes:80,reservedBytes:10}).ok,false);
  assert.equal(contentTypeFor({name:'a.webm'}),'video/webm');
});
test('data de São Paulo e data inválida', () => {
  assert.equal(toDateInput('2026-10-17'),'2026-10-17');
  assert.equal(endOfDayIso('2026-10-17'),'2026-10-18T02:59:59.000Z');
  assert.equal(endOfDayIso('2026-02-30'),null);
});
test('galeria agrupa arquivos separados e não inventa ZIP', () => {
  const data=normalizeGallery({event:{title:'Evento',expiresAt:'2027-01-01T00:00:00Z'},films:[{id:'f1',title:'Filme'}],files:[{id:'o1',filmId:'f1',kind:'original',name:'a.mov',bytes:123},{id:'w1',filmId:'f1',kind:'web',name:'a.mp4',bytes:45}]});
  assert.equal(data.films[0].original.size,123); assert.equal(data.films[0].web.id,'w1'); assert.equal(data.event.expiresAt,'2027-01-01T00:00:00Z'); assert.equal(data.archive.enabled,false);
});
test('multipart: calcula MD5 do Blob real, envia cabeçalho e ordena conclusão', async () => {
  const old=globalThis.window;
  globalThis.window=new EventTarget();
  try {
    const bytes=new Uint8Array(5*1024*1024+19).fill(7);
    const file=new File([bytes],'a.mp4',{type:'video/mp4'});
    const sent=[]; let complete;
    const api={async post(path,body){
      if(path.endsWith('/init')) return {id:'u1',partSize:5*1024*1024,state:'uploading'};
      if(path.endsWith('/parts')) return {url:'https://example.invalid/'+body.partNumber,headers:{'Content-MD5':body.md5},expiresIn:300};
      if(path.endsWith('/complete')) {complete=body;return {id:'u1'};}
      throw Error(path);
    }};
    const upload=new MultipartUpload({api,file,eventId:'e1',kind:'web',title:'A',putPart:async(url,blob,{headers})=>{
      const n=Number(url.split('/').at(-1)); const bytes=Buffer.from(await blob.arrayBuffer());
      assert.equal(headers['Content-MD5'],createHash('md5').update(bytes).digest('base64'));
      sent.push(n);return {etag:String(n).repeat(32)};
    }});
    await upload.start();
    assert.equal(upload.state,'completed');assert.deepEqual(sent.sort(),[1,2]);assert.deepEqual(complete.parts.map(p=>p.partNumber),[1,2]);assert.equal(upload.snapshot().ratio,1);
  }finally {globalThis.window=old;}
});

test('multipart retomado: percorre duas páginas e envia apenas parte ausente', async () => {
  const old=globalThis.window;
  globalThis.window=new EventTarget();
  try {
    const size=5*1024*1024;
    const file=new File([new Uint8Array(size*2+9).fill(9)],'resume.mp4');
    const pages=[]; const sent=[]; let complete;
    const api={async get(path){
      pages.push(path);
      return path.endsWith('after=0') ? {state:'uploading',partSize:size,parts:[{partNumber:1,etag:'1'.repeat(32),bytes:size}],nextAfter:1} : {state:'uploading',partSize:size,parts:[{partNumber:2,etag:'2'.repeat(32),bytes:size}],nextAfter:null};
    },async post(path,body){
      if(path.endsWith('/parts'))return {url:'https://example.invalid/'+body.partNumber,headers:{'Content-MD5':body.md5},expiresIn:300};
      if(path.endsWith('/complete')){complete=body;return {id:'u1'};}
      throw Error(path);
    }};
    const upload=new MultipartUpload({api,file,eventId:'e1',kind:'web',title:'A',resume:{uploadId:'u1',partSize:size},putPart:async(url,blob,{headers})=>{
      sent.push(Number(url.split('/').at(-1)));
      assert.equal(blob.size,9);
      assert.equal(headers['Content-MD5'],createHash('md5').update(Buffer.from(await blob.arrayBuffer())).digest('base64'));
      return {etag:'3'.repeat(32)};
    }});
    await upload.start();
    assert.equal(upload.state,'completed');
    assert.deepEqual(pages,['/admin/uploads/u1?after=0','/admin/uploads/u1?after=1']);
    assert.deepEqual(sent,[3]);assert.deepEqual(complete.parts.map(p=>p.partNumber),[1,2,3]);
  }finally {globalThis.window=old;}
});
