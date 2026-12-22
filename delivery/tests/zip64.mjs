import assert from 'node:assert/strict';
import {test} from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {isZip64Eligible,writeZip64} from '../js/core/zip64.js';

const file=(id,size,filename='filme.mp4')=>({id,size,filename});
const stream=(...chunks)=>new ReadableStream({start(c){for(const chunk of chunks)c.enqueue(chunk);c.close();}});
const encoder=new TextEncoder();
const a=encoder.encode('original 1'),b=encoder.encode('original 2');
test('validates distinct, positive, integer file sizes and 50 GB / 500 GB limits',()=>{
 assert(isZip64Eligible([file('a',50_000_000_000)]));
 assert(!isZip64Eligible([file('a',50_000_000_001)]));
 assert(!isZip64Eligible([file('a',1),file('a',1)]));
 assert(!isZip64Eligible([file('a',0)]));
 assert(!isZip64Eligible([file('a',1.2)]));
 assert(!isZip64Eligible(Array.from({length:11},(_,i)=>file(String(i),50_000_000_000))));
 assert(isZip64Eligible(Array.from({length:10},(_,i)=>file(String(i),50_000_000_000))));
});
test('byte-identical ZIP64: standard Python ZIP reader validates CRC, duplicate names and paths',async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stoski-zip64-')),out=path.join(dir,'case.zip');
 const fd=fs.openSync(out,'w');
 try {
   const result=await writeZip64([file('a',a.length,'../../Vídeo.mp4'),file('b',b.length,'../../Vídeo.mp4')],{
     open:async f=>stream(f.id==='a'?a:b),write:async chunk=>{fs.writeSync(fd,chunk);}
   });
   fs.closeSync(fd);
   assert.equal(Number(result.archiveBytes),fs.statSync(out).size);
   execFileSync('python3',['-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 n=z.namelist(); assert len(n)==2 and n[0]!=n[1] and all('/' not in x and '\\\\' not in x for x in n)
 assert z.testzip() is None
 assert z.read(n[0])==b'original 1' and z.read(n[1])==b'original 2'
 assert all(x.extract_version>=45 for x in z.infolist())
`,out]);
 } finally {try{fs.closeSync(fd)}catch{}fs.rmSync(dir,{recursive:true,force:true});}
});
test('truncated source aborts rather than writing valid central directory',async()=>{
 const chunks=[];
 await assert.rejects(()=>writeZip64([file('a',a.length+1)],{open:async()=>stream(a),write:async c=>chunks.push(c)}),/interrompido/);
 assert.equal(chunks.some(c=>c.length===56&&new DataView(c.buffer,c.byteOffset,c.byteLength).getUint32(0,true)===0x06064b50),false);
});
test('oversized source is rejected before extra payload is written',async()=>{
 await assert.rejects(()=>writeZip64([file('a',a.length-1)],{open:async()=>stream(a),write:async()=>{}}),/tamanho/);
});
test('cancellation cancels underlying stream and never opens later files',async()=>{
 const ctl=new AbortController();let opened=0,cancelled=false;
 await assert.rejects(()=>writeZip64([file('a',a.length),file('b',b.length)],{
   signal:ctl.signal,open:async()=>{opened++;return new ReadableStream({start(c){c.enqueue(a)},cancel(){cancelled=true}})},
   write:async c=>{if(c===a)ctl.abort(new DOMException('Cancelado','AbortError'));}
 }),{name:'AbortError'});
 assert.equal(opened,1);assert(cancelled);
});
test('sink failure cancels upstream and propagates error',async()=>{
 let cancelled=false;await assert.rejects(()=>writeZip64([file('a',a.length)],{
   open:async()=>new ReadableStream({start(c){c.enqueue(a)},cancel(){cancelled=true}}),
   write:async()=>{throw new Error('disk full');}
 }),/disk full/);assert(cancelled);
});
test('backpressure: never starts the next source before previous writes finish',async()=>{
 const events=[];let busy=false;
 await writeZip64([file('a',a.length),file('b',b.length)],{
   open:async f=>{assert(!busy);events.push(f.id);return stream(f.id==='a'?a:b)},
   write:async()=>{assert(!busy);busy=true;await new Promise(r=>setTimeout(r,1));busy=false;}
 });assert.deepEqual(events,['a','b']);
});
test('ZIP64 file and central offsets above 4 GiB (real streamed logical bytes, sparse synthetic file)',{skip:process.env.ZIP64_SPARSE!=='1'},async()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'stoski-zip64-sparse-')),out=path.join(dir,'large.zip');
 const size=2**32+524288,zeros=new Uint8Array(32*1024*1024);
 let pos=0,remaining=size;const fd=fs.openSync(out,'w');
 try{
   const r=await writeZip64([file('large',size,'large.mp4'),file('tiny',a.length,'tiny.mp4')],{
     open:async f=>f.id==='tiny'?stream(a):new ReadableStream({pull(c){if(!remaining){c.close();return;}let n=Math.min(remaining,zeros.length);remaining-=n;c.enqueue(zeros.subarray(0,n));}}),
     write:async chunk=>{if(chunk.buffer!==zeros.buffer)fs.writeSync(fd,chunk,0,chunk.length,pos);pos+=chunk.length;}
   });fs.closeSync(fd);assert.equal(Number(r.archiveBytes),fs.statSync(out).size);
   execFileSync('python3',['-c',`import sys,zipfile
with zipfile.ZipFile(sys.argv[1]) as z:
 m=z.infolist(); assert m[0].file_size>2**32 and m[1].header_offset>2**32
 assert z.testzip() is None and z.read(m[1])==b'original 1'
`,out]); 
 }finally{try{fs.closeSync(fd)}catch{}fs.rmSync(dir,{recursive:true,force:true});}
});

test('interrupted source resumes at the exact byte and yields an identical ZIP',async()=>{
 const data=new Uint8Array(5000).map((_,i)=>i*7),files=[file('a',5000),file('b',a.length)];
 const collect=async options=>{const out=[];await writeZip64(files,{write:async c=>{out.push(Buffer.from(c));},...options});return Buffer.concat(out);};
 const clean=await collect({open:async f=>stream(f.id==='a'?data:a)});
 const offsets=[];let drops=0;
 const resumed=await collect({
   open:async(f,_s,offset)=>{
     if(f.id==='b')return stream(a);
     offsets.push(offset);
     if(offset>=3000)return stream(data.subarray(offset));
     let sent=false;
     return new ReadableStream({pull(c){if(sent)c.error(new TypeError('network'));else{sent=true;c.enqueue(data.subarray(offset,offset+1000));}}});
   },
   recover:async()=>{drops++;}
 });
 assert.deepEqual(offsets,[0,1000,2000,3000]);assert.equal(drops,3);assert(clean.equals(resumed));
});
test('disk failure is never retried; giving up propagates the error',async()=>{
 let recovered=0;
 await assert.rejects(()=>writeZip64([file('a',a.length)],{open:async()=>stream(a),recover:async()=>{recovered++;},write:async()=>{throw new DOMException('cheio','QuotaExceededError');}}),{name:'QuotaExceededError'});
 assert.equal(recovered,0);
 await assert.rejects(()=>writeZip64([file('a',a.length)],{open:async()=>{throw new Error('revogado');},recover:async e=>{throw e;},write:async()=>{}}),/revogado/);
});
