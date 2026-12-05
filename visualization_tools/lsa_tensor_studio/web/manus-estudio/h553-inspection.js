import {Vector3} from './vendor/three.core.min.js';

// These are correspondences to joint centres and authored fingertip ends.
// Face mesh vertices describe a surface; none is counted as a skeletal joint.
const regions=[
  {id:'pose',label:'Cuerpo',start:0,end:33,color:'#ffbd65'},
  {id:'face',label:'Rostro',start:33,end:511,color:'#aed8ff'},
  {id:'left',label:'Mano izquierda',start:511,end:532,color:'#64efb5'},
  {id:'right',label:'Mano derecha',start:532,end:553,color:'#ff99bb'},
];
const digits=['thumb','index','middle','ring','pinky'];
const digitLabels=['pulgar','índice','medio','anular','meñique'];
function slotLabel(slot,r){
  const i=slot-r.start;
  if(r.id==='pose'||r.id==='face')return r.label+' '+i;
  const finger=i?['base','articulación proximal','articulación distal','punta'][(i-1)%4]+' del '+digitLabels[Math.floor((i-1)/4)]:'muñeca';
  return r.label+' '+i+' ('+finger+')';
}
const body=new Map();
for(const [first,name] of [[11,'upperArm'],[13,'forearm'],[15,'hand'],[23,'thigh'],[25,'shin'],[27,'foot']]){
  body.set(first,name+'.L');body.set(first+1,name+'.R');
}
function jointId(slot){
  if(slot<511)return body.get(slot);
  const side=slot<532?'.L':'.R',i=(slot-511)%21;
  if(!i)return 'hand'+side;
  const digit=digits[Math.floor((i-1)/4)],level=(i-1)%4+1;
  return digit+(level===4?'Tip':level)+side;
}
export function observedSlotForJoint(id,frame,detailSide,preferred='all'){
  if(!frame)return null;
  const order=regions.slice().sort((a,b)=>Number(b.id===preferred)-Number(a.id===preferred));
  for(const r of order){
    if(detailSide&&r.id!==detailSide||r.id==='face')continue;
    for(let i=r.start;i<r.end;i++)if(jointId(i)===id&&observed(frame,i))return i;
  }
  return null;
}
const bodyAnchors=[
  [11,12,'upperArm.L','upperArm.R','hombros'],
  [23,24,'thigh.L','thigh.R','caderas'],
  [511,520,'hand.L','middle1.L','palma izquierda'],
  [532,541,'hand.R','middle1.R','palma derecha'],
  [506,501,'eye.L','eye.R','iris'],
];
function handAnchors(side){
  const left=side==='left',start=left?511:532,s=left?'.L':'.R';
  return [[9,'middle1'],[5,'index1'],[17,'pinky1']].map(([offset,bone])=>
    [start,start+offset,'hand'+s,bone+s,'muñeca y nudillo']);
}
function observed(frame,i){
  const p=frame.xy?.[i];
  const mask=frame.native_valid;
  return frame.usable?.[i] && (!mask||mask[i]?.[0]&&mask[i]?.[1]) &&
    Number.isFinite(p?.[0]) && Number.isFinite(p?.[1]);
}
function registration(frame,anchors,point,aspect,detailSide){
  for(const [a,b,boneA,boneB,label] of anchors){
    if(!observed(frame,a)||!observed(frame,b))continue;
    const u=point(boneA),v=point(boneB);
    if(!u||!v)continue;
    const [x,y]=frame.xy[a],[xx,yy]=frame.xy[b];
    const span=Math.hypot((xx-x)*frame.width*aspect,(yy-y)*frame.height);
    const rigSpan=Math.hypot(v.x-u.x,v.y-u.y);
    if(span<1||rigSpan<.0001)continue;
    const t=detailSide?0:.5;
    return {label,a,b,x:x+(xx-x)*t,y:y+(yy-y)*t,origin:u.clone().lerp(v,t),scale:rigSpan/span};
  }
  return null;
}
const formatted=new Intl.NumberFormat('es-AR',{maximumFractionDigits:1,minimumFractionDigits:1});
export function inspectH553(frame,capture,point,{region='all',slot=null,detailSide=null}={}){
  const result={markers:[],pairs:0,meanPx:null,readout:'',registration:null};
  if(!frame||!capture||!(frame.width>0&&frame.height>0))return result;
  const aspect=frame.sample_aspect_num>0&&frame.sample_aspect_den>0?frame.sample_aspect_num/frame.sample_aspect_den:1;
  const fit=registration(frame,detailSide?handAnchors(detailSide):bodyAnchors,point,aspect,detailSide);
  const chosen=regions.find(r=>slot>=r.start&&slot<r.end);
  const active=regions.filter(r=>(region==='all'||region===r.id)&&(!detailSide||r.id===detailSide));
  const selected=slot==null?'':'H553 '+slot+' · '+slotLabel(slot,chosen);
  const handIndex=detailSide==='left'?0:1;
  const rawHand=detailSide?capture.hands?.[handIndex]:null;
  const wristSlot=handIndex?532:511;
  const hasDepth=i=>{
    const world=frame.world?.hands?.[handIndex]?.[i-wristSlot];
    return !frame.native_valid||frame.native_valid[i]?.[2]||world?.length===3&&world.every(Number.isFinite);
  };
  const count=active.reduce((total,r)=>{
    for(let i=r.start;i<r.end;i++)if(observed(frame,i))total++;
    return total;
  },0);
  if(!count||!fit){
    result.readout=[selected,!count?'Sin observaciones en la región visible.':'Faltan referencias comunes para registrar los puntos en este personaje.'].filter(Boolean).join(' · ');
    return result;
  }
  result.registration=fit.label;
  let sum=0;
  let relief=false;
  for(const r of active)for(let i=r.start;i<r.end;i++){
    if(!observed(frame,i))continue;
    const [x,y]=frame.xy[i],local=i-r.start;
    const z=rawHand&&hasDepth(wristSlot)&&hasDepth(i)?rawHand[local]?.[2]:null;
    if(Number.isFinite(z)&&z!==0)relief=true;
    const pos=new Vector3(
      fit.origin.x+(x-fit.x)*frame.width*aspect*fit.scale,
      fit.origin.y-(y-fit.y)*frame.height*fit.scale,
      fit.origin.z+(Number.isFinite(z)?z*frame.height*fit.scale:0));
    const id=jointId(i),joint=id?point(id):null;
    const errorPx=joint?Math.hypot((joint.x-pos.x)/(fit.scale*aspect),(joint.y-pos.y)/fit.scale):null;
    const anchor=i===fit.a||i===fit.b;
    if(errorPx!==null&&!anchor){sum+=errorPx;result.pairs++;}
    result.markers.push({slot:i,region:r.id,color:r.color,pos,joint,id,errorPx,anchor});
  }
  if(result.pairs)result.meanPx=sum/result.pairs;
  const sel=slot===null?null:result.markers.find(m=>m.slot===slot);
  let selection='';
  if(selected){
    const value=!observed(frame,slot)?'sin observación':!sel?'fuera de la región visible':
      !sel.joint?'sin articulación equivalente':sel.anchor?'referencia de registro':formatted.format(sel.errorPx)+' px del video';
    selection=selected+' · '+value+'. ';
  }
  const metric=result.pairs?'Error XY medio '+formatted.format(result.meanPx)+' px del video en '+result.pairs+' pares (sin anclas).':
    'Sin pares articulares para medir.';
  result.readout=selection+(detailSide&&relief?'Mano HD · relieve local estimado':'Plano frontal de la captura')+
    ' · registro por '+fit.label+' · '+count+' puntos. '+metric;
  return result;
}

// Project with the current Three camera on every render (including the CPU renderer).
// The same world-space comparison survives camera orbit, pan, zoom and resize.
export function drawH553(ctx,inspection,camera,width,height,selected){
  const projected=new Vector3();
  const screen=p=>{
    projected.copy(p).project(camera);
    return projected.z>=-1&&projected.z<=1?[(1+projected.x)*width/2,(1-projected.y)*height/2]:null;
  };
  const circle=(x,y,r)=>{ctx.moveTo(x+r,y);ctx.arc(x,y,r,0,2*Math.PI);};
  ctx.save();
  const points=inspection.markers.map(m=>({m,xy:screen(m.pos),rig:m.joint?screen(m.joint):null}));
  for(const region of regions){
    ctx.fillStyle=region.color;ctx.globalAlpha=region.id==='face'?.70:1;ctx.beginPath();
    for(const {m,xy} of points)if(xy&&m.region===region.id)circle(...xy,region.id==='face'?1.25:2.75);
    ctx.fill();
  }
  ctx.globalAlpha=.9;ctx.lineWidth=1;ctx.strokeStyle='#ffffff';ctx.beginPath();
  for(const {rig} of points)if(rig)circle(...rig,3.5);
  ctx.stroke();
  const pick=points.find(p=>p.m.slot===selected);
  if(pick?.xy){
    const [x,y]=pick.xy;
    ctx.globalAlpha=1;ctx.lineWidth=2;ctx.strokeStyle='#161c21';ctx.beginPath();circle(x,y,6);ctx.stroke();
    ctx.strokeStyle='#fff';ctx.beginPath();circle(x,y,8);
    if(pick.rig){ctx.moveTo(x,y);ctx.lineTo(...pick.rig);}
    ctx.stroke();ctx.font='bold 12px system-ui';ctx.lineWidth=3;ctx.strokeStyle='#161c21';
    ctx.strokeText(String(selected),x+10,y-5);ctx.fillStyle='#fff';ctx.fillText(String(selected),x+10,y-5);
  }
  ctx.restore();
  return points;
}
