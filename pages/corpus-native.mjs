import {digestBytes} from './repos-train.mjs';

// Decode the pinned third-party skeletons for display. Keep the source topology
// in provenance; H553 slot numbers here are addresses in the shared renderer.
const decoder=new TextDecoder();
const poseNames=('NOSE LEFT_EYE_INNER LEFT_EYE LEFT_EYE_OUTER RIGHT_EYE_INNER RIGHT_EYE RIGHT_EYE_OUTER '+
  'LEFT_EAR RIGHT_EAR MOUTH_LEFT MOUTH_RIGHT LEFT_SHOULDER RIGHT_SHOULDER LEFT_ELBOW RIGHT_ELBOW LEFT_WRIST RIGHT_WRIST '+
  'LEFT_PINKY RIGHT_PINKY LEFT_INDEX RIGHT_INDEX LEFT_THUMB RIGHT_THUMB LEFT_HIP RIGHT_HIP LEFT_KNEE RIGHT_KNEE '+
  'LEFT_ANKLE RIGHT_ANKLE LEFT_HEEL RIGHT_HEEL LEFT_FOOT_INDEX RIGHT_FOOT_INDEX').split(' ');
const handNames=['WRIST','THUMB_CMC','THUMB_MCP','THUMB_IP','THUMB_TIP',
  ...['INDEX_FINGER','MIDDLE_FINGER','RING_FINGER','PINKY'].flatMap(digit=>['MCP','PIP','DIP','TIP'].map(j=>digit+'_'+j))];
const components = new Map([
  ['POSE_LANDMARKS',[0,poseNames]],['FACE_LANDMARKS',[33,Array.from({length:468},(_,i)=>String(i))]],
  ['LEFT_HAND_LANDMARKS',[511,handNames]],['RIGHT_HAND_LANDMARKS',[532,handNames]]
]);

function clock(count,fps) {
  return Array.from({length:count},(_,index)=>({index,timestamp_us:Math.round(index*1e6/fps),time_valid:false}));
}

// GloSL stores pose-format 0.2: XYZ float32 for every point, followed by confidence.
// The Holistic writer stores X,Y in pixels and Z in MediaPipe's native relative units.
export function decodeGloSL(bytes,expected) {
  const data=new DataView(bytes);
  let pos=0;
  function u16() {const n=data.getUint16(pos,true); pos+=2; return n;}
  function str() {const size=u16(); const s=decoder.decode(new Uint8Array(bytes,pos,size)); pos+=size; return s;}
  if (Math.fround(.2)!==data.getFloat32(0,true)) throw Error('Se requiere pose-format 0.2 de GloSL.');
  pos=4;
  const width=u16(),height=u16(),depth=u16(),groups=u16();
  if (!width || !height || depth!==0 || groups!==4) throw Error('Cabecera Holistic incompatible.');
  const slots=[], seen=new Set();
  for (let k=0;k<groups;k++) {
    const name=str(),format=str(),n=u16(),limbs=u16(),colors=u16();
    const component=components.get(name);
    if (seen.has(name) || !component || format!=='XYZC' || n!==component[1].length) throw Error('Topología GloSL incompatible.');
    seen.add(name);
    for (const [i,label] of component[1].entries()) {
      if (str()!==label) throw Error('El orden de puntos GloSL difiere del catálogo.');
      slots.push(component[0]+i);
    }
    pos+=4*limbs+6*colors;
  }
  const fps=data.getFloat32(pos,true), count=data.getUint32(pos+4,true), people=data.getUint16(pos+8,true);
  const start=pos+10, confidence=start+count*543*12;
  if (!(fps>0 && Number.isFinite(fps)) || people!==1 || count!==expected || count<1 || confidence+count*543*4!==bytes.byteLength)
    throw Error('La pose debe tener una persona y los cuadros indicados por el catálogo.');
  return {width,height,frames:clock(count,fps),cues:[],formatLabel:'Pose original GloSL · 543 puntos · reloj nominal '+fps+' fps',
    decodePoints(frame) {
      const points=[];
      for (const [i,slot] of slots.entries()) {
        const index=frame*543+i, offset=start+index*12, score=data.getFloat32(confidence+4*index,true);
        if (!(score>0)) continue;
        const x=data.getFloat32(offset,true)/width, y=data.getFloat32(offset+4,true)/height, z=data.getFloat32(offset+8,true);
        if ([x,y,z].every(Number.isFinite)) points.push([slot,x,y,z,slot>=33 || score>=.5,score]);
      }
      return points;
    }};
}

// Iann7/LSA64DNN at 3d96957 stores real poses as C-order float64 T×225,
// ordered body, right hand, left hand. Absent groups are zero-filled. The
// official recordings are 1920×1080 at 60 fps; NPY carries no timestamps.
export function decodeLsa64(bytes,expected) {
  const view=new DataView(bytes), prefix=new Uint8Array(bytes,0,8);
  if (prefix[0]!==147 || decoder.decode(prefix.subarray(1,6))!=='NUMPY' || prefix[6]!==1 || prefix[7]!==0)
    throw Error('El archivo debe ser un NPY de LSA64DNN.');
  const headerSize=view.getUint16(8,true), start=10+headerSize;
  const header=decoder.decode(new Uint8Array(bytes,10,headerSize));
  const count=Number(/'shape'\s*:\s*\(\s*(\d+),\s*225\s*,?\s*\)/.exec(header)?.[1]);
  if (!/'descr'\s*:\s*'<f8'/.test(header) || !/'fortran_order'\s*:\s*False/.test(header)
      || !count || count!==expected || bytes.byteLength!==start+count*225*8) throw Error('Forma o tipo NPY incompatibles.');
  return {width:1920,height:1080,frames:clock(count,60),cues:[],formatLabel:'Pose original LSA64DNN · 75 puntos · reloj nominal 60 fps',
    decodePoints(frame) {
      const points=[];
      for (const [first,last,slot] of [[0,33,0],[33,54,532],[54,75,511]]) {
        const region=[];
        let observed=false;
        for (let i=first;i<last;i++) {
          const offset=start+(frame*75+i)*24;
          const x=view.getFloat64(offset,true),y=view.getFloat64(offset+8,true),z=view.getFloat64(offset+16,true);
          if (![x,y,z].every(Number.isFinite)) continue;
          if (x!==0 || y!==0 || z!==0) observed=true;
          region.push([slot+i-first,x,y,z]);
        }
        if (observed) points.push(...region);
      }
      return points;
    }};
}

export async function openNativePose(row,signal) {
  const response=await fetch(row.pose_url,{signal,credentials:'omit',referrerPolicy:'no-referrer'});
  if (!response.ok) throw Error('La fuente de la pose respondió HTTP '+response.status+'.');
  const bytes=await response.arrayBuffer();
  if (row.dataset==='lsa64') {
    const prefix=new TextEncoder().encode('blob '+bytes.byteLength+'\0'), blob=new Uint8Array(prefix.length+bytes.byteLength);
    blob.set(prefix); blob.set(new Uint8Array(bytes),prefix.length);
    const hash=await digestBytes(blob,'SHA-1');
    if (hash!==row.pose_git_sha1) throw Error('La pose difiere de la huella Git del catálogo.');
  }
  return row.dataset==='lsa64' ? decodeLsa64(bytes,row.catalog_frames) : decodeGloSL(bytes,row.catalog_frames);
}
