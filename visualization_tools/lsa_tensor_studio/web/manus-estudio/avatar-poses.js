// Anatomical control angles are in degrees, relative to the authored bind shape.
// The cycle is evaluated from absolute time so pausing or seeking is deterministic.
export const POSES = Object.freeze([
  {id:'neutral',label:'De pie'}, {id:'study',label:'Pose de estudio'},
  {id:'tpose',label:'Brazos en cruz'}, {id:'reach',label:'Alcance'},
  {id:'wave',label:'Saludo'}, {id:'squat',label:'Sentadilla'},
  {id:'stride',label:'Zancada'},
]);
export const MOVEMENTS = Object.freeze([
  {id:'none',label:'Sin animación'}, {id:'breathe',label:'Respirar'},
  {id:'walk',label:'Caminar'}, {id:'wave',label:'Saludar'},
  {id:'squat',label:'Hacer sentadillas'},
]);
const fingers=['thumb','index','middle','ring','pinky'];
const sides=['L','R'];
const TAU=2*Math.PI;
function add(map,key,values,factor=1){
  const row=map[key] || (map[key]={});
  for(const [id,angle] of Object.entries(values)) row[id]=(row[id]||0)+angle*factor;
}
const faceGroups={blink:/^eye(Blink|Squint|Wide)/,brow:/^brow/,smile:/^mouth(Smile|Frown|Dimple|Stretch)/,
  jaw:/^(jaw|mouthClose)/,lookX:/^eyeLook(In|Out)/,lookY:/^eyeLook(Up|Down)/};
function capturedFaceMotion(capture,input,face){
  if(!capture?.support?.[1] || input.followExpression===false)return {};
  // Imported actors may also implement detector channels outside the
  // native skin palette, such as tongueOut or mouthRollLower.
  const motion={...capture.blendshapes,...capture.faceMotion};
  // A manual edit takes priority in its own region. For instance, opening
  // the jaw manually still permits a captured wink or an asymmetric brow.
  for(const [control,pattern] of Object.entries(faceGroups)){
    if(Math.abs(face[control]-(capture.face?.[control]??0))<1e-6)continue;
    for(const key of Object.keys(motion))if(pattern.test(key))delete motion[key];
  }
  return motion;
}
function directedGaze(motion,positive,negative,fallback){
  if(!Number.isFinite(motion[positive])&&!Number.isFinite(motion[negative]))return fallback;
  return (motion[positive]??0)-(motion[negative]??0);
}
function curl(map,side,amount){
  fingers.forEach((finger,i)=>{
    for(let j=1;j<=3;j++) add(map,`${finger}${j}.${side}`,{flex:amount*(j===2?1:.71)*(.42+.14*i)});
  });
}
function standing(map){
  for(const side of sides){
    add(map,'upperArm.'+side,{side:-32,flex:-2,twist:4});
    add(map,'forearm.'+side,{flex:-31,twist:0});
    add(map,'hand.'+side,{flex:0,side:2});
    add(map,'thigh.'+side,{side:-3});curl(map,side,9);
  }
}
function reach(map){
  add(map,'clavicle.R',{forward:11});add(map,'upperArm.R',{flex:79,side:9,twist:-14});
  add(map,'forearm.R',{flex:-8,twist:21});add(map,'hand.R',{flex:-6});
  add(map,'chest',{twist:-7});add(map,'neck',{twist:-8});
  for(const digit of ['middle','ring','pinky']) for(let j=1;j<=3;j++) add(map,`${digit}${j}.R`,{flex:j===2?54:37});
}
function wave(map,amount=1){
  add(map,'clavicle.R',{lift:12},amount);add(map,'upperArm.R',{side:64,twist:-66,flex:6},amount);
  add(map,'forearm.R',{flex:77,twist:-37},amount);add(map,'hand.R',{flex:-15,side:2},amount);
  add(map,'head',{side:4,twist:-5},amount);curl(map,'R',-9*amount);
}
function squat(map,a=1){
  for(const side of sides){
    add(map,'thigh.'+side,{flex:72,side:4},a);add(map,'shin.'+side,{flex:103},a);
    add(map,'foot.'+side,{flex:31},a);
    add(map,'upperArm.'+side,{flex:61,side:5},a);add(map,'forearm.'+side,{flex:-9},a);
  }
  add(map,'pelvis',{flex:7},a);add(map,'spine',{flex:7},a);
  add(map,'neck',{flex:-7},a);add(map,'head',{flex:-4},a);
}
// Contact, loading response, mid-stance, terminal stance, toe-off, swing, next strike.
const gait=[
  [0,24,0,-7,0], [.10,18,12,5,0], [.29,0,1,7,0], [.46,-17,4,5,12],
  [.58,-12,28,-16,17], [.72,12,56,-11,0], [.86,29,28,1,0], [1,24,0,-7,0],
];
function gaitAt(q){
  const p=((q%1)+1)%1;
  const i=gait.findIndex((frame,k)=>k>0 && p<=frame[0]);
  const a=gait[i-1],b=gait[i];const u=(p-a[0])/(b[0]-a[0]);
  const t=u*u*(3-2*u);
  return a.slice(1).map((value,c)=>value+(b[c+1]-value)*t);
}
function walk(map,cycle,amount=1){
  for(const [i,side] of sides.entries()){
    const p=cycle+i*.5, [hip,knee,ankle,toe]=gaitAt(p);
    const wave=Math.cos(TAU*p);
    add(map,'thigh.'+side,{flex:hip},amount);add(map,'shin.'+side,{flex:knee},amount);
    add(map,'foot.'+side,{flex:ankle},amount);add(map,'toes.'+side,{flex:toe},amount);
    add(map,'upperArm.'+side,{flex:-17*wave,side:2},amount);
    add(map,'forearm.'+side,{flex:6-6*wave},amount);
  }
  add(map,'pelvis',{twist:4*Math.cos(TAU*cycle),side:2.2*Math.sin(TAU*cycle)},amount);
  add(map,'chest',{twist:-7*Math.cos(TAU*cycle),side:-1.5*Math.sin(TAU*cycle)},amount);
  add(map,'head',{twist:3*Math.cos(TAU*cycle)},amount);
}
function blinkAt(seconds){
  // Short, asymmetric eyelid closure, with an occasional double blink.
  const phase=((seconds%13.4)+13.4)%13.4;
  for(const start of [2.2,5.56,5.93,10.38]){
    const t=phase-start;
    if(t<0 || t>.22) continue;
    return t<.068 ? Math.sin(Math.PI*.5*t/.068) : .5+.5*Math.cos(Math.PI*(t-.068)/.152);
  }
  return 0;
}
export function evaluatePose(state={}){
  const map={};const pose=state.pose||'neutral';const movement=state.movement||'none';
  const t=Number.isFinite(state.time)?state.time*(Number.isFinite(state.speed)?state.speed:1):0;
  if(pose!=='study' && pose!=='bind') standing(map);
  if(pose==='tpose'){
    for(const side of sides){add(map,'upperArm.'+side,{side:74,flex:1,twist:-6});add(map,'forearm.'+side,{flex:-15});curl(map,side,-9);}
  }else if(pose==='reach') reach(map);
  else if(pose==='wave') wave(map);
  else if(pose==='squat') squat(map);
  else if(pose==='stride') walk(map,.085);
  let breath=0,shiftX=0;
  if(movement==='breathe'){
    breath=(1-Math.cos(TAU*t/4.65))*.5;
    add(map,'chest',{flex:-1.65},breath);add(map,'neck',{flex:1.15},breath);
    for(const side of sides) add(map,'clavicle.'+side,{lift:1.5},breath);
  }else if(movement==='walk'){
    const cycle=t/1.19;
    // For an existing stride preset, remove its static phase before advancing the cycle.
    if(pose==='stride') walk(map,.085,-1);
    walk(map,cycle);shiftX=.014*Math.sin(TAU*cycle);
    breath=(1-Math.cos(TAU*t/3.5))*.25;
  }else if(movement==='wave'){
    if(pose!=='wave') wave(map);
    const a=Math.sin(TAU*t/1.18);
    add(map,'hand.R',{side:12*a});add(map,'forearm.R',{twist:8*a});
    add(map,'upperArm.R',{side:2.3*a,twist:2*a});
  }else if(movement==='squat'){
    if(pose==='squat') squat(map,-1);
    squat(map,.5-.5*Math.cos(TAU*t/3.5));
  }
  for(const [key,delta] of Object.entries(state.adjustments||{})){
    if(delta && typeof delta==='object') for(const [axis,value] of Object.entries(delta)){
      if(Number.isFinite(value)) add(map,key,{[axis]:value});
    }
  }
  // A hand-authoring gesture takes precedence over the running clip on the
  // edited phalanges. The same absolute channels are sampled into exported clips.
  for(const [id,target] of Object.entries(state.handTargets||{})){
    const row=map[id]??={};
    for(const axis of ['flex','side'])if(Number.isFinite(target?.[axis]))row[axis]=target[axis];
  }
  const input=state.face?.followExpression===false?state.face:{...state.capture?.face,...state.face};
  const unit=(v)=>Number.isFinite(v)?Math.max(0,Math.min(1,v)):0;
  const signed=(v)=>Number.isFinite(v)?Math.max(-1,Math.min(1,v)):0;
  const auto=(state.autoBlink??movement!=='none')?blinkAt(t):0;
  const face={blink:Math.max(unit(input.blink),auto),smile:unit(input.smile),brow:unit(input.brow),jaw:unit(input.jaw),lookX:signed(input.lookX),lookY:signed(input.lookY)};
  const faceMotion=capturedFaceMotion(state.capture,input,face);
  add(map,'jaw',{flex:face.jaw*23});
  const horizontalObserved=['eyeLookOutLeft','eyeLookInLeft','eyeLookOutRight','eyeLookInRight'].some(k=>Number.isFinite(faceMotion[k]));
  const verticalObserved=['eyeLookUpLeft','eyeLookDownLeft','eyeLookUpRight','eyeLookDownRight'].some(k=>Number.isFinite(faceMotion[k]));
  for(const side of sides){
    const left=side==='L',suffix=left?'Left':'Right';
    const x=directedGaze(faceMotion,(left?'eyeLookOut':'eyeLookIn')+suffix,(left?'eyeLookIn':'eyeLookOut')+suffix,horizontalObserved?0:face.lookX);
    const y=directedGaze(faceMotion,'eyeLookUp'+suffix,'eyeLookDown'+suffix,verticalObserved?0:face.lookY);
    add(map,'eye.'+side,{twist:x*27,flex:y*19});
  }
  return {channels:map,face,faceMotion,breath,shiftX};
}
