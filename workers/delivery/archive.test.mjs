import test from 'node:test';
import assert from 'node:assert/strict';
import { ZipReader, Uint8ArrayReader, Uint8ArrayWriter } from '@zip.js/zip.js/index-native.js';
import { zipStream } from './archive.mjs';
import { crc32 } from './zip.mjs';

const files = [1,2].map(n => ({ id: String(n), bytes: 65540, name: '../vídeo.mp4' }));
const sample = Uint8Array.from({length:65540}, (_,i) => i % 251);
const object = () => ({size: sample.length, body: new Blob([sample]).stream()});

test('ZIP64 privado por fluxo preserva bytes, nomes distintos, CRC e controle por entrada', async () => {
  let checks = 0;
  const stream = zipStream(files, object, () => checks++, assert.fail);
  const bytes = new Uint8Array(await new Response(stream.body).arrayBuffer());
  await stream.task;
  assert.equal(checks, 3);
  assert.ok(Buffer.from(bytes).includes(Buffer.from([0x50,0x4b,0x06,0x06])));
  const reader = new ZipReader(new Uint8ArrayReader(bytes), { useWebWorkers:false });
  const entries = await reader.getEntries();
  assert.equal(entries.length,2);
  for (const [i,entry] of entries.entries()) {
    assert.equal(entry.filename, (i+1)+'_.._vídeo.mp4');
    assert.equal(entry.signature,crc32(sample));
    assert.deepEqual(await entry.getData(new Uint8ArrayWriter(), {checkSignature:true}),sample);
  }
  await reader.close();
});

for (const mode of ['revoked','truncated','missing']) {
  test('ZIP64 interrompido sem pacote parcial válido — '+mode, async () => {
    let reads=0, failures=0;
    const stream=zipStream(files, () => {
      reads++;
      if(mode==='missing') return null;
      if(mode==='truncated') return {size:sample.length, body:new Blob(['x']).stream()};
      return object();
    }, () => { if(mode==='revoked' && reads) throw Error('revoked'); }, () => {failures++;});
    await assert.rejects(new Response(stream.body).arrayBuffer());
    await stream.task;
    assert.equal(reads,1);
    assert.equal(failures,1);
  });
}
