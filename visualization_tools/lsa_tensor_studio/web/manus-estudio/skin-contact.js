import {Box3,Ray,Triangle,Vector3} from './vendor/three.core.min.js';
import {skinData,skinRegions} from './skin-contact-data.js';

function unpack(str,Type){
  if(Uint8Array.fromBase64)return new Type(Uint8Array.fromBase64(str).buffer);
  const binary=atob(str),bytes=new Uint8Array(binary.length);
  for(let i=0;i<bytes.length;i++)bytes[i]=binary.charCodeAt(i);
  return new Type(bytes.buffer);
}
const vector = () => new Vector3();
const distanceEps = 1e-7;
const quantization = 10000; // Bind positions in tenths of a millimetre.

function tree(faces) {
  const box=new Box3();
  if(faces.length<=6)return {box,faces,points:[...new Set(faces.flatMap(f=>f.p))],count:faces.length};
  for(const f of faces)box.expandByPoint(f.center);
  const size=box.getSize(vector());
  const axis=size.x>size.y&&size.x>size.z?'x':size.y>size.z?'y':'z';
  faces.sort((a,b)=>a.center[axis]-b.center[axis]);
  const middle=faces.length>>1;
  return {box,count:faces.length,left:tree(faces.slice(0,middle)),right:tree(faces.slice(middle))};
}

function refit(node) {
  if(!node.faces)return node.box.copy(refit(node.left)).union(refit(node.right));
  node.box.makeEmpty();
  for(const point of node.points)node.box.expandByPoint(point);
  return node.box;
}

function prepare(data,bones,rest) {
  const positions=unpack(data.positions,Int16Array),indices=unpack(data.indices,Uint16Array);
  const joints=unpack(data.joints,Uint8Array),weights=unpack(data.weights,Uint8Array);
  const bind=[],posed=[],matrices=[],influences=[];
  for(const name of data.bones)matrices.push(bones[name]?.matrixWorld.elements);
  for(let i=0;i<positions.length;i+=3){
    const p=vector().fromArray(positions,i).divideScalar(quantization);
    bind.push(p);posed.push(vector());
    const vertex=[];
    for(let j=0;j<4;j++){
      const slot=i/3*4+j,w=weights[slot]/255,bone=joints[slot];
      if(!w)continue;
      const origin=rest.get(data.bones[bone])?.position;
      if(!origin||!matrices[bone])return null;
      vertex.push({m:matrices[bone],w,x:(p.x-origin[0])*w,y:(p.y-origin[1])*w,z:(p.z-origin[2])*w});
    }
    influences.push(vertex);
  }
  const muscleMorphs=['L','R'].map(side=>{
    const deltas=unpack(data.biceps[side],Int16Array),rows=[];
    for(let j=0;j<deltas.length;j+=4){
      const slot=deltas[j],dx=deltas[j+1]*1e-6,dy=deltas[j+2]*1e-6,dz=deltas[j+3]*1e-6;
      for(const base of influences[slot])rows.push({base,x:base.x,y:base.y,z:base.z,dx:dx*base.w,dy:dy*base.w,dz:dz*base.w});
    }
    return {bone:bones['forearm.'+side],rows,previous:0};
  });
  const folds=data.neutralShoulderFolds,sourceFaces=[];
  let offset=0;
  const trees=data.counts.map((count,region)=>{
    const first=offset;
    const faces=[];
    for(let i=0;i<count;i++,offset+=3){
      const ids=[indices[offset],indices[offset+1],indices[offset+2]],r=ids.map(id=>bind[id]);
      faces.push({p:ids.map(id=>posed[id]),r,center:r[0].clone().add(r[1]).add(r[2]).divideScalar(3),box:new Box3()});
    }
    if(folds.length&&(region===0||region===2||region===5))sourceFaces[region]=faces.slice();
    const root=tree(faces);
    root.vertexIds=[...new Set(indices.subarray(first,offset))];
    return root;
  });
  for(const [region,torsoIndex,armIndex,um] of folds){
    const torso=sourceFaces[0][torsoIndex],arm=sourceFaces[region][armIndex];
    (torso.restingShoulderGaps??=new Map()).set(arm,(um*1e-6)**2);
  }
  const pairs=[];
  for(let i=0;i<trees.length;i++)for(let j=i+1;j<trees.length;j++){
    if(i===0&&j===1)continue; // The solver only moves arms.
    const a=skinRegions[i],b=skinRegions[j],[aPart,aSide]=a.split('.'),[bPart,bSide]=b.split('.');
    let joint,limit=0,restGap=0;
    if(a==='torso'&&bPart==='upperArm'){joint=b;limit=.065;restGap=.040;}
    if(aSide&&aSide===bSide){
      if(aPart==='upperArm'&&bPart==='forearm'){joint=b;limit=.05;restGap=.030;}
      if(aPart==='forearm'&&bPart==='hand'){joint=b;limit=.05;restGap=.025;}
    }
    pairs.push({name:[a,b].sort().join('/'),a:trees[i],b:trees[j],joint:joint&&bones[joint],limitSq:limit*limit,restGapSq:restGap*restGap});
  }
  function updateVertex(i){
      let x=0,y=0,z=0;
      for(const row of influences[i]){
        const m=row.m;
        x+=m[0]*row.x+m[4]*row.y+m[8]*row.z+m[12]*row.w;
        y+=m[1]*row.x+m[5]*row.y+m[9]*row.z+m[13]*row.w;
        z+=m[2]*row.x+m[6]*row.y+m[10]*row.z+m[14]*row.w;
      }
      posed[i].set(x,y,z);
  }
  function update(pair){
    for(const morph of muscleMorphs){
      const value=morph.bone.userData.bicepsWeight??0;
      if(value===morph.previous)continue;
      for(const r of morph.rows){
        r.base.x=r.x+value*r.dx;r.base.y=r.y+value*r.dy;r.base.z=r.z+value*r.dz;
      }
      morph.previous=value;
    }
    if(pair){
      for(const patch of [pair.a,pair.b]){
        for(const i of patch.vertexIds)updateVertex(i);
        refit(patch);
      }
    }else{
      for(let i=0;i<posed.length;i++)updateVertex(i);
      trees.forEach(refit);
    }
  }
  return {pairs,update,trees};
}

// Cut each triangle by the other's plane. Project the two resulting segments
// onto the intersection line. Their overlap gives a point on both surfaces.
function cut(p,d,axis,out){
  let min=Infinity,max=-Infinity;
  for(let i=0;i<3;i++){
    const j=(i+1)%3;
    if(d[i]*d[j]>0||d[i]===d[j])continue;
    const t=d[i]/(d[i]-d[j]);
    const value=p[i][axis]+(p[j][axis]-p[i][axis])*t;
    if(value<min){min=value;out.point.copy(p[i]).lerp(p[j],t);}
    max=Math.max(max,value);
  }
  out.min=min;out.max=max;
}

function signedDistances(p,origin,normal,out){
  const plane=normal.dot(origin);
  for(let i=0;i<3;i++)out[i]=normal.dot(p[i])-plane;
  const tol=distanceEps*normal.length();
  return Math.min(out[0],out[1],out[2])< -tol&&Math.max(out[0],out[1],out[2])>tol;
}

// Measure after updating the canonical bones' world matrices. Pair keys use
// sorted region names separated by '/'. An optional output Set distinguishes
// hands enclosed by the torso from transverse triangle crossings.
export function createSkinContactGate(bones,rest){
  const profiles={},joint=vector(),point=vector(),ab=vector(),na=vector(),nb=vector(),line=vector();
  const da=new Float64Array(3),db=new Float64Array(3),ca={point:vector()},cb={point:vector()};
  const bary=vector(),restA=vector(),restB=vector();
  let limitSq=0,restGapSq=0,generation=0,clearance=0;
  const triangle=new Triangle(),closestPoint=vector(),directionA=vector(),directionB=vector(),offset=vector();
  function nearbyBoxes(a,b){
    if(!clearance)return a.intersectsBox(b);
    return a.min.x<=b.max.x+clearance && b.min.x<=a.max.x+clearance &&
      a.min.y<=b.max.y+clearance && b.min.y<=a.max.y+clearance &&
      a.min.z<=b.max.z+clearance && b.min.z<=a.max.z+clearance;
  }
  function nearSurface(p,r){
    const gapSq=clearance*clearance;
    triangle.set(...p);
    if(r.some(v=>triangle.closestPointToPoint(v,closestPoint).distanceToSquared(v)<gapSq))return true;
    triangle.set(...r);
    if(p.some(v=>triangle.closestPointToPoint(v,closestPoint).distanceToSquared(v)<gapSq))return true;
    // The remaining minimum can lie in the interiors of two skew edges.
    // Parallel or endpoint minima were covered by the vertex/face tests.
    for(let i=0;i<3;i++){
      const u=directionA.subVectors(p[(i+1)%3],p[i]),uu=u.lengthSq();
      for(let j=0;j<3;j++){
        const v=directionB.subVectors(r[(j+1)%3],r[j]),w=offset.subVectors(p[i],r[j]);
        const vv=v.lengthSq(),uv=u.dot(v),uw=u.dot(w),vw=v.dot(w),den=uu*vv-uv*uv;
        if(den<=1e-12*uu*vv)continue;
        const s=(uv*vw-vv*uw)/den,t=(uu*vw-uv*uw)/den;
        if(s>0&&s<1&&t>0&&t<1 && w.addScaledVector(u,s).addScaledVector(v,-t).lengthSq()<gapSq)return true;
      }
    }
    return false;
  }
  function bounds(face){
    if(face.generation!==generation){
      face.box.min.copy(face.p[0]).min(face.p[1]).min(face.p[2]);
      face.box.max.copy(face.p[0]).max(face.p[1]).max(face.p[2]);
      face.generation=generation;
    }
    return face.box;
  }
  function unpose(face,out){
    Triangle.getBarycoord(point,face.p[0],face.p[1],face.p[2],bary);
    return out.copy(face.r[0]).multiplyScalar(bary.x).addScaledVector(face.r[1],bary.y).addScaledVector(face.r[2],bary.z);
  }
  function crosses(a,b){
    if(!nearbyBoxes(bounds(a),bounds(b)))return false;
    const p=a.p,r=b.p;
    if(clearance&&nearSurface(p,r))return true;
    nb.crossVectors(ab.subVectors(r[1],r[0]),line.subVectors(r[2],r[0]));
    if(!signedDistances(p,r[0],nb,da))return false;
    na.crossVectors(ab.subVectors(p[1],p[0]),line.subVectors(p[2],p[0]));
    if(!signedDistances(r,p[0],na,db))return false;
    line.crossVectors(na,nb);
    const x=Math.abs(line.x),y=Math.abs(line.y),z=Math.abs(line.z);
    const axis=x>y&&x>z?'x':y>z?'y':'z';
    cut(p,da,axis,ca);cut(r,db,axis,cb);
    const min=Math.max(ca.min,cb.min),max=Math.min(ca.max,cb.max);
    if(max-min<=distanceEps)return false; // A tangent touch is allowed.
    if(!limitSq)return true;
    // Adjacent patches share skin. Ignore the immediate joint and incident
    // triangles, while retaining remote skin crossings on a deeply bent limb.
    for(const u of a.r)for(const v of b.r)if(u.distanceToSquared(v)<1e-12)return false;
    point.copy(ca.point).addScaledVector(line,((min+max)*.5-ca.min)/line[axis]);
    if(point.distanceToSquared(joint)<=limitSq)return false;
    // The two independently simplified patch boundaries may overlap by a few
    // millimetres at a seam. A fold involves skin from distinct bind locations.
    const gapSq=a.restingShoulderGaps?.get(b)??restGapSq;
    return unpose(a,restA).distanceToSquared(unpose(b,restB))>gapSq;
  }
  function visit(a,b){
    if(!nearbyBoxes(a.box,b.box))return false;
    if(a.faces&&b.faces){
      for(const x of a.faces)for(const y of b.faces)if(crosses(x,y))return true;
      return false;
    }
    if(!a.faces&&(b.faces||a.count>=b.count))return visit(a.left,b)||visit(a.right,b);
    return visit(a,b.left)||visit(a,b.right);
  }
  // The torso patch is open at the neck, shoulders and pelvis. A missing ray
  // intersection is inconclusive. Check outward-facing skin in both directions
  // along at least two axes per probe, and reject any nearest inward-facing hit.
  const ray=new Ray(),rayHit=vector(),edge=vector(),normal=vector(),opposite=vector();
  const axes=[[.12,.09,1],[.6,-.12,1],[1,.11,.16]].map(a=>vector().fromArray(a).normalize());
  const directions=axes.map(()=>vector()),probe=vector();
  const probeOffsets={};
  for(const side of ['L','R']){
    probeOffsets[side]=['thumb','index','middle','ring','pinky'].map(digit=>{
      const id=digit+'3.'+side,row=rest.get(id);
      return row&&[bones[id],vector().fromArray(row.end).sub(vector().fromArray(row.position))];
    });
  }
  let closest,exitSign;
  function raycast(node){
    if(!ray.intersectsBox(node.box))return;
    if(node.faces){
      for(const {p} of node.faces){
        if(!ray.intersectTriangle(p[0],p[1],p[2],false,rayHit))continue;
        const dist=ray.origin.distanceToSquared(rayHit);
        if(dist>=closest)continue;
        closest=dist;
        exitSign=normal.subVectors(p[1],p[0]).cross(edge.subVectors(p[2],p[0])).dot(ray.direction)>0?1:-1;
      }
    }else{raycast(node.left);raycast(node.right);}
  }
  function orientation(torso,dir){
    closest=Infinity;exitSign=0;ray.set(probe,dir);raycast(torso);
    return closest<=distanceEps*distanceEps?-1:exitSign;
  }
  function inside(torso){
    let enclosedAxes=0;
    for(const dir of directions){
      const a=orientation(torso,dir),b=orientation(torso,opposite.copy(dir).negate());
      if(a<0||b<0)return false;
      if(a&&b)enclosedAxes++;
    }
    return enclosedAxes>=2;
  }
  function enclosedHand(surface,side,pairs){
    const torso=surface.trees[0],hand=surface.trees[side==='L'?4:7];
    if(!torso.box.containsBox(hand.box)||!pairs.has('forearm.'+side+'/torso'))return false;
    directions.forEach((d,i)=>d.copy(axes[i]).transformDirection(bones.chest.matrixWorld));
    probe.setFromMatrixPosition(bones['hand.'+side].matrixWorld);
    if(!inside(torso))return false;
    for(const [bone,offset] of probeOffsets[side]){
      probe.copy(offset).applyMatrix4(bone.matrixWorld);
      if(!inside(torso))return false;
    }
    return true;
  }
  function profile(variant){
    const id=variant==='female'?'female':'male';
    if(!(id in profiles))profiles[id]=prepare(skinData[id],bones,rest);
    return profiles[id];
  }
  function crossed(pair,padding=0){
    clearance=padding;
    limitSq=pair.limitSq;restGapSq=pair.restGapSq;
    if(pair.joint)joint.setFromMatrixPosition(pair.joint.matrixWorld);
    return visit(pair.a,pair.b);
  }
  return {crossesJoint(variant,name){
    const surface=profile(variant),pair=surface?.pairs.find(p=>p.name===name);
    if(!pair?.joint)return false;
    generation++;surface.update(pair);return crossed(pair);
  },measure(variant,containedPairs,handledByTissue,handRecovery=0){
    containedPairs?.clear();
    const surface=profile(variant),pairs=new Set();
    if(!surface)return pairs;
    generation++;surface.update();
    for(const pair of surface.pairs){
      if(!handledByTissue?.has(pair.name)&&crossed(pair,pair.name==='hand.L/hand.R'?handRecovery:0))pairs.add(pair.name);
    }
    for(const side of ['L','R']){
      const name='hand.'+side+'/torso';
      if(!pairs.has(name)&&enclosedHand(surface,side,pairs)){pairs.add(name);containedPairs?.add(name);}
    }
    return pairs;
  }};
}
