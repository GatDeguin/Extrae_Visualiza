// Contact between patches of one continuous skin. Use the joint's posed
// bisector, keeping both sides of the fold attached to the same mesh seam.
const fingers=/^(thumb|index|middle|ring|pinky)/;
function group(name){
  const [base,side]=name.split('.');
  if(side!=='L'&&side!=='R')return 0;
  const offset=side==='L'?0:3;
  if(base==='upperArm')return offset+1;
  if(base.startsWith('forearm'))return offset+2;
  return base==='hand'||fingers.test(base)?offset+3:0;
}
const smooth=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};

export function bindJointTissue(T,mesh,bones,rest){
  if(!['Piel','Camiseta','Camisa','Top_de_estudio'].includes(mesh.name))return null;
  const geometry=mesh.geometry,{position,normal,skinWeight,skinIndex}=geometry.attributes,index=geometry.index;
  if(!index||!normal||!skinWeight||!skinIndex||position.isInterleavedBufferAttribute||
    normal.isInterleavedBufferAttribute||!geometry.morphTargetsRelative&&geometry.morphAttributes.position?.length)return null;
  const v=()=>new T.Vector3(),m=()=>new T.Matrix4(),p=position.array,n=normal.array;
  const joints=[];
  for(const [i,side] of ['L','R'].entries())for(const [j,chain] of [
    ['upperArm','forearm','hand'],['forearm','hand','middle1']
  ].entries()){
    const names=chain.map(id=>id+'.'+side),[first,middle,last]=names.map(id=>bones[id]);
    if(!first||!middle||!last)return null;
    joints.push({first,middle,last,center:v(),axis:v(),inside:v(),offset:0,active:false,rest:v().fromArray(rest.get(names[1]).position),
      upstream:1+3*i+j,downstream:2+3*i+j,wrist:j===1,seam:[]});
  }
  const skeleton=mesh.skeleton;
  const boneGroups=skeleton.bones.map(b=>group(b.name)),votes=new Float32Array(position.count*7),members=new Uint8Array(position.count);
  for(let i=0;i<position.count;i++)for(let j=0;j<4;j++)
    votes[7*i+boneGroups[skinIndex.getComponent(i,j)]]+=skinWeight.getComponent(i,j);
  for(let f=0;f<index.count;f+=3){
    const a=index.getX(f),b=index.getX(f+1),c=index.getX(f+2);
    let max=0,label=0;
    for(let k=0;k<7;k++){
      const w=votes[7*a+k]+votes[7*b+k]+votes[7*c+k];
      if(w>max){max=w;label=k;}
    }
    const bit=1<<label;members[a]|=bit;members[b]|=bit;members[c]|=bit;
  }
  const weld=new Map(),tmp=v();
  for(let id=0;id<position.count;id++){
    if(!(members[id]&126))continue;
    tmp.fromArray(p,3*id);
    if(!joints.some(j=>j.rest.distanceToSquared(tmp)<(j.wrist?.125:.285)**2))continue;
    const key=[tmp.x,tmp.y,tmp.z].map(x=>Math.round(x*1e7)).join('/');
    let node=weld.get(key);
    if(!node){node={members:0,ids:[],rest:tmp.clone(),constraints:[],world:v()};weld.set(key,node);}
    node.members|=members[id];node.ids.push(id);
  }
  const nodes=[];
  for(const node of weld.values()){
    for(const joint of joints){
      const proximal=node.members&(1<<joint.upstream),distal=node.members&(1<<joint.downstream);
      const reach=node.rest.distanceTo(joint.rest);
      if(!(proximal||distal)||reach>(joint.wrist?(distal?.073:.125):.285))continue;
      const sign=proximal&&distal?0:distal?1:-1;
      node.constraints.push({joint,sign});
      if(!sign)joint.seam.push(node);
    }
    if(node.constraints.length)nodes.push(node);
  }
  if(!nodes.length)return null;
  // Estimate the separation between the two rounded sides of the crease from
  // distance to their welded bind-pose boundary. It vanishes on that boundary.
  for(const node of nodes)for(const rule of node.constraints){
    let d=Infinity;
    for(const seam of rule.joint.seam)d=Math.min(d,seam.rest.distanceToSquared(node.rest));
    const seamDistance=Math.sqrt(d);
    rule.margin=(rule.joint.wrist?.003:.006)*smooth(seamDistance/.034);
    rule.freeRim=1-smooth(seamDistance/.008);
  }
  const relevantIds=new Set(),transforms=new Map(),perBone=skeleton.bones.map(()=>m());
  for(const node of nodes){
    const k=node.ids[0],ids=[],ws=[];
    for(let j=0;j<4;j++){
      const w=skinWeight.getComponent(k,j);
      if(w){ids.push(skinIndex.getComponent(k,j));ws.push(w);}
    }
    const key=ids.join(',')+';'+ws.join(',');
    let blend=transforms.get(key);
    if(!blend){
      blend={ids,ws,matrix:m(),inverse:new T.Matrix3(),frame:-1};transforms.set(key,blend);
    }
    node.blend=blend;
    for(const id of node.ids)relevantIds.add(id);
  }
  const faces=[],areas=new Float64Array(position.count),deltaNormals=new Float32Array(position.count*3);
  const oldFace=v(),newFace=v(),ab=v(),ac=v();
  function faceNormal(a,b,c,out){
    return out.crossVectors(ab.subVectors(b,a),ac.subVectors(c,a));
  }
  const a=v(),b=v(),c=v();
  for(let i=0;i<index.count;i+=3){
    const ids=[index.getX(i),index.getX(i+1),index.getX(i+2)];
    const face=faceNormal(a.fromArray(p,ids[0]*3),b.fromArray(p,ids[1]*3),c.fromArray(p,ids[2]*3),oldFace);
    const area=face.length();for(const id of ids)areas[id]+=area;
    if(ids.some(id=>relevantIds.has(id)))faces.push(ids);
  }
  const restoredP=new Float32Array(p.length),restoredN=new Float32Array(n.length);
  const touchedP=[],touchedN=[],marks=new Uint32Array(position.count),normalIds=new Set(),prefix=m(),input=v(),posed=v(),diff=v(),incoming=v(),outgoing=v();
  const activeMorphs=[],morphPositions=geometry.morphAttributes.position||[];
  let version=0,dirtyMin=Infinity,dirtyMax=-1;
  function remember(array,backup,ids,id){
    const j=3*id;backup[j]=array[j];backup[j+1]=array[j+1];backup[j+2]=array[j+2];
    ids.push(id);dirtyMin=Math.min(dirtyMin,j);dirtyMax=Math.max(dirtyMax,j+3);
  }
  function restoreArray(array,backup,ids){
    for(const id of ids){
      const j=3*id;array[j]=backup[j];array[j+1]=backup[j+1];array[j+2]=backup[j+2];
      dirtyMin=Math.min(dirtyMin,j);dirtyMax=Math.max(dirtyMax,j+3);
    }
    ids.length=0;
  }
  function restore(){
    restoreArray(p,restoredP,touchedP);restoreArray(n,restoredN,touchedN);
  }
  function upload(){
    if(dirtyMax>=0)for(const attr of [position,normal]){
      let start=dirtyMin,end=dirtyMax;
      for(const r of attr.updateRanges){start=Math.min(start,r.start);end=Math.max(end,r.start+r.count);}
      attr.clearUpdateRanges();attr.addUpdateRange(start,end-start);attr.needsUpdate=true;
    }
    dirtyMin=Infinity;dirtyMax=-1;
  }
  function prepareBlend(blend){
    if(blend.frame===version)return;
    const e=blend.matrix.elements;e.fill(0);
    for(let j=0;j<blend.ids.length;j++){
      const src=perBone[blend.ids[j]].elements,w=blend.ws[j];
      for(let k=0;k<16;k++)e[k]+=src[k]*w;
    }
    blend.inverse.setFromMatrix4(blend.matrix).invert();blend.frame=version;
  }
  function world(node){
    prepareBlend(node.blend);
    const id=node.ids[0];input.fromArray(p,3*id);
    for(const [attr,w] of activeMorphs)input.addScaledVector(tmp.fromBufferAttribute(attr,id),w);
    return node.world.copy(input).applyMatrix4(node.blend.matrix);
  }
  function apply(enabled){
    if(!enabled){upload();return;}
    for(const j of joints){
      j.center.setFromMatrixPosition(j.middle.matrixWorld);
      incoming.copy(j.center).sub(tmp.setFromMatrixPosition(j.first.matrixWorld)).normalize();
      outgoing.setFromMatrixPosition(j.last.matrixWorld).sub(j.center).normalize();
      j.active=incoming.dot(outgoing)<(j.wrist?.72:.62);
      j.inside.subVectors(outgoing,incoming).normalize();
      j.axis.addVectors(incoming,outgoing).normalize();j.offset=0;
      if(j.axis.lengthSq()<.5)j.active=false;
    }
    if(!joints.some(j=>j.active)){upload();return;}
    version++;mesh.updateWorldMatrix(true,false);prefix.multiplyMatrices(mesh.matrixWorld,mesh.bindMatrixInverse);
    for(let i=0;i<perBone.length;i++)perBone[i].multiplyMatrices(prefix,skeleton.bones[i].matrixWorld)
      .multiply(skeleton.boneInverses[i]).multiply(mesh.bindMatrix);
    activeMorphs.length=0;
    for(let i=0;i<morphPositions.length;i++)if(mesh.morphTargetInfluences?.[i])
      activeMorphs.push([morphPositions[i],mesh.morphTargetInfluences[i]]);
    for(const j of joints)if(j.active&&j.seam.length){
      for(const node of j.seam)j.offset+=tmp.copy(world(node)).sub(j.center).dot(j.axis);
      j.offset/=j.seam.length;
    }
    for(const node of nodes){
      if(!node.constraints.some(r=>r.joint.active))continue;
      posed.copy(world(node));
      for(const {joint:j,sign,margin,freeRim} of node.constraints){
        if(!j.active)continue;
        tmp.copy(posed).sub(j.center);
        const along=tmp.dot(j.axis)-j.offset;
        // Slightly relieve pressure on the outermost rim. The concave side
        // still separates fully when the two shafts nearly touch.
        const width=j.wrist?.018:.032;
        const fold=1-.12*freeRim*(1-smooth((tmp.dot(j.inside)+width)/width));
        if(!fold)continue;
        if(!sign)posed.addScaledVector(j.axis,-along*fold);
        else if(sign*along<margin+.004){
          const s=sign*along;
          const rounded=margin+.004*Math.exp((s-margin-.004)/.004);
          posed.addScaledVector(j.axis,sign*(rounded-s)*fold);
        }
      }
      diff.subVectors(posed,node.world);
      if(diff.lengthSq()<1e-14)continue;
      diff.applyMatrix3(node.blend.inverse);
      for(const id of node.ids){
        remember(p,restoredP,touchedP,id);
        marks[id]=version;
        p[id*3]+=diff.x;p[id*3+1]+=diff.y;p[id*3+2]+=diff.z;
      }
    }
    if(touchedP.length){
      normalIds.clear();
      for(const ids of faces){
        const [i,j,k]=ids;
        if(marks[i]!==version&&marks[j]!==version&&marks[k]!==version)continue;
        faceNormal(a.fromArray(marks[i]===version?restoredP:p,3*i),b.fromArray(marks[j]===version?restoredP:p,3*j),
          c.fromArray(marks[k]===version?restoredP:p,3*k),oldFace);
        const delta=faceNormal(a.fromArray(p,3*i),b.fromArray(p,3*j),c.fromArray(p,3*k),newFace).sub(oldFace);
        if(delta.lengthSq()<1e-19)continue;
        for(const id of ids){
          normalIds.add(id);deltaNormals[id*3]+=delta.x;deltaNormals[id*3+1]+=delta.y;deltaNormals[id*3+2]+=delta.z;
        }
      }
      for(const id of normalIds){
        const j=id*3;
        remember(n,restoredN,touchedN,id);
        tmp.fromArray(n,j).multiplyScalar(areas[id]).add(diff.fromArray(deltaNormals,j)).normalize().toArray(n,j);
        deltaNormals[j]=deltaNormals[j+1]=deltaNormals[j+2]=0;
      }
    }
    upload();
  }
  return {restore,apply};
}
