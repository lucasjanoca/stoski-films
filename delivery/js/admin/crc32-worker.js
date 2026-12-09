// Calcula CRC32 de um File em blocos, fora da thread principal.
// Usado apenas se FEATURES.sendCrc32 estiver ativo (proposta para o ZIP64 determinístico).
const TABLE = new Uint32Array(256 * 8);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1;
  TABLE[i] = c >>> 0;
}
for (let i = 0; i < 256; i++) {
  for (let t = 1; t < 8; t++) TABLE[t * 256 + i] = (TABLE[(t - 1) * 256 + i] >>> 8) ^ TABLE[TABLE[(t - 1) * 256 + i] & 0xff];
}

function update(crc, bytes) {
  let c = crc;
  let i = 0;
  const n = bytes.length;
  // slicing-by-8
  while (i + 8 <= n) {
    c ^= bytes[i] | (bytes[i + 1] << 8) | (bytes[i + 2] << 16) | (bytes[i + 3] << 24);
    c = TABLE[7 * 256 + (c & 0xff)] ^ TABLE[6 * 256 + ((c >>> 8) & 0xff)] ^ TABLE[5 * 256 + ((c >>> 16) & 0xff)] ^ TABLE[4 * 256 + (c >>> 24)] ^
      TABLE[3 * 256 + bytes[i + 4]] ^ TABLE[2 * 256 + bytes[i + 5]] ^ TABLE[256 + bytes[i + 6]] ^ TABLE[bytes[i + 7]];
    i += 8;
  }
  while (i < n) c = TABLE[(c ^ bytes[i++]) & 0xff] ^ (c >>> 8);
  return c >>> 0;
}

const CHUNK = 16 * 1024 * 1024;

self.onmessage = async ({ data }) => {
  const file = data.file;
  let crc = 0xFFFFFFFF;
  try {
    for (let offset = 0; offset < file.size; offset += CHUNK) {
      const buffer = await file.slice(offset, Math.min(offset + CHUNK, file.size)).arrayBuffer();
      crc = update(crc, new Uint8Array(buffer));
      self.postMessage({ type: 'progress', done: Math.min(offset + CHUNK, file.size), total: file.size });
    }
    const value = (crc ^ 0xFFFFFFFF) >>> 0;
    self.postMessage({ type: 'done', crc32: value.toString(16).padStart(8, '0') });
  } catch (error) {
    self.postMessage({ type: 'error', message: String(error?.message || error) });
  }
};
