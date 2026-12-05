import {createAvatarRig,hasRegionalBrow} from './avatar-rig.js';

const durationSeconds={breathe:4.65,walk:1.19,wave:1.18,squat:3.5};
const animationNames={breathe:'Respiración',walk:'Marcha en el lugar',wave:'Saludo',squat:'Sentadilla'};
function morphChannel(name){
  const key=name.toLowerCase();
  if(/^(blink|smile|brow)(\.asymmetry)?$/.test(key))return key;
  const muscle=key.match(/^(biceps|calf|quadriceps)[._-]?([lr])$/);
  return muscle?muscle[1]+'.'+muscle[2].toUpperCase():null;
}
function destination(node,map){
  if(!map) return node.uuid;
  const mapped=map.get(node)||map.get(node.uuid);
  return typeof mapped==='string'?mapped:mapped?.uuid;
}
/** Sample a portable cyclic glTF clip without moving the visible character.
 * nodeMap optionally redirects source nodes to instances inside an export clone.
 * state.time does not trim the clip. startTime can choose a different initial phase.
 */
export function bakeAvatarClip(THREE,rig,modelRoot,state={},options={}){
  const movement=state.movement,period=durationSeconds[movement];
  if(!period) return null;
  const speed=Number.isFinite(state.speed)&&state.speed>0?state.speed:1;
  const duration=period/speed;
  const fps=Math.min(60,Math.max(8,Number.isFinite(options.fps)?options.fps:24));
  const segments=Math.max(2,Math.min(1000,Math.ceil(duration*fps)));
  const start=Number.isFinite(options.startTime)?options.startTime:0;
  const times=Float32Array.from({length:segments+1},(_,i)=>duration*i/segments);
  const source=createAvatarRig(THREE,{rest:Array.from(rig.rest.values()),eyelidVariant:rig.eyelidVariant}), nodeMap=options.nodeMap;
  const descriptors=[];
  function track(node,property,writer,size,kind){
    const target=destination(node,nodeMap);if(!target) return;
    descriptors.push({name:target+'.'+property,writer,size,kind,values:new Float32Array(times.length*size)});
  }
  for(const id of rig.names){
    const real=rig.bones[id],sample=source.bones[id];
    track(real,'quaternion',(buffer,offset)=>sample.quaternion.toArray(buffer,offset),4,'quaternion');
    if(id==='pelvis'||id==='jaw') track(real,'position',(buffer,offset)=>sample.position.toArray(buffer,offset),3,'vector');
    if(id==='chest') track(real,'scale',(buffer,offset)=>sample.scale.toArray(buffer,offset),3,'vector');
  }
  modelRoot.traverse(mesh=>{
    if(!mesh.isMesh||!mesh.morphTargetDictionary||!mesh.morphTargetInfluences?.length) return;
    const channels=Object.entries(mesh.morphTargetDictionary).map(([name,index])=>[morphChannel(name),index]).filter(([name])=>name);
    if(!channels.length) return;
    const base=mesh.morphTargetInfluences.slice();
    track(mesh,'morphTargetInfluences',(buffer,offset)=>{
      buffer.set(base,offset);
      const sculpted=state.faceSurface!==false&&rig.hasFaceSurface(mesh)&&hasRegionalBrow(source.faceMotion);
      const face=source.faceValuesFor(mesh);
      for(const [channel,index] of channels) buffer[offset+index]=sculpted&&channel.startsWith('brow')?0:face[channel]??source.muscleValues[channel]??0;
    },base.length,'Number');
  });
  for(let i=0;i<times.length;i++){
    // Duplicate the first frame at the end for a seamless repeat with oscillatory motions.
    const localTime=i===segments?0:times[i];source.apply({...state,speed,time:start+localTime});
    for(const descriptor of descriptors){
      const {values,size,writer,kind}=descriptor,offset=i*size;
      writer(values,offset);
      if(kind==='quaternion'&&i>0){
        let dot=0;for(let j=0;j<4;j++)dot+=values[offset+j]*values[offset-4+j];
        if(dot<0) for(let j=0;j<4;j++)values[offset+j]*=-1;
      }
    }
  }
  const tracks=descriptors.map(({name,kind,size,values})=>{
    // Constant tracks reset the previous pose when someone switches clips in a DCC or viewer.
    const constant=values.every((v,i)=>Math.abs(v-values[i%size])<1e-6);
    const timeline=constant?times.subarray(0,1):times;
    const data=constant?values.subarray(0,size):values;
    const Type=kind==='quaternion'?THREE.QuaternionKeyframeTrack:kind==='vector'?THREE.VectorKeyframeTrack:THREE.NumberKeyframeTrack;
    return new Type(name,timeline,data);
  });
  source.skeleton.dispose();
  return tracks.length?new THREE.AnimationClip(animationNames[movement],duration,tracks):null;
}
