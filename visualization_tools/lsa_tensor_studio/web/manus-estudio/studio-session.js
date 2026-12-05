import {POSES, MOVEMENTS, FACE_CONTROLS} from './avatar-rig.js';
import {createHandState} from './studio-hands.js';
import {validCapture} from './lsa-capture.js';

export const actors=[
  {id:'female',label:'Manus femenino',portrait:'assets/avatar-female-portrait.jpg'},
  {id:'male',label:'Manus masculino',portrait:'assets/avatar-male-portrait.jpg'},
  ...['sophia','daniel','mia','ethan'].map(id=>({id,label:id[0].toUpperCase()+id.slice(1),portrait:'assets/portrait-'+id+'.jpg'}))
];
export const native=id=>id==='female'||id==='male';
export const regions={tronco:'Tronco y pelvis',brazos:'Hombros y brazos',manos:'Muñecas y manos',cabeza:'Cuello y cabeza',piernas:'Caderas y piernas',pies:'Tobillos y pies',extra:'Otras articulaciones'};
export const frames={body:'Cuerpo completo',torso:'Torso',face:'Rostro','hand.L':'Mano izquierda','hand.R':'Mano derecha',feet:'Pies',joint:'Articulación',part:'Estructura'};
const durations={breathe:4.65,walk:1.19,wave:1.18,squat:3.5};
export const commonClips=MOVEMENTS.filter(row=>durations[row.id]).map(row=>({...row,duration:durations[row.id],shared:true}));
export function initialState(){
  return {pose:'neutral',movement:'none',time:0,speed:1,adjustments:{},face:{expression:'neutral',strength:1},autoBlink:true,hands:createHandState(),rawByActor:{}};
}
export const fold=s=>String(s??'').normalize('NFD').replace(/[\u0300-\u036f]/g,'').trim().toLowerCase();
export function matchClip(old,clips){
  if(!old)return null;
  if(old.shared||durations[old.id])return clips.find(c=>c.id===old.id)||null;
  const same=clips.find(c=>!c.shared&&fold(c.label)===fold(old.label));
  if(same)return same;
  const equivalents={idle:'breathe',walk:'walk',wave:'wave',squat:'squat'};
  return clips.find(c=>c.id===equivalents[fold(old.label)])||null;
}
export function poseDocument(state,character,clip){
  const {pose,time,face,hands,adjustments,autoBlink,rawByActor}=state;
  return {format:'manus-studio-pose',version:1,character,pose,time,face,hands,adjustments,autoBlink,rawByActor,
    ...(state.capture?{capture:state.capture}:{}),
    clip:clip?{id:clip.id,label:clip.label,duration:clip.duration,shared:!!clip.shared}:null,movingPose:state.movement!=='none'};
}
const bounded=(v,a,b)=>Number.isFinite(v)&&v>=a&&v<=b;
const record=v=>!!v&&typeof v==='object'&&!Array.isArray(v);
const safeKey=k=>k.length>0&&k.length<180&&!['__proto__','prototype','constructor'].includes(k);
function check(ok){if(!ok)throw Error('El archivo de pose tiene datos incompatibles.');}
function cleanRaw(rows){
  check(record(rows)&&Object.keys(rows).length<=1000);
  const out=Object.create(null);
  for(const [name,angles] of Object.entries(rows)){
    check(safeKey(name)&&Array.isArray(angles)&&angles.length===3&&angles.every(v=>bounded(v,-180,180)));
    out[name]=angles.slice();
  }
  return out;
}
function readHand(h){
  check(record(h)&&['rest','grip','ok','peace','point','straight','cup','hold','thumb','five','pinch','pinch-flat','grip1','grip5'].includes(h.preset));
  check(Array.isArray(h.overrides)&&h.overrides.length===5&&h.overrides.every(r=>Array.isArray(r)&&r.length===3&&r.every(v=>v===null||bounded(v,0,100))));
  check(Array.isArray(h.spread)&&h.spread.length===5&&h.spread.every(v=>bounded(v,-22,22)));
  check(h.tone==null||Number.isInteger(h.tone)&&bounded(h.tone,0,3));
  return {enabled:!!h.enabled,preset:h.preset,overrides:h.overrides.map(r=>r.slice()),spread:h.spread.slice(),tone:h.tone??null,...(typeof h.savedId==='string'&&h.savedId.length<=100?{savedId:h.savedId}:{})};
}
export function parsePoseFile(doc,previous,actorId){
  check(record(doc)&&doc.version===1);
  if(doc.format==='manus-pose'){
    check(['left','right'].includes(doc.hand));
    const hand=readHand({enabled:true,preset:doc.preset,overrides:doc.flexionPercent,spread:doc.abductionDegrees??[0,0,0,0,0],tone:doc.tone});
    return {state:{...previous,hands:{...previous.hands,[doc.hand]:hand}},side:doc.hand};
  }
  if(!doc.format&&Array.isArray(doc.bones)){
    check(!native(actorId)&&doc.bones.length<=1000);
    const map=Object.create(null);
    for(const row of doc.bones){check(typeof row?.name==='string'&&safeKey(row.name)&&!Object.hasOwn(map,row.name));map[row.name]=row.angles;}
    return {state:{...previous,rawByActor:{...previous.rawByActor,[actorId]:cleanRaw(map)}}};
  }
  check(doc.format==='manus-studio-pose'&&POSES.some(p=>p.id===doc.pose)&&bounded(doc.time,0,1e6));
  const state=initialState();state.pose=doc.pose;state.time=doc.time;state.autoBlink=doc.autoBlink!==false;
  if(doc.capture!=null){check(validCapture(doc.capture));state.capture=doc.capture;}
  for(const side of ['left','right'])state.hands[side]=readHand(doc.hands?.[side]);
  check(record(doc.adjustments)&&Object.keys(doc.adjustments).length<=1000);
  for(const [id,row] of Object.entries(doc.adjustments)){
    check(safeKey(id)&&record(row));const values={};
    for(const [k,v] of Object.entries(row)){check(['flex','side','twist','lift','forward','x','y','z'].includes(k)&&bounded(v,-180,180));values[k]=v;}
    state.adjustments[id]=values;
  }
  for(const row of FACE_CONTROLS)if(doc.face?.[row.id]!=null){check(bounded(doc.face[row.id],row.min,row.max));state.face[row.id]=doc.face[row.id];}
  if(['neutral','smile','joy','surprise','serious'].includes(doc.face?.expression))state.face.expression=doc.face.expression;
  if(bounded(doc.face?.strength,0,1))state.face.strength=doc.face.strength;
  if(doc.face?.followExpression===false)state.face.followExpression=false;
  for(const [id,rows] of Object.entries(doc.rawByActor||{})){check(safeKey(id));state.rawByActor[id]=cleanRaw(rows);}
  const clip=doc.clip;check(!clip||typeof clip.id==='string'&&typeof clip.label==='string'&&bounded(clip.duration,.00001,1e6));
  return {state,clip,movingPose:!!doc.movingPose,full:true};
}
