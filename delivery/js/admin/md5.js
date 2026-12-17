// MD5 usado somente para o cabeçalho Content-MD5 exigido pelo R2 em cada parte do upload.
// Não use para senhas ou autenticação.

const S = [7, 12, 17, 22, 5, 9, 14, 20, 4, 11, 16, 23, 6, 10, 15, 21];
const K = new Int32Array(64);
for (let i = 0; i < 64; i++) K[i] = Math.floor(Math.abs(Math.sin(i + 1)) * 0x100000000) | 0;

/** Retorna o digest MD5 (16 bytes) de um Uint8Array. */
export function md5Digest(bytes) {
  if (!(bytes instanceof Uint8Array)) throw new TypeError('Expected Uint8Array');
  let h0 = 0x67452301, h1 = 0xefcdab89 | 0, h2 = 0x98badcfe | 0, h3 = 0x10325476;
  const w = new Int32Array(16);

  const block = (view, offset) => {
    for (let j = 0; j < 16; j++) w[j] = view.getInt32(offset + 4 * j, true);
    let a = h0, b = h1, c = h2, d = h3;
    for (let i = 0; i < 64; i++) {
      let f, g;
      if (i < 16) { f = (b & c) | (~b & d); g = i; }
      else if (i < 32) { f = (d & b) | (~d & c); g = (5 * i + 1) & 15; }
      else if (i < 48) { f = b ^ c ^ d; g = (3 * i + 5) & 15; }
      else { f = c ^ (b | ~d); g = (7 * i) & 15; }
      const t = (a + f + K[i] + w[g]) | 0;
      const s = S[((i >>> 4) << 2) | (i & 3)];
      a = d; d = c; c = b;
      b = (b + ((t << s) | (t >>> (32 - s)))) | 0;
    }
    h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
  };

  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const full = bytes.length - (bytes.length % 64);
  for (let offset = 0; offset < full; offset += 64) block(view, offset);

  const rem = bytes.length - full;
  const tail = new Uint8Array(rem < 56 ? 64 : 128);
  tail.set(bytes.subarray(full));
  tail[rem] = 0x80;
  const tv = new DataView(tail.buffer);
  tv.setUint32(tail.length - 8, (bytes.length * 8) >>> 0, true);
  tv.setUint32(tail.length - 4, Math.floor(bytes.length / 0x20000000) >>> 0, true);
  for (let offset = 0; offset < tail.length; offset += 64) block(tv, offset);

  const out = new Uint8Array(16);
  const ov = new DataView(out.buffer);
  [h0, h1, h2, h3].forEach((h, i) => ov.setInt32(i * 4, h, true));
  return out;
}

/** MD5 em Base64, o formato do cabeçalho Content-MD5. */
export function md5Base64(bytes) {
  let binary = '';
  for (const byte of md5Digest(bytes)) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Calcula o Content-MD5 de um Blob (uma parte do arquivo). */
export async function blobMd5Base64(blob) {
  return md5Base64(new Uint8Array(await blob.arrayBuffer()));
}
