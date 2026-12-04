import {Quaternion,Vector3} from '../visualization_tools/lsa_tensor_studio/web/vendor/three/three.module.min.js';

const sequences={sequence:['five','pinch','grip','point','peace','five'],pinch:['five','pinch','ok','pinch','five'],
  wrist:['five','cup','ok','cup','five'],curl:['straight','cup','grip','cup','straight'],point:['straight','point','peace','point','straight']};
export function createPoseLibrary(source) {
  const sides=['left','right'].map(s=>{
    const {nodes,slots,poses}=source[s];
    return {nodes:nodes.map(n=>({...n,offset:new Vector3().fromArray(n.translation),q:new Quaternion(),p:new Vector3()})),slots,
      poses:Object.fromEntries(Object.entries(poses).map(([name,qs])=>[name,qs.map(q=>new Quaternion().fromArray(q).normalize())]))};
  });
  return (side,phase,mode)=>{
    const {nodes,slots,poses}=sides[side],seq=sequences[mode]||sequences.sequence;
    const clock=Math.max(0,Math.min(.999999,phase))*(seq.length-1),step=Math.floor(clock),fraction=clock-step;
    const blend=fraction*fraction*(3-2*fraction),from=poses[seq[step]],to=poses[seq[step+1]];
    for(const [i,n] of nodes.entries()){
      n.p.copy(n.offset);n.q.slerpQuaternions(from[i],to[i],blend);
      if(n.parent>=0){
        const parent=nodes[n.parent];n.p.applyQuaternion(parent.q).add(parent.p);n.q.premultiply(parent.q);
      }
    }
    const points=slots.map(i=>nodes[i].p);
    points.dorsals=slots.map(i=>new Vector3(0,0,1).applyQuaternion(nodes[i].q));
    return points;
  };
}
