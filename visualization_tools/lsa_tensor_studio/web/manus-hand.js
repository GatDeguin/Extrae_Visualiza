import {BufferAttribute, Matrix4, Quaternion, Vector3} from './vendor/three/three.module.min.js';
import {GLTFLoader} from './vendor/three/GLTFLoader.js';
import {createManusSkin,loadDarkAtlas} from './manus-skin.js';

const names=['thumb','index-finger','middle-finger','ring-finger','pinky-finger'];
const roots=[1,5,9,13,17];
const jointWidth=[19.1,17.2,17.3,16.2,14.3].map(n=>n/64.05);
const jointDepth=[16.5,16.1,16.5,15.4,13.7].map(n=>n/64.05);
const padWidth=[16.6,13.3,14.4,13.8,11.4].map(n=>n/64.05);
const X=new Vector3(1,0,0),Y=new Vector3(0,1,0),Z=new Vector3(0,0,1);
const clamp=(n,a,b)=>Math.min(b,Math.max(a,n));
const unit=(from,to)=>to.clone().sub(from).normalize();
const smooth=t=>t*t*(3-2*t);
const point=p=>p?.isVector3 && [p.x,p.y,p.z].every(Number.isFinite) ? p :
  Array.isArray(p) && p.length===3 && p.every(Number.isFinite) ? new Vector3(...p) : null;
const restPoint=m=>new Vector3().setFromMatrixPosition(m);
const url=file=>new URL('./assets/manus/'+file,import.meta.url).href;

function axes(along,dorsal) {
  const x=along.clone().cross(dorsal);
  if(x.lengthSq()<1e-10) x.crossVectors(along,Math.abs(along.x)<.9 ? X : Z);
  x.normalize();
  return {x,y:along,z:x.clone().cross(along).normalize()};
}

function palmFrame(p,side) {
  if(![0,5,9,17].every(i=>p[i]))return null;
  const y=unit(p[0],p[9]), across=p[5].clone().sub(p[17]);
  const width=across.addScaledVector(y,-y.dot(across)).length();
  if(width<1e-5 || p[0].distanceTo(p[9])<1e-5)return null;
  const x=across.multiplyScalar((side ? -1 : 1)/width), z=x.clone().cross(y);
  return {x,y,z,width,length:p[0].distanceTo(p[9])};
}

function basis(f,sx=1,sy=1,sz=1) {
  return new Matrix4().makeBasis(f.x.clone().multiplyScalar(sx),f.y.clone().multiplyScalar(sy),f.z.clone().multiplyScalar(sz));
}

function pathBones(bones,d) {
  const parts=d===0 ? ['metacarpal','phalanx-proximal','phalanx-distal','tip'] :
    ['phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'];
  return parts.map(part=>bones.get(names[d]+'-'+part));
}

function rotationBetween(a,b) {return new Quaternion().setFromUnitVectors(a,b);}

// Measure the imported skin itself. The optical profile expresses gains around
// a reference joint diameter, while MANUS has its own sculpted dimensions.
function calibratedSections(geometry,skeleton,rest,neutral) {
  const pos=geometry.attributes.position,ids=geometry.attributes.skinIndex,w=geometry.attributes.skinWeight;
  const vertices=Array.from({length:5},()=>[]),p=new Vector3();
  for(let i=0;i<pos.count;i++){
    let slot=0;
    for(let j=1;j<4;j++) if(w.getComponent(i,j)>w.getComponent(i,slot))slot=j;
    const bone=skeleton.bones[ids.getComponent(i,slot)], d=names.findIndex(n=>bone.name.startsWith(n+'-'));
    if(d>=0)vertices[d].push(p.fromBufferAttribute(pos,i).clone());
  }
  return roots.map((r,d)=>[0,1].map(station=>{
    const center=station ? rest[r+2].clone().lerp(rest[r+3],.65) : rest[r+(d===0?2:1)];
    const tangent=station ? unit(rest[r+2],rest[r+3]) : d===0 ? unit(rest[r+1],rest[r+3]) : unit(rest[r],rest[r+2]);
    const f=axes(tangent,neutral.z);let xmin=Infinity,xmax=-Infinity,zmin=Infinity,zmax=-Infinity;
    for(const v of vertices[d]) {
      const delta=p.subVectors(v,center);
      if(Math.abs(delta.dot(tangent))>.002)continue;
      const x=delta.dot(f.x),z=delta.dot(f.z);
      xmin=Math.min(xmin,x);xmax=Math.max(xmax,x);zmin=Math.min(zmin,z);zmax=Math.max(zmax,z);
    }
    const width=xmax-xmin,depth=zmax-zmin;
    return {width,depth,widthGain:width>.001 ? clamp(neutral.width*(station ? padWidth[d] : jointWidth[d])/width,.68,1.25) : 1,
      depthGain:depth>.001 && !station ? clamp(neutral.width*jointDepth[d]/depth,.68,1.25) : null};
  }));
}

// The original asset has a capped, slightly slanted wrist. Translate that cap
// proximally so its outline overlaps the avatar's forearm ring. Transfer its
// basal skin weights onto the WRIST bone, fading into the authored weights.
function wristAttachment(geometry,wristIndex,side) {
  const p=geometry.attributes.position, ids=geometry.attributes.skinIndex, w=geometry.attributes.skinWeight;
  const normals=geometry.attributes.normal;
  let minX=Infinity,maxX=-Infinity,minZ=Infinity,maxZ=-Infinity;
  for(let i=0;i<p.count;i++) if(p.getY(i)<.006) {
    minX=Math.min(minX,p.getX(i));maxX=Math.max(maxX,p.getX(i));
    minZ=Math.min(minZ,p.getZ(i));maxZ=Math.max(maxZ,p.getZ(i));
  }
  const halfX=(maxX-minX)/2,halfZ=(maxZ-minZ)/2,centerX=(minX+maxX)/2,centerZ=(minZ+maxZ)/2;
  // Sample the artist's actual exterior at the joining plane, including its
  // non-elliptical lobes. Match that contour to the same ellipse as the arm.
  // A planar cut through the two solids then has one exterior boundary.
  const cut=.014,edges=[],tri=geometry.index.array;
  for(let t=0;t<tri.length;t+=3) {
    const crossing=[];
    for(let k=0;k<3;k++){
      const a=tri[t+k],b=tri[t+(k+1)%3],ay=p.getY(a),by=p.getY(b);
      if((ay<cut)===(by<cut))continue;
      const f=(cut-ay)/(by-ay);
      crossing.push([(p.getX(a)+(p.getX(b)-p.getX(a))*f-centerX)/halfX,
        (p.getZ(a)+(p.getZ(b)-p.getZ(a))*f-centerZ)/halfZ]);
    }
    if(crossing.length===2)edges.push(crossing);
  }
  const envelope=Array.from({length:120},(_,i)=>{
    const a=i*Math.PI/60,dx=Math.cos(a),dz=Math.sin(a);let reach=0;
    for(const [[x,z],[bx,bz]] of edges) {
      const ux=bx-x,uz=bz-z,det=dx*uz-dz*ux;
      if(Math.abs(det)<1e-9)continue;
      const t=(x*uz-z*ux)/det,k=(x*dz-z*dx)/det;
      if(k>=0 && k<=1 && t>reach)reach=t;
    }
    return reach || 1;
  });
  for(let i=0;i<p.count;i++) {
    const y=p.getY(i);
    if(y>=.057)continue;
    const blend=1-smooth(clamp((y-.022)/.035,0,1));
    const x=(p.getX(i)-centerX)/halfX,z=(p.getZ(i)-centerZ)/halfZ;
    const angle=(Math.atan2(z,x)*60/Math.PI+120)%120, bin=Math.floor(angle);
    const radius=envelope[bin]+(angle-bin)*(envelope[(bin+1)%120]-envelope[bin]);
    const normalized=Math.hypot(x,z)/radius;
    // Taper the portion hidden inside the forearm, particularly the cap's
    // corners. Its distal section remains tangent to the visible arm outline.
    const taper=1-.24*smooth(clamp((cut-.003-y)/.007,0,1));
    // Only the buried cap has to fit inside the ellipse. Above the seam the
    // scan widens towards the thumb saddle; retaining that flare avoids a
    // cylindrical waist between the styloid and the first metacarpal.
    const distal=smooth(clamp((y-cut-.004)/.024,0,1));
    const wall=smooth(clamp((normalized-.70)/.24,0,1));
    const atRim=normalized+(1-normalized)*wall;
    // Continue the radial flare of the distal forearm through the crease.
    // A constant cylinder here makes the surface turn sharply as soon as
    // the thumb starts moving, even when the underlying centres are smooth.
    const distance=y-cut;
    const radial=Math.max(0,(side ? -x : x)/Math.max(1e-8,Math.hypot(x,z)))**4;
    const flare=.63*distance/halfX*Math.exp(-((distance/(.42*halfX))**2))*radial*wall;
    const reach=atRim*(1-distal)+normalized*distal+flare;
    const ratio=reach*taper/Math.max(1e-9,Math.hypot(x,z));
    p.setXYZ(i,p.getX(i)*(1-blend)+x*ratio*halfX*blend,y-cut*blend,
      p.getZ(i)*(1-blend)+z*ratio*halfZ*blend);
    if(normalized>.80 && y>.008) {
      const radial=new Vector3(x/halfX,0,z/halfZ).normalize();
      const n=new Vector3().fromBufferAttribute(normals,i).lerp(radial,blend).normalize();
      normals.setXYZ(i,n.x,n.y,n.z);
    }
    const influences=new Map([[wristIndex,blend]]);
    for(let j=0;j<4;j++) {
      const id=ids.getComponent(i,j), k=w.getComponent(i,j)*(1-blend);
      if(k>0)influences.set(id,(influences.get(id)||0)+k);
    }
    const slots=[...influences].sort((a,b)=>b[1]-a[1]).slice(0,4),sum=slots.reduce((a,b)=>a+b[1],0);
    for(let j=0;j<4;j++) {ids.setComponent(i,j,slots[j]?.[0] ?? wristIndex); w.setComponent(i,j,(slots[j]?.[1]||0)/sum);}
  }
  p.needsUpdate=true;ids.needsUpdate=true;w.needsUpdate=true;normals.needsUpdate=true;
  return [halfX,halfZ];
}

// Shape the radial heel of the palm in bind space, so the skin between the
// wrist and the thumb can deform across both bones. The thumb-index web,
// first phalanx and common forearm rim lie outside the correction.
function shapeThenarBase(geometry,cmc,mcp,width,side) {
  const {position,normal}=geometry.attributes;
  const sign=side ? -1 : 1, radial=sign*cmc.x+.16*width;
  const level=cmc.y-.06*width, depth=cmc.z*.72;
  const sx=.29*width, sy=.32*width, sz=.32*width;
  const height=.075*width, fade=.23*width;
  for(let i=0;i<position.count;i++){
    const x=sign*position.getX(i),y=position.getY(i),z=position.getZ(i);
    if(y<=0 || y>=mcp.y || x<=0)continue;
    const dx=(x-radial)/sx,dy=(y-level)/sy,dz=(z-depth)/sz;
    const g=height*Math.exp(-dx*dx-dy*dy-dz*dz);
    const t=clamp(y/fade,0,1),end=clamp((mcp.y-y)/fade,0,1),edge=clamp(x/fade,0,1);
    const a=smooth(t),b=smooth(end),c=smooth(edge),amount=g*a*b*c;
    position.setXYZ(i,position.getX(i)+sign*amount,y,z-.38*amount);
    // Inverse-transpose of this local displacement keeps the shading aligned
    // with the new geometry, including duplicated vertices along UV seams.
    const gx=sign*(-2*dx/sx*amount+g*a*b*6*edge*(1-edge)/fade);
    const gy=-2*dy/sy*amount+g*c*(6*t*(1-t)*b-6*end*(1-end)*a)/fade;
    const gz=-2*dz/sz*amount;
    const nx=normal.getX(i),ny=normal.getY(i),nz=normal.getZ(i);
    const k=(sign*nx-.38*nz)/(1+sign*gx-.38*gz);
    const xx=nx-k*gx,yy=ny-k*gy,zz=nz-k*gz,length=Math.hypot(xx,yy,zz)||1;
    normal.setXYZ(i,xx/length,yy/length,zz/length);
  }
  position.needsUpdate=true;normal.needsUpdate=true;
}

function visibilityIndex(geometry,skeleton,chains,rest) {
  const steps=new Map();
  for(const [d,chain] of chains.entries()) chain.forEach((b,i)=>steps.set(b,{d,j:Math.min(i+1,3)}));
  const ids=geometry.attributes.skinIndex,weight=geometry.attributes.skinWeight,position=geometry.attributes.position;
  const part=new Uint8Array(position.count), vertex=new Vector3();
  for(let i=0;i<position.count;i++) {
    let max=-1,bone;
    for(let j=0;j<4;j++)if(weight.getComponent(i,j)>max){max=weight.getComponent(i,j);bone=skeleton.bones[ids.getComponent(i,j)];}
    const tag=steps.get(bone);if(!tag) continue;
    const r=roots[tag.d];
    if(tag.j===1 && vertex.fromBufferAttribute(position,i).sub(rest[r]).dot(unit(rest[r],rest[r+1]))<.001) continue;
    part[i]=1+tag.d*3+tag.j-1;
  }
  const full=geometry.index,dynamic=new BufferAttribute(new full.array.constructor(full.count),1);
  let original=full,version=full.version,count=full.count,last='',lastLengths=[3,3,3,3,3];
  function visible(lengths) {
    lastLengths=lengths;
    const key=lengths.join('');
    if(key===last)return;
    last=key;
    if(lengths.every(n=>n===3)){geometry.setIndex(original);geometry.setDrawRange(0,original.count);return;}
    const allowed=[true,...lengths.flatMap(n=>[n>=1,n>=2,n>=3])],idx=original.array;
    let count=0;
    for(let i=0;i<original.count;i+=3) if(allowed[part[idx[i]]] && allowed[part[idx[i+1]]] && allowed[part[idx[i+2]]]) {
      dynamic.array[count++]=idx[i];dynamic.array[count++]=idx[i+1];dynamic.array[count++]=idx[i+2];
    }
    dynamic.needsUpdate=true;geometry.setIndex(dynamic);geometry.setDrawRange(0,count);
  }
  function setPresentation(index) {
    const source=index || full;
    if((source===original || source===original.array) && version===original.version && count===original.count)return;
    original=source.isBufferAttribute ? source : new BufferAttribute(source,1);
    version=original.version;count=original.count;
    last='';visible(lastLengths);
  }
  return {visible,setPresentation,full};
}

/** Bind one real MANUS GLB to the landmark layout. Each bone uses its own
 * bind-space longitudinal scale. Children do not inherit parent stretching
 * twice, including when they bend 90 degrees against their parent shaft. */
export function bindManusHand(object,side,thickness,darkTexture) {
  const bones=new Map();let mesh;
  object.traverse(o=>{if(o.isBone)bones.set(o.name,o);if(o.isSkinnedMesh)mesh=o;});
  const wrist=bones.get('wrist'),palm=bones.get('palm'),chains=roots.map((_,d)=>pathBones(bones,d));
  const metas=names.map(n=>bones.get(n+'-metacarpal'));
  if(!mesh || !wrist || !palm || chains.some(c=>c.some(b=>!b)) || metas.some(b=>!b))
    throw new Error('La malla MANUS carece del esqueleto de mano esperado.');
  object.updateMatrixWorld(true);
  const skeleton=mesh.skeleton;
  const bind=new Map(skeleton.bones.map((b,i)=>[b,skeleton.boneInverses[i].clone().invert()]));
  const joints=[wrist,...chains.flat()], rest=joints.map(b=>restPoint(bind.get(b))), neutral=palmFrame(rest,side);
  if(!neutral)throw new Error('La mano MANUS no tiene un plano palmar utilizable.');
  const palmInverse=basis(neutral).invert();
  const calibres=calibratedSections(mesh.geometry,skeleton,rest,neutral);
  const canonical=chains.map((chain,d)=>chain.slice(0,3).map((_,j)=>{
    const r=roots[d]+j,tangent=unit(rest[r],rest[r+1]);
    const f=axes(tangent,neutral.z);
    return {length:rest[r].distanceTo(rest[r+1]),tangent,frame:f,inverse:basis(f).invert()};
  }));
  const cuffRadii=wristAttachment(mesh.geometry,skeleton.bones.indexOf(wrist),side);
  shapeThenarBase(mesh.geometry,rest[1],rest[2],neutral.width,side);
  const visibility=visibilityIndex(mesh.geometry,skeleton,chains,rest);
  const tissue=thickness ? createManusSkin(mesh,thickness,side,darkTexture) : null;
  mesh.frustumCulled=false;
  mesh.userData.manusSide=side;
  mesh.name=side ? 'MANUS derecha' : 'MANUS izquierda';
  object.visible=false;
  const world=new Map();
  const set=(bone,transform)=>world.set(bone,transform);
  const until=(p,origin,from,transform)=>p.clone().sub(from).applyMatrix4(transform).add(origin);

  function update(points,motion,wristFrame,showFingers=true) {
    const p=Array.from({length:21},(_,i)=>point(points?.[i]));
    const hand=palmFrame(p,side);
    object.visible=Boolean(hand);
    if(!hand)return false;
    const authored=motion?.solver==='authored-landmarks';
    // In the synthetic exercise the FK lengths are known exactly. The MCP
    // span can change when the metacarpals cup, without the person growing.
    const knownScale=authored && p[6] && p[7] ? p[6].distanceTo(p[7])/canonical[1][1].length : null;
    const width=motion?.width>0 ? motion.width : hand.width;
    const breadth=knownScale || width/neutral.width, longitudinal=knownScale || hand.length/neutral.length;
    const depth=breadth*clamp(motion?.palmDepth && motion?.width ? motion.palmDepth/(.4*motion.width) : 1,.65,1.45);
    const palmMap=basis(hand,breadth,longitudinal,depth).multiply(palmInverse);
    const palmRotation=new Quaternion().setFromRotationMatrix(basis(hand).multiply(palmInverse));
    const palmWorld=b=>until(restPoint(bind.get(b)),p[0],rest[0],palmMap);
    world.clear();
    let wristMatrix=palmMap.clone();
    if(wristFrame?.tangent && wristFrame?.across && wristFrame?.radii?.every(n=>n>0)) {
      const tangent=wristFrame.tangent.clone().normalize(), x=wristFrame.across.clone().normalize();
      const transported=hand.x.clone().applyQuaternion(rotationBetween(hand.y,tangent));
      if(x.dot(transported)<0)x.negate();
      const frame=axes(tangent,x.clone().cross(tangent));
      // At the capped base, the mesh uses its original X/Y/Z wrist axes.
      wristMatrix=basis(frame,wristFrame.radii[0]/cuffRadii[0],longitudinal,wristFrame.radii[1]/cuffRadii[1]);
    }
    set(wrist,wristMatrix.setPosition(p[0]));set(palm,palmMap.clone().setPosition(palmWorld(palm)));
    const visible=[];
    for(const [d,chain] of chains.entries()) {
      const r=roots[d];
      let count=0;while(count<3 && p[r+count] && p[r+count+1] && p[r+count].distanceToSquared(p[r+count+1])>1e-12)count++;
      visible.push(showFingers ? count : 0);
      let parentNormal=null,parentTangent=null,parentCanonical=null;
      const targetRoot=p[r] ?? palmWorld(chain[0]);
      if(d>0) {
        const meta=metas[d],base=palmWorld(meta),from=restPoint(bind.get(meta));
        const ray=unit(from,rest[r]),dir=unit(base,targetRoot);
        const measured=targetRoot.distanceTo(base);
        if(measured<1e-6) set(meta,palmMap.clone().setPosition(base));
        else {
          const transformed=ray.clone().applyQuaternion(palmRotation), relative=rotationBetween(transformed,dir);
          const destination=axes(dir,canonical[d][0].frame.z.clone().applyQuaternion(palmRotation).applyQuaternion(relative));
          const transform=basis(destination,breadth,measured/from.distanceTo(rest[r]),depth)
            .multiply(basis(axes(ray,canonical[d][0].frame.z)).invert()).setPosition(base);
          set(meta,transform);
        }
      }
      let lastMap=palmMap.clone(),lastOrigin=targetRoot,lastBind=rest[r];
      for(let j=0;j<3;j++) {
        const bone=chain[j],c=canonical[d][j],k=r+j;
        if(j>=count) {set(bone,lastMap.clone().setPosition(until(rest[k],lastOrigin,lastBind,lastMap)));continue;}
        const dir=unit(p[k],p[k+1]);
        // Transport the dorsal surface from the bind pose through the measured
        // bend. Retain the artist's handed thumbnail and independent axial roll.
        let dorsal;
        if(j===0) dorsal=c.frame.z.clone().applyQuaternion(palmRotation).applyQuaternion(
          rotationBetween(c.tangent.clone().applyQuaternion(palmRotation),dir));
        else {
          const carried=parentCanonical.frame.z.clone().applyQuaternion(rotationBetween(parentCanonical.tangent,c.tangent));
          const residual=Math.atan2(c.tangent.dot(carried.clone().cross(c.frame.z)),carried.dot(c.frame.z));
          dorsal=parentNormal.clone().applyQuaternion(rotationBetween(parentTangent,dir)).applyAxisAngle(dir,residual);
        }
        const roll=clamp(motion?.roll?.[d] || 0,-.75,.75);
        dorsal.applyAxisAngle(dir,roll*[.18,.29,.53][j]);
        const projectedDorsal=authored && point(motion.authoredDorsals?.[k]);
        const f=axes(dir,projectedDorsal || dorsal);
        const calibrate=!authored && motion?.width>0;
        const section=calibres[d][j===2 ? 1 : 0];
        // The root of the thumb sits within the palm. Applying the measured
        // diameter of its IP joint to this whole bone pinches the thenar pad.
        const thumbBase=d===0 && j===0;
        const scaleX=thumbBase ? breadth : breadth*clamp(motion?.digitWidth?.[d] || 1,.65,1.45)*(calibrate ? section.widthGain : 1);
        const scaleZ=thumbBase ? depth : breadth*clamp(motion?.digitDepth?.[d] || 1,.65,1.45)*(calibrate ? calibres[d][0].depthGain ?? 1 : 1);
        const inverse=projectedDorsal ? basis(axes(c.tangent,Z)).invert() : c.inverse;
        const linear=basis(f,scaleX,p[k].distanceTo(p[k+1])/c.length,scaleZ).multiply(inverse);
        set(bone,linear.clone().setPosition(p[k]));
        lastMap=linear;lastOrigin=p[k];lastBind=rest[k];parentNormal=f.z;parentTangent=dir;parentCanonical=c;
      }
      const tip=count===3 ? p[r+3] : until(rest[r+3],lastOrigin,lastBind,lastMap);
      set(chain[3],lastMap.clone().setPosition(tip));
    }
    for(const [bone,absolute] of world) {
      const parent=world.get(bone.parent);
      bone.matrixAutoUpdate=false;
      if(parent) bone.matrix.copy(parent).invert().multiply(absolute);
      else bone.matrix.copy(absolute);
      bone.matrixWorldNeedsUpdate=true;
    }
    visibility.visible(visible);
    object.updateMatrixWorld(true);skeleton.update();
    tissue?.update(p,motion,wristFrame);
    return true;
  }
  function dispose() {
    object.removeFromParent();tissue?.dispose();
    mesh.geometry.dispose();skeleton.dispose();
    const materials=Array.isArray(mesh.material) ? mesh.material : [mesh.material];
    const textures=new Set(materials.flatMap(m=>Object.values(m).filter(v=>v?.isTexture)));
    for(const t of textures){t.dispose();t.image?.close?.();}
    for(const m of materials)m.dispose();
  }
  return {object,mesh,joints,update,dispose,setTone:index=>tissue?.setTone(index),
    fullIndex:visibility.full,setPresentation:visibility.setPresentation};
}

export async function loadManusHand(side) {
  const name=side===0 ? 'left' : 'right';
  const [gltf,bytes,dark]=await Promise.all([new GLTFLoader().loadAsync(url(name+'.glb')),
    fetch(url(name+'-thickness.bin')).then(async r=>{if(!r.ok)throw Error('MANUS '+r.status);return new Uint8Array(await r.arrayBuffer());}),
    loadDarkAtlas()]);
  return bindManusHand(gltf.scene,side,bytes,dark);
}
