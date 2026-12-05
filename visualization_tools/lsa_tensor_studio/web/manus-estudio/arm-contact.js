import {Vector3,Quaternion,Matrix3,Matrix4} from './vendor/three.core.min.js';
import {CONTACT_PROFILES,TORSO_X} from './contact-profile.js';
import {createSkinContactGate} from './skin-contact.js';

const digits=['thumb','index','middle','ring','pinky'];
const sides=['L','R'];
const axial=['pelvis','spine','chest','upperChest'];
const unit=t=>Math.max(0,Math.min(1,t));
const v=()=>new Vector3();
const q=()=>new Quaternion();
const pos=(bone,target)=>target.setFromMatrixPosition(bone.matrixWorld);
const tolerance=.0007; // Submillimetre contact is left at rest.

// Closest segment parameters, including parallel segments and authored tips.
function nearest(a,b,pair){
  const d=a.dir,e=b.dir;
  const x=a.a.x-b.a.x,y=a.a.y-b.a.y,z=a.a.z-b.a.z;
  const aa=d.lengthSq(),bb=d.dot(e),cc=e.lengthSq();
  const dd=d.x*x+d.y*y+d.z*z,ee=e.x*x+e.y*y+e.z*z;
  const den=aa*cc-bb*bb;
  let t=den>1e-14?unit((bb*ee-cc*dd)/den):0;
  const u=cc>1e-12?unit((bb*t+ee)/cc):0;
  t=aa>1e-12?unit((bb*u-dd)/aa):0;
  pair.t=t;pair.u=u;
  pair.normal.set(x,y,z).addScaledVector(d,t).addScaledVector(e,-u);
}

function makeArm(side,bones,rest){
  const bone=name=>bones[name+'.'+side];
  const arm={s:v(),e:v(),w:v(),upper:q(),lower:q(),palm:q(),rawPalm:q(),palmDelta:q(),longPalm:v(),
    originalUpper:q(),originalLower:q(),segments:[],bones:[bone('upperArm'),bone('forearm'),bone('hand')]};
  // Offsets on hand primitives are measured once in the *posed* wrist frame.
  function segment(kind,start,end,radius,from=0,to=1){
    const region=['upperArm','forearm','hand'][kind]+'.'+side;
    const item={kind,region,start,end,radius,from,to,a:v(),b:v(),dir:v(),restA:v(),restB:v(),low:v(),high:v()};
    arm.segments.push(item);return item;
  }
  arm.initialize=profile=>{
    const [upper,lower,wrist]=arm.bones;
    pos(upper,arm.s);pos(lower,arm.e);pos(wrist,arm.w);
    arm.humerus=arm.s.distanceTo(arm.e);arm.ulna=arm.e.distanceTo(arm.w);
    upper.getWorldQuaternion(arm.upper);lower.getWorldQuaternion(arm.lower);wrist.getWorldQuaternion(arm.palm);
    arm.originalUpper.copy(arm.upper);arm.originalLower.copy(arm.lower);arm.rawPalm.copy(arm.palm);arm.palmDelta.identity();
    pos(bone('middle1'),arm.longPalm).sub(arm.w).normalize();
    for(const p of arm.segments){
      p.r=p.radius(profile);
      if(p.kind===2){p.start(p.restA).sub(arm.w);p.end(p.restB).sub(arm.w);}
    }
  };
  const armRadius=(name,i)=>profile=>profile[name][i];
  segment(0,null,null,armRadius('upperArm',0),.22,.43);
  segment(0,null,null,armRadius('upperArm',1),.43,.76);
  segment(0,null,null,armRadius('upperArm',2),.76,1);
  segment(1,null,null,armRadius('forearm',0),0,.28);
  segment(1,null,null,armRadius('forearm',1),.28,.72);
  segment(1,null,null,armRadius('forearm',2),.72,1);
  const joint=name=>out=>pos(bone(name),out);
  const wrist=joint('hand'),tmp=v(),middle=joint('middle1');
  function heel(digit,out){
    const root=pos(bone(digit+'1'),out);
    return root.sub(middle(tmp)).multiplyScalar(.65).add(wrist(tmp)).lerp(pos(bone(digit+'1'),tmp),.15);
  }
  for(const digit of ['index','middle','ring','pinky']){
    segment(2,out=>heel(digit,out),joint(digit+'1'),p=>p.palm.halfThickness);
  }
  for(const digit of digits)for(let i=1;i<=3;i++){
    const name=digit+i,jointId=name+'.'+side;
    const offset=v().fromArray(rest.get(jointId).end).sub(v().fromArray(rest.get(jointId).position));
    const end=i<3?joint(digit+(i+1)):out=>out.copy(offset).applyMatrix4(bone(name).matrixWorld);
    segment(2,joint(name),end,p=>p.fingers[digit][i-1]);
  }
  return arm;
}

function updateSegments(arm){
  for(const p of arm.segments){
    if(p.kind===2){
      p.a.copy(p.restA).applyQuaternion(arm.palmDelta).add(arm.w);
      p.b.copy(p.restB).applyQuaternion(arm.palmDelta).add(arm.w);
    }else{
      const a=p.kind?arm.e:arm.s,b=p.kind?arm.w:arm.e;
      p.a.lerpVectors(a,b,p.from);p.b.lerpVectors(a,b,p.to);
    }
    p.dir.subVectors(p.b,p.a);
    p.low.copy(p.a).min(p.b).addScalar(-p.r);p.high.copy(p.a).max(p.b).addScalar(p.r);
  }
}

// Skin cross-sections follow the posed spine. The front contour includes the
// separate chest lobes; the side and back wrap around to allow a lateral touch.
function makeTorso(bones,rest){
  const bands=[],from=v(),to=v(),center=v(),across=v(),front=v(),relative=v();
  const min=v(),max=v(),aQ=q(),bQ=q(),rotation=q(),restPos=v();
  const anchorY=axial.map(id=>rest.get(id).position[1]);
  const forward=v(),lateral=v();
  function update(profile){
    const rows=profile.torso;
    bands.length=rows.length;
    min.setScalar(Infinity);max.setScalar(-Infinity);
    for(let i=0;i<rows.length;i++){
      const [y,width,back,face]=rows[i];
      const row=bands[i]??(bands[i]={origin:v(),x:v(),z:v(),next:v()});
      let j=0;while(j<axial.length-2&&y>anchorY[j+1])j++;
      const a=axial[j],b=axial[j+1],t=unit((y-anchorY[j])/(anchorY[j+1]-anchorY[j]));
      from.set(0,y,0).sub(restPos.fromArray(rest.get(a).position)).applyMatrix4(bones[a].matrixWorld);
      to.set(0,y,0).sub(restPos.fromArray(rest.get(b).position)).applyMatrix4(bones[b].matrixWorld);
      row.origin.lerpVectors(from,to,t);
      rotation.slerpQuaternions(bones[a].getWorldQuaternion(aQ),bones[b].getWorldQuaternion(bQ),t);
      row.x.set(1,0,0).applyQuaternion(rotation);row.z.set(0,0,1).applyQuaternion(rotation);
      row.width=width;row.back=back;row.face=face;row.outline=profile.torsoFront[i];
      min.min(row.origin);max.max(row.origin);
      if(i){const prev=bands[i-1];prev.next.subVectors(row.origin,prev.origin);prev.length=prev.next.length();prev.next.divideScalar(prev.length);}
    }
    const extent=Math.max(...rows.map(r=>Math.max(r[1],Math.abs(r[2]),r[3])))+.085;
    min.addScalar(-extent);max.addScalar(extent);
    bones.upperChest.getWorldQuaternion(rotation);
    forward.set(0,0,1).applyQuaternion(rotation);
    lateral.set(1,0,0).applyQuaternion(rotation);
  }
  function penetration(point,r,normal,anterior=false){
    if(!anterior&&(point.x<min.x||point.x>max.x||point.z<min.z||point.z>max.z||point.y<min.y||point.y>max.y))return 0;
    let i=0,along=0;
    for(;i<bands.length-1;i++){
      const row=bands[i];along=relative.subVectors(point,row.origin).dot(row.next);
      if(along<=row.length || i===bands.length-2)break;
    }
    const a=bands[i],b=bands[i+1],t=unit(along/a.length);
    const cap=along<0?-along:Math.max(0,along-a.length);
    if(cap>=r)return 0;
    center.lerpVectors(a.origin,b.origin,t);relative.subVectors(point,center);
    across.lerpVectors(a.x,b.x,t).normalize();front.lerpVectors(a.z,b.z,t).normalize();
    const x=relative.dot(across),z=relative.dot(front),absX=Math.abs(x);
    const width=a.width+(b.width-a.width)*t,back=a.back+(b.back-a.back)*t;
    if(absX>=width+r)return 0;
    const fraction=unit(absX/width);
    let k=0;while(k<TORSO_X.length-2&&fraction>TORSO_X[k+1])k++;
    const z0=a.outline[k]+(b.outline[k]-a.outline[k])*t;
    const z1=a.outline[k+1]+(b.outline[k+1]-a.outline[k+1])*t;
    const slope=(z1-z0)/((TORSO_X[k+1]-TORSO_X[k])*width);
    const zFace=z0+(fraction-TORSO_X[k])*width*slope;
    const sideGap=absX-width,frontGap=(z-zFace)/Math.hypot(1,slope);
    // The rear half is approximately elliptical around the lateral seam.
    const seam=a.outline.at(-1)+(b.outline.at(-1)-a.outline.at(-1))*t;
    const backDepth=Math.max(.01,seam-back),radial=Math.sqrt(Math.max(.006,1-fraction*fraction));
    if(anterior){
      if(cap>0 || fraction>=.96 || (anterior==='behind' && z>=(zFace+back)/2))return 0;
      return Math.max(0,(zFace+r-z)/Math.max(.65,front.dot(forward)));
    }
    const backSlope=backDepth*fraction/(width*radial);
    const rearGap=(seam-backDepth*radial-z)/Math.hypot(1,backSlope);
    const gap=Math.max(sideGap,frontGap,rearGap);
    if(gap>=r)return 0;
    const side=x>=0?1:-1;
    if(cap>0 && cap>gap){
      normal.copy(a.next).multiplyScalar(along<0?-1:1);return r-cap;
    }
    if(gap===sideGap)normal.copy(across).multiplyScalar(side);
    else if(gap===rearGap)normal.copy(front).negate().addScaledVector(across,side*backSlope).normalize();
    else normal.copy(front).addScaledVector(across,-side*slope).normalize();
    return r-gap;
  }
  return {update,penetration,forward,lateral};
}

export function createArmContact(bones,rest){
  const arms=sides.map(side=>makeArm(side,bones,rest)),torso=makeTorso(bones,rest);
  const normal=v(),sample=v(),pair={normal:v(),t:0,u:0},lever=v(),cross=v(),axis=v(),turn=q(),parent=q();
  const handSeparation=v(),bodyX=v();
  const headInverse=new Matrix4(),headLocal=v(),headBind=v().fromArray(rest.get('head').position);
  let handOrder=0,requiredDepth=0,headRows;
  const contactGate=createSkinContactGate(bones,rest);
  const tissuePairs=new Set();
  let tissueBound=false;
  const original=arms.map(()=>[q(),q(),q()]),best=arms.map(()=>[q(),q(),q()]),mixed=q();
  const previousPose=arms.map(()=>[q(),q(),q()]);
  const history=arms.map(()=>({offset:v(),now:v()}));
  const inputs=Object.values(bones),lastInput=new Float64Array(inputs.length*16);
  const lastBiceps=[0,0];
  let lastRotations=null,previousTissue=false;
  function sameInput(){
    for(const [s,arm] of arms.entries())if(lastBiceps[s]!==arm.bones[1].userData.bicepsWeight)return false;
    for(let i=0;i<inputs.length;i++)for(let j=0;j<16;j++)
      if(inputs[i].matrixWorld.elements[j]!==lastInput[16*i+j])return false;
    return true;
  }
  let previousTime,previousStream,previousSegment,previousVariant,previousSupport,hadCorrection=false;
  const signing=[false,false],frontLimit=[0,0],frontKeys=['anterior.L','anterior.R'];
  const gradients=arms.map(()=>[v(),v()]);
  const reach=v(),distal=v(),travel=v(),metric=new Matrix3();
  const hit={depth:0,normal:v(),a:null,b:null,side:0,other:0,t:0,u:0};
  const key=(a,b)=>a<b?a+'/'+b:b+'/'+a;
  const bodyList=[],pairs=[];
  let active,margin=0,handRecovery=0;
  for(const [side,arm] of arms.entries()){
    for(const p of arm.segments)bodyList.push({p,side,key:key('torso',p.region),headKey:key('head',p.region)});
    for(const p of arm.segments.slice(0,3))for(const b of arm.segments.slice(6))
      pairs.push({p,b,i:side,j:side,key:key(p.region,b.region)});
  }
  for(const p of arms[0].segments)for(const b of arms[1].segments)
    pairs.push({p,b,i:0,j:1,key:key(p.region,b.region)});
  const keep=(depth,direction,a,side,t,b=null,other=0,u=0)=>{
    if(depth<=hit.depth)return;
    Object.assign(hit,{depth,a,side,t,b,other,u});hit.normal.copy(direction);
  };
  function candidates(p,i,b,j){
    if(p.high.x+margin<b.low.x||b.high.x+margin<p.low.x||p.high.y+margin<b.low.y||b.high.y+margin<p.low.y||p.high.z+margin<b.low.z||b.high.z+margin<p.low.z)return;
    nearest(p,b,pair);
    const distance=pair.normal.length(),r=p.r+b.r+margin;
    let depth=r-distance;
    if(depth<=hit.depth)return;
    if(i!==j && p.kind===2 && b.kind===2){
      // Interlocked digits can give conflicting closest-point normals. Use
      // one ordering for both whole hands instead of alternately pushing each
      // fingertip to opposite sides of the other palm.
      normal.copy(handSeparation);
      const along=pair.normal.dot(normal);
      depth=Math.sqrt(Math.max(0,r*r-distance*distance+along*along))-along;
    }else if(distance>1e-5)normal.copy(pair.normal).divideScalar(distance);
    else normal.copy(torso.forward).multiplyScalar(i===0?1:-1);
    keep(depth,normal,p,i,pair.t,b,j,pair.u);
  }
  function headPenetration(point,r){
    headLocal.copy(point).applyMatrix4(headInverse).add(headBind);
    const y=headLocal.y;
    const cap=Math.max(headRows[0][0]-y,y-headRows.at(-1)[0]);
    if(cap>=r)return 0;
    let i=0;while(i<headRows.length-2&&y>headRows[i+1][0])i++;
    const a=headRows[i],b=headRows[i+1],dy=b[0]-a[0],t=unit((y-a[0])/dy);
    const rx=Math.max(.002,a[1]+(b[1]-a[1])*t),back=a[2]+(b[2]-a[2])*t,front=a[3]+(b[3]-a[3])*t;
    const rz=Math.max(.002,(front-back)/2),nx=headLocal.x/rx,nz=(headLocal.z-(front+back)/2)/rz,len=Math.hypot(nx,nz);
    const midSlope=(b[3]-a[3]+b[2]-a[2])/(2*dy),rzSlope=(b[3]-a[3]-b[2]+a[2])/(2*dy);
    normal.set(nx/rx,-(nx*nx*(b[1]-a[1])/(dy*rx)+nz*midSlope/rz+nz*nz*rzSlope/rz),nz/rz);
    let d=len*(len-1)/Math.max(1e-6,normal.length());
    if(cap>d){d=cap;normal.set(0,y<headRows[0][0]?-1:1,0);}
    normal.transformDirection(bones.head.matrixWorld);
    return r-d;
  }
  function detect(){
    hit.depth=tolerance;
    for(const {p,side,key,headKey} of bodyList){
        const trunk=active.has(key),head=active.has(headKey);
        if(!trunk&&!head)continue;
        const samples=p.kind===2?2:3;
        for(let i=0;i<=samples;i++){
          const t=i/samples;sample.copy(p.a).addScaledVector(p.dir,t);
          // The deltoid joins the thorax. Its proximal medial surface is shared
          // with the shoulder and cannot be separated like a free capsule.
          const at=p.from+(p.to-p.from)*t;
          const radius=p.kind===0?p.r*unit((at-.18)/.32):p.r;
          if(trunk)keep(torso.penetration(sample,radius+margin,normal),normal,p,side,t);
          if(head)keep(headPenetration(sample,p.r+margin),normal,p,side,t);
        }
    }
    for(const {p,b,i,j,key} of pairs){
      if(active&&!active.has(key))continue;
      const arm=arms[i];
      if(i===j&&b.kind===1 && (1-p.to)*arm.humerus+b.from*arm.ulna < p.r+b.r+.018)continue;
      candidates(p,i,b,j);
    }
    return hit.depth>tolerance;
  }
  function jacobian(part,side,t,sign){
    const arm=arms[side],g=gradients[side];
    // Hand shape and orientation are fixed. A displacement of any point on
    // the hand therefore acts through the wrist, including the fingertips.
    if(part.kind===2)sample.copy(arm.w);else sample.copy(part.a).addScaledVector(part.dir,t);
    g[0].addScaledVector(cross.crossVectors(lever.subVectors(sample,arm.s),hit.normal),sign);
    if(part.kind!==0)g[1].addScaledVector(cross.crossVectors(lever.subVectors(sample,arm.e),hit.normal),sign);
  }
  function rotate(g,step){
    const n=g.length();
    if(n<1e-8)return turn.identity();
    return turn.setFromAxisAngle(axis.copy(g).divideScalar(n),Math.min(.16,n*step));
  }
  // Minimise wrist travel as well as joint rotation. For example, an elbow
  // touching the ribs can swivel while the fingertips stay near their target.
  // This is the 3x3 task-space form of a damped two-joint Jacobian.
  function limitWristTravel(arm,g){
    const [s,e]=g;
    if(s.lengthSq()+e.lengthSq()<1e-16)return 0;
    reach.subVectors(arm.w,arm.s);distal.subVectors(arm.w,arm.e);
    travel.crossVectors(s,reach).add(cross.crossVectors(e,distal));
    const diagonal=.0025+reach.lengthSq()+distal.lengthSq();
    const xx=reach.x*reach.x+distal.x*distal.x,yy=reach.y*reach.y+distal.y*distal.y,zz=reach.z*reach.z+distal.z*distal.z;
    const xy=-reach.x*reach.y-distal.x*distal.y,xz=-reach.x*reach.z-distal.x*distal.z,yz=-reach.y*reach.z-distal.y*distal.z;
    // Depth normally carries greater uncertainty than the image-plane location.
    const f=torso.forward,wx=.016*f.x,wy=.016*f.y,wz=.016*f.z;
    metric.set(diagonal-xx+wx*f.x,xy+wx*f.y,xz+wx*f.z,xy+wy*f.x,diagonal-yy+wy*f.y,yz+wy*f.z,
      xz+wz*f.x,yz+wz*f.y,diagonal-zz+wz*f.z).invert();
    const original=s.lengthSq()+e.lengthSq();
    const cost=travel.dot(sample.copy(travel).applyMatrix3(metric));
    s.sub(cross.crossVectors(reach,sample));e.sub(cross.crossVectors(distal,sample));
    return Math.max(0,original-cost);
  }
  function localRotation(bone,world){
    bone.quaternion.copy(bone.parent.getWorldQuaternion(parent).invert()).multiply(world).normalize();
    bone.updateWorldMatrix(false,false);
  }
  const target=v(),pole=v(),elbow=v(),wrist=v(),newAxis=v(),vector1=v(),vector2=v();
  const planeAxis=v(),planeSide=v();
  function reachWrist(arm,destination,elbowHint,minElbowDepth=null){
    newAxis.subVectors(destination,arm.s);
    const l1=arm.humerus,l2=arm.ulna,d=Math.min(l1+l2-1e-5,Math.max(Math.abs(l1-l2)+1e-5,newAxis.length()));
    newAxis.normalize();wrist.copy(arm.s).addScaledVector(newAxis,d);
    const along=(d*d+l1*l1-l2*l2)/(2*d);
    pole.subVectors(elbowHint,arm.s);pole.addScaledVector(newAxis,-pole.dot(newAxis));
    if(pole.lengthSq()<1e-10)pole.crossVectors(newAxis,torso.forward);
    if(pole.lengthSq()<1e-10)pole.crossVectors(newAxis,bodyX.set(1,0,0));
    const radius=Math.sqrt(Math.max(0,l1*l1-along*along));
    pole.normalize();
    if(minElbowDepth!==null){
      // The elbow lies on a circle about the shoulder-to-wrist axis. Pick
      // the closest admissible point on that circle at the same wrist target.
      const axial=torso.forward.dot(newAxis);
      planeAxis.copy(torso.forward).addScaledVector(newAxis,-axial);
      const scale=planeAxis.length()*radius;
      if(scale>1e-7){
        planeAxis.normalize();
        const lower=Math.max(-1,Math.min(1,(minElbowDepth-along*axial)/scale));
        const current=planeAxis.dot(pole);
        if(current<lower){
          planeSide.copy(pole).addScaledVector(planeAxis,-current);
          if(planeSide.lengthSq()<1e-10)planeSide.crossVectors(newAxis,planeAxis).multiplyScalar(arm===arms[0]?1:-1);
          pole.copy(planeAxis).multiplyScalar(lower).addScaledVector(planeSide.normalize(),Math.sqrt(1-lower*lower));
        }
      }
    }
    elbow.copy(arm.s).addScaledVector(newAxis,along).addScaledVector(pole,radius);
    turn.setFromUnitVectors(vector1.subVectors(arm.e,arm.s).normalize(),vector2.subVectors(elbow,arm.s).normalize());
    arm.upper.premultiply(turn);arm.lower.premultiply(turn);
    vector1.subVectors(arm.w,arm.e).normalize().applyQuaternion(turn);
    turn.setFromUnitVectors(vector1,vector2.subVectors(wrist,elbow).normalize());arm.lower.premultiply(turn);
    arm.e.copy(elbow);arm.w.copy(wrist);
  }
  function clearChest(arm,side){
    const hand=key('hand.'+sides[side],'torso'),forearm=key('forearm.'+sides[side],'torso');
    if(!active.has(hand)&&!active.has(forearm)&&!active.has(frontKeys[side]))return;
    let handDepth=0;
    for(const p of arm.segments)if(p.kind===2){
      handDepth=Math.max(handDepth,torso.penetration(p.a,p.r,normal,true),torso.penetration(p.b,p.r,normal,true));
    }
    if(handDepth>0){
      // An obscured wrist can land behind the sternum in monocular capture.
      // Advance the whole hand on the chest normal, keeping its transverse
      // coordinates and configuration. Recover the elbow with two rigid links.
      target.copy(arm.w).addScaledVector(torso.forward,handDepth);
      reachWrist(arm,target,arm.e);updateSegments(arm);
    }
  }
  const frontShoulder=v(),frontPoint=v(),frontDelta=v();
  function frontGap(arm,point){return frontDelta.subVectors(point,arm.s).dot(torso.forward);}
  function posterior(side){
    if(!signing[side])return false;
    const arm=arms[side],[upper,fore,hand]=arm.bones;
    pos(upper,frontShoulder);
    for(const bone of [fore,hand,bones['middle1.'+sides[side]]]){
      pos(bone,frontPoint);
      if(frontDelta.subVectors(frontPoint,frontShoulder).dot(torso.forward)<frontLimit[side] ||
        torso.penetration(frontPoint,.008,normal,'behind')>.003)return true;
    }
    return false;
  }
  function keepInFront(arm,side){
    if(!signing[side])return;
    const elbowDepth=frontGap(arm,arm.e);
    let advance=Math.max(-frontGap(arm,arm.w),0);
    for(const p of arm.segments)if(p.kind===2){
      for(const end of [p.a,p.b]){
        advance=Math.max(advance,-frontGap(arm,end),torso.penetration(end,p.r,normal,'behind'));
      }
    }
    const elbowBehind=torso.penetration(arm.e,.02,normal,'behind');
    const wristDepth=frontGap(arm,arm.w);
    if(advance<=.003 && wristDepth>=frontLimit[side] && elbowDepth>=frontLimit[side] && !elbowBehind)return;
    target.copy(arm.w).addScaledVector(torso.forward,advance>.003 || wristDepth<frontLimit[side]?advance+.006:0);
    reachWrist(arm,target,arm.e,Math.max(.004,elbowBehind?elbowDepth+elbowBehind+.004:0));
    updateSegments(arm);
  }
  function retainDepthOrder(){
    if(!handOrder)return;
    const fore=arms[handOrder>0?0:1],back=arms[handOrder>0?1:0];
    const gap=vector1.subVectors(fore.w,back.w).dot(torso.forward);
    if(gap>=requiredDepth)return;
    target.copy(fore.w).addScaledVector(torso.forward,requiredDepth-gap);
    reachWrist(fore,target,fore.e);updateSegments(fore);
  }
  function unfold(arm,side){
    const sideId=sides[side],fore='forearm.'+sideId,hand='hand.'+sideId,upper='upperArm.'+sideId;
    if(active?.has(key(fore,upper)) || active?.has(key(hand,upper))){
      reach.subVectors(arm.e,arm.s).normalize();distal.subVectors(arm.w,arm.e).normalize();
      const limit=2.20-margin*10;
      if(reach.angleTo(distal)>limit){
        const a=arm.humerus,b=arm.ulna,minReachSq=a*a+b*b+2*a*b*Math.cos(limit);
        const ray=travel.subVectors(arm.w,arm.s),depth=ray.dot(torso.forward);
        const transverseSq=ray.lengthSq()-depth*depth;
        const dz=Math.sqrt(Math.max(0,minReachSq-transverseSq))-depth;
        // For a folded arm the shoulder-to-wrist vector is nearly zero and
        // its azimuth is unstable. Open in depth while preserving frontal XY.
        target.copy(arm.w).addScaledVector(torso.forward,dz);reachWrist(arm,target,arm.e);
      }
    }
    if(active?.has(key(hand,fore))){
      distal.subVectors(arm.w,arm.e).normalize();
      reach.copy(arm.longPalm).applyQuaternion(arm.palmDelta);
      const excess=reach.angleTo(distal)-1.20;
      axis.crossVectors(reach,distal);
      if(excess>0 && axis.lengthSq()>1e-10){
        turn.setFromAxisAngle(axis.normalize(),excess);
        arm.palmDelta.premultiply(turn);arm.palm.copy(arm.rawPalm).premultiply(arm.palmDelta);
      }
    }
  }
  function project(profile){
    for(const [s,arm] of arms.entries()){
      arm.initialize(profile);unfold(arm,s);
      if(active.has(key('upperArm.'+sides[s],'torso'))){
        sample.copy(arm.e).addScaledVector(torso.lateral,(s?-1:1)*(.055+2*margin));
        reachWrist(arm,arm.w,sample);
      }
      updateSegments(arm);clearChest(arm,s);keepInFront(arm,s);
    }
    retainDepthOrder();
    for(let iter=0;iter<36&&detect();iter++){
      for(const g of gradients){g[0].setScalar(0);g[1].setScalar(0);}
      jacobian(hit.a,hit.side,hit.t,1);
      if(hit.b)jacobian(hit.b,hit.other,hit.u,-1);
      const sum=limitWristTravel(arms[0],gradients[0])+limitWristTravel(arms[1],gradients[1]);
      if(sum<1e-9)break;
      const longest=Math.sqrt(Math.max(gradients[0][0].lengthSq(),gradients[0][1].lengthSq(),
        gradients[1][0].lengthSq(),gradients[1][1].lengthSq()));
      const step=Math.min((hit.depth-tolerance*.35)/sum,.16/longest);
      for(const [s,arm] of arms.entries()){
        const [upper,lower]=gradients[s];
        if(upper.lengthSq()+lower.lengthSq()<1e-13)continue;
        arm.w.sub(arm.e);arm.e.sub(arm.s);
        rotate(upper,step);arm.e.applyQuaternion(turn).add(arm.s);arm.w.applyQuaternion(turn);
        arm.upper.premultiply(turn);arm.lower.premultiply(turn);
        rotate(lower,step);arm.w.applyQuaternion(turn).add(arm.e);arm.lower.premultiply(turn);
        unfold(arm,s);updateSegments(arm);keepInFront(arm,s);
      }
      retainDepthOrder();
    }
    for(const arm of arms){
      if(arm.upper.angleTo(arm.originalUpper)<1e-7 && arm.lower.angleTo(arm.originalLower)<1e-7 && arm.palm.angleTo(arm.rawPalm)<1e-7)continue;
      [arm.upper,arm.lower,arm.palm].forEach((rotation,i)=>{
        localRotation(arm.bones[i],rotation);
      });
      arm.bones[0].updateWorldMatrix(false,true);
    }
  }
  function snapshot(target){
    for(const [s,arm] of arms.entries())arm.bones.forEach((bone,i)=>bone.getWorldQuaternion(target[s][i]));
  }
  function interpolate(t){
    for(const [s,arm] of arms.entries()){
      arm.bones.forEach((bone,i)=>localRotation(bone,mixed.slerpQuaternions(original[s][i],best[s][i],t)));
      arm.bones[0].updateWorldMatrix(false,true);
    }
  }
  function score(contacts){
    let n=0;
    for(const pair of contacts){
      if(frontKeys.includes(pair)){n+=512;continue;}
      const [a,b]=pair.split('/');
      const sharedJoint=(a.slice(-2)===b.slice(-2)&&pair.includes('forearm')) || (pair.includes('torso')&&pair.includes('upperArm'));
      n+=pair.includes('torso')&&pair.includes('upperArm')?8:sharedJoint?1:32;
      if(a.startsWith('forearm') && (b==='upperArm'+a.slice(-2) || b==='hand'+a.slice(-2))){
        const arm=arms[a.endsWith('.L')?0:1],f=arm.bones;
        pos(f[1],elbow);pos(f[2],wrist);distal.subVectors(wrist,elbow);
        const elbowPair=b.startsWith('upperArm');
        if(elbowPair)reach.subVectors(elbow,pos(f[0],sample));
        else reach.subVectors(pos(bones['middle1'+a.slice(-2)],sample),wrist);
        n+=Math.max(0,reach.angleTo(distal)-(elbowPair?1.95:1.12))*3;
      }
    }
    return n;
  }
  function measure(profileId){
    // The native skin handles compression around a flexed joint locally.
    // Only open the skeleton for an unusually folded elbow or wrist.
    tissuePairs.clear();
    if(tissueBound)for(const [i,arm] of arms.entries()){
      const suffix='.'+sides[i],f=arm.bones;
      pos(f[1],elbow);pos(f[2],wrist);
      distal.subVectors(wrist,elbow);reach.subVectors(elbow,pos(f[0],sample));
      if(reach.angleTo(distal)<2.49)tissuePairs.add('forearm'+suffix+'/upperArm'+suffix);
      reach.subVectors(pos(bones['middle1'+suffix],sample),wrist);
      if(reach.angleTo(distal)<1.38)tissuePairs.add('forearm'+suffix+'/hand'+suffix);
    }
    const contacts=contactGate.measure(profileId,null,tissuePairs,handRecovery);
    for(let s=0;s<2;s++)if(posterior(s))contacts.add(frontKeys[s]);
    return contacts;
  }
  const swivel=[q(),q(),q()],swivelAxis=v(),humerusAxis=v(),twist=q(),twisted=q();
  function freeShoulders(profileId,contacts,final=false){
    for(const [s,arm] of arms.entries()){
      const shoulderKey=key('upperArm.'+sides[s],'torso');
      if(!contacts.has(shoulderKey))continue;
      const [upper,fore,hand]=arm.bones;
      arm.bones.forEach((bone,i)=>bone.getWorldQuaternion(swivel[i]));
      pos(upper,sample);humerusAxis.subVectors(pos(fore,elbow),sample).normalize();
      swivelAxis.subVectors(pos(hand,wrist),sample).normalize();
      const currentScore=score(contacts);
      let accepted=false;
      // A humeral roll changes the deltoid and axillary skin without moving
      // the elbow. A swivel around shoulder-to-wrist also preserves the wrist.
      for(const [roll,angle] of final?finalShoulderTrials:shoulderTrials){
        twist.setFromAxisAngle(roll?humerusAxis:swivelAxis,angle*(s?-1:1));
        localRotation(upper,twisted.multiplyQuaternions(twist,swivel[0]));
        localRotation(fore,roll?swivel[1]:twisted.multiplyQuaternions(twist,swivel[1]));
        localRotation(hand,swivel[2]);upper.updateWorldMatrix(false,true);
        if(contactGate.crossesJoint(profileId,shoulderKey))continue;
        const next=measure(profileId);
        if(!next.has(shoulderKey)&&score(next)<currentScore &&
          [...next].every(k=>contacts.has(k) || (tissueBound && /^forearm\.([LR])\/(hand|upperArm)\.\1$/.test(k)))){
          contacts=next;accepted=true;break;
        }
      }
      if(!accepted){
        arm.bones.forEach((bone,i)=>localRotation(bone,swivel[i]));
        upper.updateWorldMatrix(false,true);
      }
      if(!accepted && final){
        // An elbow pole alone can be incompatible with a cross-body wrist
        // target and an anterior elbow. Search a short displacement in depth
        // together with an outward pole, keeping the palm in its world pose.
        const profile=CONTACT_PROFILES[profileId]||CONTACT_PROFILES.male;
        for(const [out,depth] of extendedReach){
          arm.initialize(profile);
          target.copy(arm.w).addScaledVector(torso.forward,depth);
          sample.copy(arm.e).addScaledVector(torso.lateral,(s?-1:1)*out).addScaledVector(torso.forward,out*.5);
          reachWrist(arm,target,sample,.005);
          [arm.upper,arm.lower,arm.palm].forEach((rot,i)=>localRotation(arm.bones[i],rot));
          upper.updateWorldMatrix(false,true);
          const next=measure(profileId);
          if(!next.has(shoulderKey) && score(next)<currentScore &&
            [...next].every(k=>contacts.has(k) || (tissueBound && /^forearm\.([LR])\/(hand|upperArm)\.\1$/.test(k)))){
            contacts=next;break;
          }
          arm.bones.forEach((bone,i)=>localRotation(bone,swivel[i]));
          upper.updateWorldMatrix(false,true);
        }
      }
    }
    return contacts;
  }
  const shoulderTrials=[[true,-15],[true,15],[true,-28],[true,28],
    [false,8],[false,-8],[false,17],[false,-17],[false,28],[false,-28]]
    .map(([roll,degrees])=>[roll,degrees*Math.PI/180]);
  const finalShoulderTrials=[...shoulderTrials,...[-60,60].map(d=>[true,d*Math.PI/180]),
    ...[-42,42,-60,60,-82,82,-105,105].map(d=>[false,d*Math.PI/180])];
  const extendedReach=[[.09,.016],[.18,.028],[.30,.045],[.45,.075],[.55,.11],[.75,.15]];
  function solve(profileId,state,hasJointTissue=false){
    tissueBound=hasJointTissue;
    for(const [i,side] of sides.entries()){
      const upper=state.capture.rotations?.['upperArm.'+side],lower=state.capture.rotations?.['forearm.'+side];
      signing[i]=!!(state.capture.support?.[2+i] || lower || upper);
      // The authored neutral elbow rests 2 mm behind its shoulder joint,
      // outside the torso. A measured arm gets a strictly anterior target.
      const directed=[upper,lower].some(r=>r&&Math.hypot(r[0],r[1],r[2])>1e-7);
      frontLimit[i]=directed ? .0005 : -.003;
    }
    const support=Number(signing[0])+2*Number(signing[1]);
    const time=state.sampleTime??state.capture.timestamp_us,dt=(time-previousTime)/1e6;
    const sameSource=previousStream===state.contactStream && previousSegment===state.capture.segment_id &&
      previousVariant===profileId && previousTissue===tissueBound && previousSupport===support;
    if(dt===0 && sameSource && lastRotations && sameInput()){
      for(const [id,rotation] of Object.entries(lastRotations))bones[id].quaternion.fromArray(rotation);
      for(const arm of arms)arm.bones[0].updateWorldMatrix(false,true);
      return lastRotations;
    }
    const continuous=state.contactPlaying && sameSource && dt>0 && dt<.15;
    for(const [i,bone] of inputs.entries())lastInput.set(bone.matrixWorld.elements,i*16);
    for(const [s,arm] of arms.entries()){
      pos(arm.bones[2],history[s].now);lastBiceps[s]=arm.bones[1].userData.bicepsWeight;
    }
    previousTissue=tissueBound;previousSupport=support;
    previousTime=time;previousStream=state.contactStream;previousSegment=state.capture.segment_id;previousVariant=profileId;
    const profile=CONTACT_PROFILES[profileId]||CONTACT_PROFILES.male;
    handRecovery=0;
    torso.update(profile);active=measure(profileId);
    if(!active.size && !(continuous&&hadCorrection)){
      for(const h of history)h.offset.setScalar(0);
      hadCorrection=false;lastRotations={};return lastRotations;
    }
    headRows=profile.head;
    headInverse.copy(bones.head.matrixWorld).invert();snapshot(original);snapshot(best);
    pos(arms[0].bones[2],handSeparation).sub(pos(arms[1].bones[2],sample));
    const depth=handSeparation.dot(torso.forward);
    const projected=vector1.copy(handSeparation).addScaledVector(torso.forward,-depth).length();
    handOrder=(projected<.135 || active.has('hand.L/hand.R'))&&Math.abs(depth)>.008?Math.sign(depth):0;
    requiredDepth=Math.min(.065,Math.abs(depth));
    if(handOrder)handSeparation.copy(torso.forward).multiplyScalar(handOrder);
    else handSeparation.addScaledVector(torso.forward,Math.abs(depth)>.008?depth*2:.018).normalize();
    // The native finger surface carries small deformations absent from the
    // simplified collision patches. Reserve their envelope only while
    // recovering a measured crossing, including the playback interpolation.
    if(active.has('hand.L/hand.R'))handRecovery=.0015;
    const startScore=score(active);
    active=freeShoulders(profileId,active);
    let bestScore=score(active);snapshot(best);
    for(let pass=0;active.size && pass<3;pass++){
      margin=pass*.006;
      project(profile);
      const next=freeShoulders(profileId,measure(profileId)),value=score(next);
      if(value<bestScore || (!tissueBound && value===bestScore)){bestScore=value;snapshot(best);}
      if(!next.size)break;
      // A displacement can bring a previously clear region into contact.
      // Retain previous constraints and explicitly include the new pair.
      for(const k of next)active.add(k);
    }
    let low=0,high=1;
    if(bestScore<startScore){
      // Find the smallest part of the projected motion that clears the skin.
      // Keep a small margin above that boundary to accommodate the full mesh.
      for(let i=0;i<3;i++){
        const t=(low+high)/2;interpolate(t);
        if(score(measure(profileId))<=bestScore)high=t;
        else low=t;
      }
    }
    interpolate(Math.min(1,high+.12));
    // Clearance is not monotone along a joint-space interpolation. Even a
    // small safety margin can put the elbow back through the chest.
    let finalContacts=measure(profileId);
    if(score(finalContacts)>bestScore){
      interpolate(1);finalContacts=measure(profileId);
    }
    bestScore=score(freeShoulders(profileId,finalContacts,true));
    snapshot(best);
    if(continuous){
      // Ease a Cartesian correction in metres. Transporting the previous
      // joint rotations through a newly estimated elbow can flip the wrist.
      const blend=1-Math.exp(-dt/.10);
      for(const [s,arm] of arms.entries()){
        arm.initialize(profile);
        const h=history[s];
        target.copy(h.now).add(h.offset).lerp(arm.w,blend);
        if(target.distanceToSquared(arm.w)<.000001)continue;
        reachWrist(arm,target,arm.e);
        updateSegments(arm);keepInFront(arm,s);
      }
      retainDepthOrder();
      for(const arm of arms){
        [arm.upper,arm.lower,arm.palm].forEach((rot,i)=>localRotation(arm.bones[i],rot));
        arm.bones[0].updateWorldMatrix(false,true);
      }
      if(score(measure(profileId))>bestScore)interpolate(1);
    }
    snapshot(previousPose);
    const rotations={};
    for(const [s,arm] of arms.entries())for(const [i,bone] of arm.bones.entries()){
      if(original[s][i].angleTo(previousPose[s][i])>.0002 || (i && original[s][i-1].angleTo(previousPose[s][i-1])>.0002))
        rotations[bone.name]=bone.quaternion.toArray();
    }
    for(const [s,arm] of arms.entries()){
      const h=history[s];
      h.offset.subVectors(pos(arm.bones[2],sample),h.now);
    }
    hadCorrection=Object.keys(rotations).length>0;
    lastRotations=rotations;return rotations;
  }
  return solve;
}
