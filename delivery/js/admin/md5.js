// MD5 somente para integridade Content-MD5.
// Não utilizar para autenticação ou armazenamento de senhas.

const S = [
  7,12,17,22,
  5,9,14,20,
  4,11,16,23,
  6,10,15,21
];

const K = Uint32Array.from(
  {length:64},
  (_, i) => Math.floor(
    Math.abs(Math.sin(i+1))*0x100000000
  )
);

const rotl = (x,n) => (x<<n)|(x>>>(32-n));

export function md5Digest(bytes) {
  if (!(bytes instanceof Uint8Array)) {
    throw new TypeError('Expected Uint8Array');
  }

  let h0=0x67452301;
  let h1=0xefcdab89;
  let h2=0x98badcfe;
  let h3=0x10325476;

  const words = new Uint32Array(16);

  function block(view, offset) {
    for (let j=0;j<16;j++) {
      words[j]=view.getUint32(offset+4*j,true);
    }

    let a=h0,b=h1,c=h2,d=h3;

    for (let i=0;i<64;i++) {
      const round=i>>>4;
      let f,g;

      if (round===0) {
        f=(b&c)|(~b&d);
        g=i;
      } else if (round===1) {
        f=(d&b)|(~d&c);
        g=(5*i+1)&15;
      } else if (round===2) {
        f=b^c^d;
        g=(3*i+5)&15;
      } else {
        f=c^(b|~d);
        g=(7*i)&15;
      }

      const t=(a+f+K[i]+words[g])|0;

      [a,b,c,d]=[
        d,
        (b+rotl(t,S[round*4+(i&3)]))|0,
        b,
        c
      ];
    }

    h0=(h0+a)|0;
    h1=(h1+b)|0;
    h2=(h2+c)|0;
    h3=(h3+d)|0;
  }

  const view=new DataView(
    bytes.buffer,
    bytes.byteOffset,
    bytes.byteLength
  );

  const full=bytes.length-bytes.length%64;

  for(let offset=0;offset<full;offset+=64) {
    block(view,offset);
  }

  const rem=bytes.length-full;
  const tail=new Uint8Array(rem<56?64:128);

  tail.set(bytes.subarray(full));
  tail[rem]=0x80;

  const tv=new DataView(tail.buffer);

  tv.setUint32(
    tail.length-8,
    (bytes.length*8)>>>0,
    true
  );

  tv.setUint32(
    tail.length-4,
    Math.floor(bytes.length/0x20000000)>>>0,
    true
  );

  for(let offset=0;offset<tail.length;offset+=64) {
    block(tv,offset);
  }

  const out=new Uint8Array(16);
  const ov=new DataView(out.buffer);

  [h0,h1,h2,h3].forEach(
    (h,i)=>ov.setUint32(i*4,h,true)
  );

  return out;
}

export function md5Base64(bytes) {
  return btoa(
    String.fromCharCode(...md5Digest(bytes))
  );
}