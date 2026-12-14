import assert from 'node:assert/strict';
import {test} from 'node:test';
import {archiveEligible,createZip,crc32} from './zip.mjs';
import {demoZip} from './demo-zip.mjs';
test('ZIP real: CRC, central directory, filenames, limit',()=>{
 const bytes=new TextEncoder().encode('123456789');assert.equal(crc32(bytes),0xcbf43926);
 const zip=createZip([{name:'../filme.mp4',data:bytes}]);const v=new DataView(zip.buffer);assert.equal(v.getUint32(0,true),0x04034b50);assert.equal(v.getUint32(14,true),crc32(bytes));assert.equal(v.getUint32(zip.length-22,true),0x06054b50);
 const n=v.getUint16(26,true);assert.equal(new TextDecoder().decode(zip.slice(30,30+n)),'01-.._filme.mp4');
 assert.equal(archiveEligible([{bytes:1048577}]),false);assert.equal(archiveEligible([]),false);assert.throws(()=>createZip([]));
});
test('ZIP demonstrativo contém dois MP4 válidos e instruções',()=>{
 const zip=demoZip();const v=new DataView(zip.buffer);assert.equal(v.getUint16(zip.length-12,true),3);
 const n=v.getUint16(26,true),size=v.getUint32(18,true);const payload=zip.slice(30+n,30+n+size);assert.equal(size,1495);assert.equal(new TextDecoder().decode(payload.slice(4,8)),'ftyp');assert.equal(crc32(payload),v.getUint32(14,true));
});
