// ZIP64 STORE, com uma única leitura de cada mídia e gravação sequencial.
// Não acumula o conteúdo dos vídeos: conserva apenas cabeçalhos e CRCs no índice.
const MAX_FILE_BYTES = 50_000_000_000;
const MAX_ARCHIVE_BYTES = 500_000_000_000;
const MAX_ARCHIVE_FILES = 200;
const encoder = new TextEncoder();
const crcTable = Uint32Array.from({length:256}, (_,i) => {
  for (let b=0;b<8;b++) i=(i>>>1)^((i&1)?0xedb88320:0);
  return i>>>0;
});
const crcUpdate = (crc, chunk) => {
  for(let i=0;i<chunk.length;i++) crc=(crc>>>8)^crcTable[(crc^chunk[i])&255];
  return crc>>>0;
};
const block = n => {
  const bytes=new Uint8Array(n), v=new DataView(bytes.buffer);
  return {bytes,u16:(o,x)=>v.setUint16(o,x,true),u32:(o,x)=>v.setUint32(o,x,true),u64:(o,x)=>v.setBigUint64(o,BigInt(x),true)};
};
const U32_MAX=0xffffffff, U16_MAX=0xffff, FLAGS=0x0808; // UTF-8 + data descriptor
function filename(name, index) {
  const safe=String(name||'filme').replace(/[\x00-\x1f\x7f/\\:*?"<>|]/g,'_').replace(/[. ]+$/g,'').slice(0,180).toWellFormed()||'filme';
  return encoder.encode(String(index+1).padStart(3,'0')+'-'+safe);
}
export function isZip64Eligible(files) {
  if(!Array.isArray(files)||!files.length||files.length>MAX_ARCHIVE_FILES) return false;
  const ids=new Set(); let bytes=0;
  for(const f of files) {
    if(typeof f?.id!=='string'||!f.id||ids.has(f.id)||!Number.isSafeInteger(f.size)||f.size<=0||f.size>MAX_FILE_BYTES)return false;
    ids.add(f.id);bytes+=f.size;
  }
  return bytes<=MAX_ARCHIVE_BYTES;
}
function localHeader(name,size) {
  const h=block(30), extra=block(20);
  h.u32(0,0x04034b50);h.u16(4,45);h.u16(6,FLAGS);h.u16(12,0x21);
  h.u32(18,U32_MAX);h.u32(22,U32_MAX);h.u16(26,name.length);h.u16(28,extra.bytes.length);
  extra.u16(0,0x0001);extra.u16(2,16);extra.u64(4,size);extra.u64(12,size);
  return [h.bytes,name,extra.bytes];
}
function descriptor(crc,size) {
  const d=block(24);d.u32(0,0x08074b50);d.u32(4,crc);d.u64(8,size);d.u64(16,size);return d.bytes;
}
function centralHeader({name,size,crc,offset}) {
  const h=block(46), extra=block(28);
  h.u32(0,0x02014b50);h.u16(4,45);h.u16(6,45);h.u16(8,FLAGS);h.u16(14,0x21);h.u32(16,crc);
  h.u32(20,U32_MAX);h.u32(24,U32_MAX);h.u16(28,name.length);h.u16(30,extra.bytes.length);h.u32(42,U32_MAX);
  extra.u16(0,0x0001);extra.u16(2,24);extra.u64(4,size);extra.u64(12,size);extra.u64(20,offset);
  return [h.bytes,name,extra.bytes];
}
function footer(count,centralSize,centralOffset,zip64Offset) {
  const e=block(56), locator=block(20), end=block(22);
  e.u32(0,0x06064b50);e.u64(4,44);e.u16(12,45);e.u16(14,45);
  e.u64(24,count);e.u64(32,count);e.u64(40,centralSize);e.u64(48,centralOffset);
  locator.u32(0,0x07064b50);locator.u64(8,zip64Offset);locator.u32(16,1);
  end.u32(0,0x06054b50);end.u16(8,U16_MAX);end.u16(10,U16_MAX);end.u32(12,U32_MAX);end.u32(16,U32_MAX);
  return [e.bytes,locator.bytes,end.bytes];
}
/**
 * Grava ZIP64 diretamente no destino. open(file,signal) retorna ReadableStream<Uint8Array>.
 * write(chunk) deve aguardar efetivamente a gravação para aplicar backpressure.
 * O chamador fecha o destino apenas após sucesso e aborta o arquivo em qualquer erro.
 *
 * Retomada (opcional): se a leitura de um original cair, recover(error,{file,offset,attempt,signal}) decide.
 * Resolver = reabrir com open(file,signal,offset) a partir do byte exato já gravado; rejeitar = desistir.
 * O CRC continua de onde parou, então o ZIP final é idêntico ao de um download sem falhas.
 * Falhas de gravação (disco cheio) e tamanho divergente nunca são retomadas.
 */
export async function writeZip64(files,{open,write,signal,recover,onProgress=()=>{}}) {
  if(!isZip64Eligible(files)) throw new RangeError('Coleção inválida ou acima do limite.');
  if(typeof open!=='function'||typeof write!=='function')throw new TypeError('Destino inválido.');
  const abort=()=>{if(signal?.aborted)throw signal.reason??new DOMException('Cancelado','AbortError');};
  let offset=0n, downloaded=0;
  const total=files.reduce((s,f)=>s+f.size,0), central=[];
  const put=async chunk=>{abort();await write(chunk);offset+=BigInt(chunk.byteLength);};
  for(const [index,file] of files.entries()) {
    abort();
    const name=filename(file.filename,index), start=offset;
    let crc=0xffffffff, seen=0, attempt=0, started=false;
    while(seen<file.size||!started) {
      abort();
      let reader=null, failure=null, ended=false;
      const cancel=()=>{void reader?.cancel(signal?.reason).catch(()=>{});};
      try {
        // Autoriza cada original através do mesmo endpoint individual; a fonte deve ser um stream.
        try {
          const stream=await open(file,signal,seen);
          if(!stream||typeof stream.getReader!=='function')throw new Error('Original indisponível.');
          reader=stream.getReader();
        } catch(error) {abort();failure=error;}
        if(reader) {
          signal?.addEventListener('abort',cancel,{once:true});
          abort();
          if(!started){for(const piece of localHeader(name,file.size))await put(piece);started=true;}
          while(true) {
            abort();
            let result;
            try {result=await reader.read();} catch(error) {abort();failure=error;break;}
            abort();
            if(result.done){ended=true;break;}
            const value=result.value;
            if(!(value instanceof Uint8Array))throw new TypeError('Resposta de mídia inválida.');
            if(seen+value.byteLength>file.size)throw new Error('O tamanho do original não corresponde à entrega.');
            crc=crcUpdate(crc,value);
            await put(value);
            seen+=value.byteLength;downloaded+=value.byteLength;
            if(value.byteLength)attempt=0;
            onProgress({downloaded,total,index:index+1,count:files.length});
          }
          if(ended&&seen<file.size)failure=new Error('O original foi interrompido antes de estar completo.');
        }
      } finally {
        signal?.removeEventListener('abort',cancel);
        if(reader){if(!ended)await reader.cancel().catch(()=>{});reader.releaseLock();}
      }
      if(failure) {
        if(!recover)throw failure;
        await recover(failure,{file,offset:seen,attempt:++attempt,signal});
      }
    }
    crc=(crc^0xffffffff)>>>0;
    await put(descriptor(crc,file.size));
    central.push({name,size:file.size,crc,offset:start});
  }
  const centralOffset=offset;
  for(const entry of central) for(const piece of centralHeader(entry))await put(piece);
  const centralSize=offset-centralOffset, zip64Offset=offset;
  for(const piece of footer(central.length,centralSize,centralOffset,zip64Offset))await put(piece);
  abort();
  return {archiveBytes:offset,files:central.length,downloaded};
}
