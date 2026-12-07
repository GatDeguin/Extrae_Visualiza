export const PACKED_SEQUENCE_FORMAT = 'h553-packed-v1';
export const PACKED_SEQUENCE_TYPE = 'application/vnd.slt-lsa.h553-packed';

const pointsPerFrame = 553;
const worldPerFrame = 75;
const maskBytes = 72;
const coordinateWords = (pointsPerFrame + worldPerFrame) * 3;
const frameBytes = coordinateWords * 4 + maskBytes;
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;
const text = new TextDecoder('utf-8', {fatal:true});
const missing = value => Number.isNaN(value) ? null : value;

function invalid() {
  return new Error('El bloque binario H553 está incompleto o tiene un formato inválido.');
}

export function decodePackedSequence(buffer) {
  if (!(buffer instanceof ArrayBuffer) || buffer.byteLength < 4) throw invalid();
  const view = new DataView(buffer);
  const headerLength = view.getUint32(0, true);
  const start = 4 + headerLength;
  if (!headerLength || headerLength%4 || start>buffer.byteLength) throw invalid();

  let header;
  try { header = JSON.parse(text.decode(new Uint8Array(buffer,4,headerLength))); }
  catch { throw invalid(); }
  const sequence = header?.sequence;
  if (header?.schema !== 'slt-lsa-packed-playback/1' || !Array.isArray(sequence?.frames)
      || !sequence.frames.length || start + frameBytes*sequence.frames.length !== buffer.byteLength) throw invalid();

  const bytes = new Uint8Array(buffer);
  for (const [index,frame] of sequence.frames.entries()) {
    if (!frame || typeof frame!=='object' || Array.isArray(frame) || Object.hasOwn(frame,'points')
        || Object.hasOwn(frame,'world')) throw invalid();
    const offset = start + index*frameBytes;
    const coordinates = littleEndian ? new Float32Array(buffer,offset,coordinateWords)
      : Float32Array.from({length:coordinateWords},(_,axis)=>view.getFloat32(offset+axis*4,true));
    const mask = offset + coordinateWords*4;
    if (bytes[mask+69]>1 || bytes[mask+70] || bytes[mask+71]) throw invalid();
    const points = [];
    for (let slot=0;slot<pointsPerFrame;slot++) {
      const base = slot*3;
      const x=coordinates[base], y=coordinates[base+1], z=coordinates[base+2];
      const usable=(bytes[mask+(slot>>3)]>>(slot&7))&1;
      if (Number.isNaN(x) || Number.isNaN(y)) {
        if (usable) throw invalid();
        continue;
      }
      const point=[slot,x,y,missing(z)];
      if (!usable) point.push(0);
      points.push(point);
    }
    frame.points = points;
    const world = coordinates.subarray(pointsPerFrame*3);
    if (world.some(value=>!Number.isNaN(value))) {
      const triples = Array.from({length:worldPerFrame},(_,slot)=>{
        const base=slot*3;
        return [missing(world[base]),missing(world[base+1]),missing(world[base+2])];
      });
      frame.world = {pose:triples.slice(0,33),hands:[triples.slice(33,54),triples.slice(54)]};
    }
  }
  return sequence;
}
