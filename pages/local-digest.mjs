// SHA-1 (Git object IDs) and SHA-256 for LAN HTTP, where SubtleCrypto is unavailable.
// Process the source in 64-byte blocks, allocating only the final padding block(s).
const round256=Uint32Array.of(
  0x428a2f98,0x71374491,0xb5c0fbcf,0xe9b5dba5,0x3956c25b,0x59f111f1,0x923f82a4,0xab1c5ed5,
  0xd807aa98,0x12835b01,0x243185be,0x550c7dc3,0x72be5d74,0x80deb1fe,0x9bdc06a7,0xc19bf174,
  0xe49b69c1,0xefbe4786,0x0fc19dc6,0x240ca1cc,0x2de92c6f,0x4a7484aa,0x5cb0a9dc,0x76f988da,
  0x983e5152,0xa831c66d,0xb00327c8,0xbf597fc7,0xc6e00bf3,0xd5a79147,0x06ca6351,0x14292967,
  0x27b70a85,0x2e1b2138,0x4d2c6dfc,0x53380d13,0x650a7354,0x766a0abb,0x81c2c92e,0x92722c85,
  0xa2bfe8a1,0xa81a664b,0xc24b8b70,0xc76c51a3,0xd192e819,0xd6990624,0xf40e3585,0x106aa070,
  0x19a4c116,0x1e376c08,0x2748774c,0x34b0bcb5,0x391c0cb3,0x4ed8aa4a,0x5b9cca4f,0x682e6ff3,
  0x748f82ee,0x78a5636f,0x84c87814,0x8cc70208,0x90befffa,0xa4506ceb,0xbef9a3f7,0xc67178f2
);
const round1=[0x5a827999,0x6ed9eba1,0x8f1bbcdc,0xca62c1d6];
const rotateRight=(x,n)=>(x>>>n)|(x<<(32-n));

function sha256(state,w) {
  for (let i=16;i<64;i++) {
    const a=w[i-15], b=w[i-2];
    w[i]=w[i-16]+(rotateRight(a,7)^rotateRight(a,18)^(a>>>3))+w[i-7]+(rotateRight(b,17)^rotateRight(b,19)^(b>>>10));
  }
  let [a,b,c,d,e,f,g,h]=state;
  for (let i=0;i<64;i++) {
    const t1=h+(rotateRight(e,6)^rotateRight(e,11)^rotateRight(e,25))+((e&f)^(~e&g))+round256[i]+w[i];
    const t2=(rotateRight(a,2)^rotateRight(a,13)^rotateRight(a,22))+((a&b)^(a&c)^(b&c));
    h=g; g=f; f=e; e=(d+t1)>>>0; d=c; c=b; b=a; a=(t1+t2)>>>0;
  }
  state[0]+=a; state[1]+=b; state[2]+=c; state[3]+=d;
  state[4]+=e; state[5]+=f; state[6]+=g; state[7]+=h;
}
function sha1(state,w) {
  for (let i=16;i<80;i++) w[i]=rotateRight(w[i-3]^w[i-8]^w[i-14]^w[i-16],31);
  let [a,b,c,d,e]=state;
  for (let i=0;i<80;i++) {
    const phase=Math.floor(i/20);
    let f;
    if (phase===0) f=(b&c)|(~b&d);
    else if (phase===2) f=(b&c)|(b&d)|(c&d);
    else f=b^c^d;
    const next=(rotateRight(a,27)+f+e+round1[phase]+w[i])>>>0;
    e=d; d=c; c=rotateRight(b,2); b=a; a=next;
  }
  state[0]+=a; state[1]+=b; state[2]+=c; state[3]+=d; state[4]+=e;
}
export function localDigest(source,algorithm) {
  if (algorithm!=='SHA-1' && algorithm!=='SHA-256') throw Error('Algoritmo de huella incompatible.');
  const bytes=source instanceof ArrayBuffer ? new Uint8Array(source) : new Uint8Array(source.buffer,source.byteOffset,source.byteLength);
  const is256=algorithm==='SHA-256';
  const state=is256 ? Uint32Array.of(0x6a09e667,0xbb67ae85,0x3c6ef372,0xa54ff53a,0x510e527f,0x9b05688c,0x1f83d9ab,0x5be0cd19) :
    Uint32Array.of(0x67452301,0xefcdab89,0x98badcfe,0x10325476,0xc3d2e1f0);
  const words=new Uint32Array(is256?64:80), compress=is256?sha256:sha1;
  function blocks(view) {
    for (let i=0;i+64<=view.byteLength;i+=64) {
      for (let j=0;j<16;j++) words[j]=view.getUint32(i+4*j);
      compress(state,words);
    }
  }
  blocks(new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength));
  const rem=bytes.length%64, final=new Uint8Array(rem<56?64:128), view=new DataView(final.buffer);
  final.set(bytes.subarray(bytes.length-rem)); final[rem]=0x80;
  view.setUint32(final.length-8,Math.floor(bytes.length/0x20000000)); view.setUint32(final.length-4,bytes.length*8);
  blocks(view);
  return Array.from(state,w=>w.toString(16).padStart(8,'0')).join('');
}
