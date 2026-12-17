// ZIP STORE (no recompression). Deliberately bounded for free-tier smoke tests.
export const MAX_ARCHIVE_BYTES = 1024 * 1024;
export const MAX_ARCHIVE_FILES = 20;
const encoder = new TextEncoder();
const table = Uint32Array.from({length:256},(_,i)=>{for(let b=0;b<8;b++) i=(i>>>1)^((i&1)?0xedb88320:0);return i>>>0;});
export function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=(c>>>8)^table[(c^b)&255];return (c^0xffffffff)>>>0;}
export function archiveEligible(files){return files.length>0&&files.length<=MAX_ARCHIVE_FILES&&files.every(f=>Number.isSafeInteger(Number(f.bytes))&&Number(f.bytes)>0)&&files.reduce((s,f)=>s+Number(f.bytes),0)<=MAX_ARCHIVE_BYTES;}
export function createZip(entries){
  if(!archiveEligible(entries.map(e=>({bytes:e.data.length}))))throw new RangeError('Archive limit');
  const chunks=[],central=[];let offset=0,centralSize=0;
  const make=n=>{const b=new Uint8Array(n),v=new DataView(b.buffer);return {b,u16:(o,x)=>v.setUint16(o,x,true),u32:(o,x)=>v.setUint32(o,x,true)};};
  for(const [i,entry] of entries.entries()){
    const clean=String(entry.name).replace(/[\x00-\x1f\x7f\\/:*?"<>|]/g,'_').slice(0,180)||'arquivo';
    const name=encoder.encode(String(i+1).padStart(2,'0')+'-'+clean),data=entry.data,crc=crc32(data);
    const l=make(30);l.u32(0,0x04034b50);l.u16(4,20);l.u16(6,0x800);l.u16(12,0x21);l.u32(14,crc);l.u32(18,data.length);l.u32(22,data.length);l.u16(26,name.length);
    const c=make(46);c.u32(0,0x02014b50);c.u16(4,20);c.u16(6,20);c.u16(8,0x800);c.u16(14,0x21);c.u32(16,crc);c.u32(20,data.length);c.u32(24,data.length);c.u16(28,name.length);c.u32(42,offset);
    chunks.push(l.b,name,data);central.push(c.b,name);offset+=30+name.length+data.length;centralSize+=46+name.length;
  }
  const end=make(22);end.u32(0,0x06054b50);end.u16(8,entries.length);end.u16(10,entries.length);end.u32(12,centralSize);end.u32(16,offset);
  const out=new Uint8Array(offset+centralSize+22);let pos=0;for(const part of [...chunks,...central,end.b]){out.set(part,pos);pos+=part.length;}return out;
}
