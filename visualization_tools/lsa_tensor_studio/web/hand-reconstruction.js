import {Quaternion, Vector3} from './vendor/three/three.module.min.js';

// Coordinates use image-height units, registered to the body in the avatar scene.
// Lengths, hinge radii, weights and reprojection bounds follow hand_motion.py.
const ROOTS = [1, 5, 9, 13, 17];
const DEFAULT_LENGTH = [[.56,.45,.37],[.64,.40,.32],[.69,.45,.34],[.65,.42,.33],[.51,.32,.29]];
const JOINT = [19.1,17.2,17.3,16.2,14.3].map(n => n / 64.05);
const PAD = [16.6,13.3,14.4,13.8,11.4].map(n => n / 64.05);
const DEPTH = [16.5/19.1,16.1/17.2,16.5/17.3,15.4/16.2,13.7/14.3];
const INSET = [.078,.072,.076,.070,.063];
const FAN = [0,.12,.025,-.055,-.14];
const SIDES = ['left','right'];
const clamp = (n, lo=0, hi=1) => Math.min(hi, Math.max(lo, n));
const diff = (b,a) => b.clone().sub(a);
const direction = (a,b) => diff(b,a).normalize();
const between = (a,b,t) => a.clone().lerp(b,t);
const towards = (p,axis,t) => p.clone().addScaledVector(axis,t);
const perp = (axis,v) => v.clone().addScaledVector(axis,-v.dot(axis));
const xyDistance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);
const array = p => p?.toArray() ?? null;
const validXYZ = p => p?.length === 3 && p.every(Number.isFinite);
const asPoint = p => validXYZ(p) ? new Vector3(...p) :
  p?.isVector3 && [p.x,p.y,p.z].every(Number.isFinite) ? p.clone() : null;
const median = values => {
  const a = values.filter(Number.isFinite).sort((a,b) => a-b);
  return a.length ? (a[(a.length-1)>>1] + a[a.length>>1]) / 2 : null;
};
const signedAngle = (a,b,axis) => Math.atan2(axis.dot(a.clone().cross(b)),clamp(a.dot(b),-1,1));

function palm(p, side) {
  if (![0,5,9,17].every(i=>p[i])) return null;
  const along = direction(p[0],p[9]), radial = direction(p[17],p[5]);
  const normal = radial.clone().cross(along);
  if (normal.lengthSq() < .01 || along.lengthSq() < .5) return null;
  normal.normalize().multiplyScalar(side ? -1 : 1);
  const width = p[13] ? [5,9,13].reduce((n,i)=>n+perp(along,diff(p[i+4],p[i])).length(),0)
    : perp(along,diff(p[5],p[17])).length();
  if (width < .003) return null;
  return {along, radial, normal, width, length:p[9].distanceTo(p[0])};
}

function opposition(p,basis) {
  if (!basis || !p[1] || !p[2] || !p[4]) return 0;
  const mc=direction(p[1],p[2]), tip=direction(p[2],p[4]);
  return .52*clamp((.40-mc.dot(basis.radial))/.95) +
    .33*clamp((.15-mc.dot(basis.normal))/.90) + .15*clamp(.45-tip.dot(basis.along));
}

function observation(frame, positions, side) {
  const start = 511+21*side;
  const points = Array.from({length:21},(_,i)=>frame.usable?.[start+i]===false ? null : asPoint(positions[start+i]));
  const world = frame.world?.hands?.[side], basis = palm(points,side);
  const ratios=[];
  for(const [a,b] of [[0,5],[0,9],[0,17],[5,17]]) {
    if (!points[a] || !points[b] || !validXYZ(world?.[a]) || !validXYZ(world?.[b])) continue;
    const d=diff(asPoint(world[b]),asPoint(world[a])), xy=Math.hypot(d.x,d.y);
    if (xy>.0001 && xy>=.25*d.length()) ratios.push(xyDistance(points[a],points[b])/xy);
  }
  ratios.sort((a,b)=>a-b);
  const scale=ratios[ratios.length>>1];
  const depth = points.map((p,i)=>Boolean(p && ((scale && validXYZ(world?.[i]) && validXYZ(world?.[0])) ||
    (Number.isFinite(frame.native_xyz?.[start]?.[2]) && Number.isFinite(frame.native_xyz?.[start+i]?.[2])))));
  const quality = points.map((p,i)=>{
    if (!p) return 0;
    const score=frame.scores?.[start+i];
    const base=Number.isFinite(score) && frame.score_valid?.[start+i]!==false ? clamp(score,.05,1) : .86;
    if (!scale || !validXYZ(world[i]) || !validXYZ(world[0]) || !basis || !points[0]) return base*.75;
    const x=(world[i][0]-world[0][0])*scale, y=(world[0][1]-world[i][1])*scale;
    const error=Math.hypot(x-(p.x-points[0].x),y-(p.y-points[0].y))/Math.max(.002,points[5].distanceTo(points[17]));
    return base/(1+7*Math.max(0,error-.14)**2);
  });
  return {points, quality, depth, optics:frame.hand_surface?.[side] ?? [], sourceSide:side};
}

function measure(hand,basis) {
  if (!basis || !hand.points[13] || [5,9,13,17].some(i=>hand.quality[i] <= .36)) return null;
  const {points:p, quality:q, optics} = hand;
  const lengths=[], breadth=[], depth=[], coupling=[];
  for (let d=0;d<5;d++) {
    const r=ROOTS[d], row=[];
    for(let j=r;j<r+3;j++) {
      const len=p[j] && p[j+1] && p[j].distanceTo(p[j+1]);
      row.push(Math.min(q[j],q[j+1])>.41 && len>.10*basis.width && len<1.15*basis.width ? len : null);
    }
    lengths.push(row);
    let ratio=null;
    if(d && [0,1,2,3].every(j=>q[r+j]>.41)) {
      const a=direction(p[r],p[r+1]), b=direction(p[r+1],p[r+2]), c=direction(p[r+2],p[r+3]);
      const hinge=a.clone().cross(b), bend=a.angleTo(b);
      if (bend>.24 && hinge.lengthSq()>.03) ratio=clamp(signedAngle(b,c,hinge.normalize())/bend,-.55,1.25);
    }
    coupling.push(ratio);
    const optical=optics[d], m=optical?.[0]/(JOINT[d]*basis.width), pad=optical?.[3]/(PAD[d]*basis.width);
    let w=null,h=null;
    if (optical?.[4]>=.62 && m>.56 && m<1.65 && p[r] && p[r+2]) {
      const axis=direction(p[r],p[r+2]), across=axis.clone().cross(basis.normal).normalize();
      const thick=across.clone().cross(axis).normalize();
      if (Math.abs(across.z)<.31 && Math.abs(thick.z)>.64) w=pad>.6 && pad<1.6 ? .7*m+.3*pad : m;
      if (Math.abs(thick.z)<.31 && Math.abs(across.z)>.64) h=m/DEPTH[d];
    }
    breadth.push(w); depth.push(h);
  }
  const centers=[5,9].map(i=>[basis.radial,basis.along,basis.normal].map(axis=>diff(p[i],p[0]).dot(axis)/basis.width));
  return {width:basis.width,length:basis.length,normal:basis.normal,lengths,breadth,depth,coupling,centers};
}

function profile(samples, pooled, external) {
  if (!pooled.length && !external?.width) return null;
  const typical=median(pooled.map(s=>s.width)) ?? external.width;
  const ok=samples.filter(s=>s.width>typical*.45 && s.width<typical*2);
  const mean=ok.reduce((p,s)=>p.add(s.normal),new Vector3()).divideScalar(ok.length || 1);
  const diverse=ok.length>=5 && Math.sqrt(ok.reduce((sum,s)=>sum+s.normal.distanceToSquared(mean),0)/ok.length)>=.12;
  const width=Number.isFinite(external?.width) && external.width>0 ? external.width : diverse ? median(ok.map(s=>s.width)) : typical;
  const lengths=DEFAULT_LENGTH.map((row,d)=>row.map((n,j)=>{
    const supplied=external?.lengths?.[d]?.[j], a=ok.map(s=>s.lengths[d][j]).filter(Number.isFinite);
    return supplied>0 && Number.isFinite(supplied) ? supplied : a.length>=5 ? median(a) : n*width;
  }));
  const measureGain=(key,d)=>{
    const a=ok.map(s=>s[key][d]).filter(Number.isFinite);
    return a.length>=4 ? clamp(median(a),.72,1.32) : 1;
  };
  const centers=ok.length>=5 ? [0,1].map(d=>[0,1,2].map(c=>median(ok.map(s=>s.centers[d][c])))) : null;
  const distalCoupling=ROOTS.map((_,d)=>{
    const a=ok.map(s=>s.coupling[d]).filter(Number.isFinite);
    return a.length>=5 ? median(a) : .64;
  });
  return {width, lengths,centers,distalCoupling,
    hingeInset:ROOTS.map((_,d)=>Number.isFinite(external?.hingeInset?.[d]) ? clamp(external.hingeInset[d],0,.18) : INSET[d]),
    palmLength:external?.palmLength || (ok.length>=5 ? median(ok.map(s=>s.length)) : 1.26*width),
    palmDepth:external?.palmDepth || .40*width, palmBreadthRatio:external?.palmBreadthRatio ?? null,
    digitWidth:ROOTS.map((_,d)=>external?.digitWidth?.[d] || measureGain('breadth',d)),
    digitDepth:ROOTS.map((_,d)=>external?.digitDepth?.[d] || measureGain('depth',d)),
    breadthSamples:ROOTS.map((_,d)=>ok.filter(s=>Number.isFinite(s.breadth[d])).length),
    depthSamples:ROOTS.map((_,d)=>ok.filter(s=>Number.isFinite(s.depth[d])).length),
    lengthSamples:ok.length, profileSource:external?.width ? 'calibrated' : diverse ? 'segment' : 'symmetric'};
}

function fitRoots(p,basis,profile,q,opp) {
  if (!basis) return;
  for(const r of ROOTS) {
    if (!p[r]) continue;
    const delta=diff(p[r],p[0]), axial=basis.along.clone().multiplyScalar(delta.dot(basis.along));
    const goal=delta.sub(axial).multiplyScalar(profile.width/basis.width)
      .addScaledVector(axial,profile.palmLength/basis.length).add(p[0]);
    // Central metacarpals form the stable palm reference. The mobile ulnar rays
    // retain their measured transverse arch, with small bounded CMC travel.
    const ulnar=r===17 ? 1 : r===13 ? .55 : 0;
    const cup=clamp(-diff(p[r],p[9]).dot(basis.normal)/profile.width,0,.55);
    goal.addScaledVector(basis.radial,ulnar*cup*profile.width*.09*(1-q[r]));
    if(r===1) goal.addScaledVector(basis.normal,-.035*opp*profile.width*(1-q[r]))
      .addScaledVector(basis.along,.018*opp*profile.width*(1-q[r]));
    if(profile.centers && (r===5 || r===9)) {
      const center=profile.centers[r===5 ? 0 : 1], measured=diff(p[r],p[0]);
      const deviation=new Vector3();
      for (const [i,axis] of [basis.radial,basis.along,basis.normal].entries())
        deviation.addScaledVector(axis,center[i]*profile.width-measured.dot(axis));
      deviation.clampLength(0,.055*profile.width);
      goal.addScaledVector(deviation,1-q[r]);
    }
    p[r].set(.88*p[r].x+.12*goal.x,.88*p[r].y+.12*goal.y,goal.z);
  }
}

function fingerPrior(chain,q,d,b,opp,profile) {
  if (!b || chain.some(p=>!p)) return;
  const seg=chain.slice(1).map((p,i)=>direction(chain[i],p)), l=chain[0].distanceTo(chain[1]);
  if (d===0) {
    const saddle=b.radial.clone().multiplyScalar(1-.88*opp).addScaledVector(b.along,.35+.40*opp)
      .addScaledVector(b.normal,-.19-.65*opp).normalize();
    chain[1].addScaledVector(saddle.sub(seg[0]),.32*(1-q[1])**2*l);
  } else {
    const fwd=towards(b.along,b.radial,FAN[d]).normalize(), flex=clamp(-seg[0].dot(b.normal));
    const neutral=fwd.clone().multiplyScalar(fwd.dot(seg[0])).addScaledVector(b.normal,seg[0].dot(b.normal)).normalize();
    chain[1].addScaledVector(neutral.sub(seg[0]),.36*flex*(1-q[1])**2*l);
  }
  const hinge=seg[0].clone().cross(seg[1]).normalize();
  if (hinge.lengthSq()>.5 && q[3]<.59 && d!==0) {
    const target=seg[1].clone().applyAxisAngle(hinge,profile.distalCoupling[d]*seg[0].angleTo(seg[1]));
    chain[3].addScaledVector(target.sub(seg[2]),(.59-q[3])/.59*.65*chain[2].distanceTo(chain[3]));
  }
  for(let k=1;k<=2;k++) chain[k].addScaledVector(diff(seg[k],seg[k-1]),chain[k].distanceTo(chain[k-1])*profile.hingeInset[d]*(k===1 ? 1 : .78));
}

function solveChain(chain,original,lengths,q) {
  const target=chain.map(p=>p?.clone()), weights=[0,.35,.29,.84].map((n,i)=>n*q[i]);
  // Fit each continuous run. Never connect two observations across a gap.
  const place=(from,to,l)=>{
    if (!chain[from] || !chain[to]) return;
    const dir=direction(chain[from],chain[to]);
    if (dir.lengthSq()<.5) dir.copy(direction(target[from],target[to]));
    if (dir.lengthSq()>.5) chain[to].copy(chain[from]).addScaledVector(dir,l);
  };
  for(let n=0;n<9;n++) {
    for(let i=2;i>=1;i--) if (chain[i] && chain[i+1]) {
      place(i+1,i,lengths[i]); chain[i].lerp(target[i],weights[i]);
    }
    for(let i=0;i<3;i++) place(i,i+1,lengths[i]);
    if (n<8) for(let i=1;i<4;i++) chain[i]?.lerp(target[i],weights[i]);
  }
  // Closest feasible XY under the fixed bone lengths. Preserve the depth
  // branch of the detector and limit the change of each observed joint axis.
  const xy=chain.map((p,i)=>p && between(p,target[i],clamp(.28+.76*q[i],0,.96)));
  const constrain=(a,b,l,strength)=>{
    if (!xy[a] || !xy[b]) return;
    const dx=xy[b].x-xy[a].x, dy=xy[b].y-xy[a].y, len=Math.hypot(dx,dy);
    if (len<=l) return;
    const step=(len-l)*strength/len;
    xy[b].x-=dx*step; xy[b].y-=dy*step;
  };
  for(let n=0;n<7;n++) {
    for(let i=2;i>=1;i--) constrain(i+1,i,lengths[i],.91-.49*q[i]);
    for(let i=0;i<3;i++) constrain(i,i+1,lengths[i],1);
  }
  const measured=[], candidate=[], changes=[];
  for(let i=0;i<3;i++) {
    if (!xy[i] || !xy[i+1]) continue;
    const a=xy[i],b=xy[i+1], old=target[i+1].z-target[i].z;
    const sign=(Math.abs(old)>1e-5 ? old : chain[i+1].z-chain[i].z)<0 ? -1 : 1;
    b.z=a.z+sign*Math.sqrt(Math.max(0,lengths[i]**2-xyDistance(a,b)**2));
    measured[i]=direction(original[i],original[i+1]); candidate[i]=direction(a,b);
    changes.push(measured[i].clone().cross(candidate[i]));
  }
  if (!changes.length) return;
  const axis=new Vector3(...['x','y','z'].map(k=>median(changes.map(p=>p[k]))));
  const theta=Math.min(Math.PI/15,Math.asin(Math.min(1,axis.length()))); axis.normalize();
  for(let i=0;i<3;i++) {
    if (!measured[i]) continue;
    const aligned=measured[i].clone();
    if (theta>1e-7) aligned.applyAxisAngle(axis,theta);
    const deviation=aligned.angleTo(candidate[i]), limit=(3+6*(1-Math.min(q[i],q[i+1])))*Math.PI/180;
    const turn=aligned.clone().cross(candidate[i]).normalize();
    if (turn.lengthSq()>.5) aligned.applyAxisAngle(turn, Math.min(deviation,limit));
    chain[i+1].copy(chain[i]).addScaledVector(aligned,lengths[i]);
  }
}

function jointControls(p,basis,elbow,side,profile) {
  if (!basis) return null;
  const {width,hingeInset}=profile;
  const {normal,radial,along}=basis, sign=side ? -1 : 1;
  const attachment=towards(p[0],along,.14*width);
  const digits=ROOTS.map((r,d)=>{
    if (!p[r]) return null;
    const ray=direction(p[0],p[r]), axis=towards(radial,along,-FAN[d]).normalize().multiplyScalar(sign);
    const pivot=towards(p[r],normal,-hingeInset[d]*width*.6), seg=[0,1,2].map(j=>
      p[r+j] && p[r+j+1] ? direction(p[r+j],p[r+j+1]) : null);
    const angle=(a,b)=>a && b ? signedAngle(a,b,axis) : null;
    const hinges=[0,1].map(i=>{
      if (!seg[i] || !seg[i+1]) return null;
      const turn=diff(seg[i+1],seg[i]), k=r+i+1;
      const center=towards(p[k],turn,Math.min(p[k-1].distanceTo(p[k]),p[k+1].distanceTo(p[k]))*hingeInset[d]*(i ? .78 : 1));
      return {center:array(center),flexion:angle(seg[i],seg[i+1])};
    });
    const metacarpal = d===0 ? towards(attachment,radial,.22*width) :
      towards(attachment,radial,[0,.20,.03,-.15,-.32][d]*width);
    const splay=seg[0] ? Math.atan2(seg[0].dot(radial),seg[0].dot(along)) : null;
    const cmcTravel=d===0 ? clamp(-ray.dot(normal),-.4,.7)*.040 :
      (d>=3 ? (d===4 ? .08 : .045)*clamp(-ray.dot(normal),-.45,.75) : .01*clamp(-ray.dot(normal),-.3,.3));
    metacarpal.addScaledVector(radial,cmcTravel*width);
    const abductionAxis=(d===0 ? towards(along,radial,.48) : normal.clone()).normalize();
    const flexionAxis=(d===0 ? towards(radial,normal,.32) : axis.clone()).normalize();
    return {cmc:array(metacarpal),rootPivot:array(pivot),abductionAxis:array(abductionAxis),
      flexionAxis:array(flexionAxis),cmcTravel,splay,mcpFlexion:angle(ray,seg[0]),hinges};
  });
  let wrist=null;
  if (elbow && p[0].distanceToSquared(elbow)>.00001) {
    const shaft=direction(elbow,p[0]);
    const lateral=perp(shaft,radial).normalize();
    const restDorsal=lateral.clone().cross(shaft).multiplyScalar(sign);
    const flexion=Math.atan2(-along.dot(restDorsal),along.dot(shaft));
    const deviation=Math.atan2(along.dot(lateral),Math.max(.01,along.dot(shaft)));
    // Non-collinear radius/ulna references transport the measured palm twist
    // to the forearm. Axial twist remains underdetermined in one camera.
    const reference=perp(shaft, new Vector3(1,0,0)).normalize();
    const twist=reference.lengthSq()>.5 && lateral.lengthSq()>.5 ? signedAngle(reference,lateral,shaft) : null;
    const proximal=towards(p[0],shaft,-.18*width);
    const radiocarpal=towards(p[0],shaft,-.075*width), midcarpal=towards(p[0],along,.065*width);
    const limited=(v,lim)=>lim*Math.tanh(v/lim);
    wrist={radiocarpal:array(radiocarpal),midcarpal:array(midcarpal),
      flexion:[.55*limited(flexion,1.55),.45*limited(flexion,1.55)],
      deviation:[.38*limited(deviation,.85),.62*limited(deviation,.85)],twist,
      radius:[array(towards(proximal,lateral,.18*width)),array(towards(radiocarpal,lateral,.29*width))],
      ulna:[array(towards(proximal,lateral,-.18*width)),array(towards(radiocarpal,lateral,-.25*width))]};
  }
  const webTension=[5,9,13].map(i=>{
    if (!p[i] || !p[i+1] || !p[i+4] || !p[i+5]) return null;
    const natural=p[i].distanceTo(p[i+4]), opening=p[i+1].distanceTo(p[i+5]);
    return clamp((opening-natural)/(.44*width));
  });
  return {digits,wrist,webTension};
}

function padGeometry(p,basis,profile) {
  return ROOTS.map((r,d)=>{
    if (!basis || !p[r+2] || !p[r+3]) return null;
    const distal=direction(p[r+2],p[r+3]);
    const volar=basis.normal.clone().negate();
    if (d===0) volar.multiplyScalar(.55).addScaledVector(basis.radial,-.83);
    const reference=d===0 && p[r] && p[r+1] ? direction(p[r],p[r+1]) : basis.along;
    const normal=perp(reference,volar).normalize().applyQuaternion(new Quaternion().setFromUnitVectors(reference,distal));
    if (normal.lengthSq()<.5) normal.copy(perp(distal,basis.radial)).normalize();
    return {center:between(p[r+2],p[r+3],.65),tip:p[r+3],shaft:distal,normal,
      radius:profile.width*PAD[d]*profile.digitWidth[d]*.48};
  });
}

function nearest(p,a,b) {
  const ab=diff(b,a),t=clamp(diff(p,a).dot(ab)/Math.max(1e-12,ab.lengthSq()));
  return {point:towards(a,ab,t), t};
}

function triangles(positions) {
  const patches=[];
  const insert=(target,vertices,id)=>{
    if (vertices.some(p=>!p)) return;
    const [a,b,c]=vertices,u=diff(b,a),v=diff(c,a),normal=u.clone().cross(v);
    const det=normal.lengthSq();
    if (det<1e-12) return;
    normal.normalize();
    if(normal.z<0)normal.negate();
    patches.push({target,id,a,u,v,normal,det,uu:u.lengthSq(),vv:v.lengthSq(),uv:u.dot(v)});
  };
  for (const [name,indices] of [['cheek-right',[234,205,132]],['cheek-left',[454,361,425]],
    ['chin',[175,199,152]],['forehead',[10,67,297]]]) {
    insert(name,indices.map(i=>positions[33+i]),name);
  }
  const [l,r,lh,rh]=[11,12,23,24].map(i=>positions[i]);
  if (l && r && lh && rh) {
    const center=between(l,r,.5),down=direction(center,between(lh,rh,.5)),across=direction(l,r);
    const front=across.clone().cross(down).normalize(), w=l.distanceTo(r);
    if (front.z<0) front.negate();
    center.addScaledVector(down,.23*w).addScaledVector(front,.20*w);
    const corners=[[-1,-1],[1,-1],[-1,1],[1,1]].map(([x,y])=>towards(center,across,x*.34*w).addScaledVector(down,y*.18*w));
    insert('chest',[corners[0],corners[1],corners[2]],'chest-0');
    insert('chest',[corners[1],corners[3],corners[2]],'chest-1');
  }
  return patches;
}

function patchHit(pad,patch,width) {
  const delta=diff(pad.center,patch.a), signed=delta.dot(patch.normal);
  if (signed<-.045*width) return null;
  const u=delta.dot(patch.u),v=delta.dot(patch.v);
  const beta=(patch.vv*u-patch.uv*v)/patch.det, gamma=(patch.uu*v-patch.uv*u)/patch.det;
  if (beta<0 || gamma<0 || beta+gamma>1) return null;
  return {target:patch.target,surfaceId:patch.id,kind:'support',otherDigit:null,otherPhalanx:null,
    face:'surface',gap:signed-.83*pad.radius,normal:patch.normal.clone().negate(),
    support:towards(pad.center,patch.normal,-signed),local:[beta,gamma],
    chart:[patch.u,patch.v]};
}

function collision(from,to,radius,fields,supportRadius=0) {
  const delta=diff(to,from),distance=delta.length();
  if (distance<1e-8) return null; // Coincident centers provide no contact normal.
  const normal=delta.divideScalar(distance);
  return {...fields,gap:distance-radius, normal, support:towards(to,normal,-supportRadius)};
}

function pinchCandidates(hand,other) {
  const [a,b]=[hand.pads[0],hand.pads[other]], r=ROOTS[other], p=hand.points;
  if (!a || !b || !p[r+1] || ![0,other].every(d=>hand.supported[d])) return [];
  const fields={target:'self',otherDigit:other,otherPhalanx:2,face:'tip',surfaceId:'tip-'+other};
  const out=[], ray=direction(a.tip,b.tip);
  if (a.shaft.dot(ray)>.12 && b.shaft.dot(ray)<-.12)
    out.push(collision(a.tip,b.tip,.23*(a.radius+b.radius),{...fields,kind:'tip-tip'},.23*b.radius));
  const facing=direction(a.center,b.center);
  if (a.normal.dot(facing)>-.18 && b.normal.dot(facing)<.18)
    out.push(collision(a.center,b.center,.82*(a.radius+b.radius),{...fields,face:'pad',kind:'pad-pad',surfaceId:'pad-'+other},.82*b.radius));
  const mid=nearest(a.center,p[r+1],p[r+2]);
  if (mid.t>.06 && mid.t<.96)
    out.push(collision(a.center,mid.point,a.radius+.92*b.radius,{...fields,otherPhalanx:1,face:'lateral',kind:'lateral',surfaceId:'shaft-'+other,local:[mid.t],chart:[diff(p[r+2],p[r+1])]},.92*b.radius));
  const distal=nearest(a.tip,p[r+2],p[r+3]);
  const distalRadius=b.radius*(.09+.65*clamp((1-distal.t)/.32));
  out.push(collision(a.tip,distal.point,distalRadius,{...fields,kind:'lateral',face:'lateral',surfaceId:'distal-'+other,local:[distal.t],chart:[diff(p[r+3],p[r+2])]},distalRadius));
  return out.filter(Boolean);
}

function handContacts(hand,other,ownDigit,body,frame) {
  const pad=hand.pads[ownDigit], out=[];
  if (!pad || !hand.registered || !hand.supported[ownDigit]) return out;
  const width=hand.profile.width;
  if (other?.registered && other.points[0] && !other.inferred[0] &&
      pad.center.distanceTo(other.points[0])<3.3*Math.max(width,other.profile.width)) {
    const target=SIDES[other.side]+'-hand', q=other.points;
    for(const [d,r] of ROOTS.entries()) {
      if (!other.supported[d]) continue;
      for(let j=0;j<3;j++) {
        const {point,t}=nearest(pad.center,q[r+j],q[r+j+1]);
        const delta=diff(pad.center,point);
        if (Math.abs(delta.z)<.035*Math.min(width,other.profile.width)) continue;
        const opposite=other.pads[d], axial=delta.clone().normalize().dot(opposite.normal);
        const face=j===2 && t>.94 ? 'tip' : axial>.44 ? 'pad' : axial<-.44 ? 'dorsal' : 'lateral';
        const candidate=collision(pad.center,point,.82*pad.radius + opposite.radius*[1.10,1,.77][j],
          {target,otherDigit:d,otherPhalanx:j,face,surfaceId:'digit-'+d+'-'+j,kind:'surface',local:[t],chart:[diff(q[r+j+1],q[r+j])]},opposite.radius*[1.10,1,.77][j]);
        if (candidate) out.push(candidate);
      }
    }
    if (other.basis) {
      // Triangulate from wrist to successive knuckles. Barycentric coordinates
      // stay on the same moving palm when either signer or camera translates.
      for (const [sector,r] of [5,9,13].entries()) {
        if (![0,r,r+4].every(i=>q[i] && !other.inferred[i] && other.depth[i])) continue;
        const a=q[0],u=diff(q[r],a),v=diff(q[r+4],a),normal=u.clone().cross(v);
        const det=normal.lengthSq(); if(det<1e-12) continue;
        normal.normalize();
        if(normal.dot(other.basis.normal)<0) normal.negate();
        const dorsal=diff(pad.center,a).dot(normal)>=0, face=dorsal ? 'dorsal' : 'palm';
        if (!dorsal) normal.negate();
        const patch={a:towards(a,normal,other.profile.palmDepth*.30),u,v,normal,uu:u.lengthSq(),vv:v.lengthSq(),uv:u.dot(v),det,
          id:'palm-'+sector+'-'+face,target};
        const hit=patchHit(pad,patch,width);
        if(hit) {
          const [b,g]=hit.local;
          out.push({...hit,face,kind:'palm',chartId:'palm-'+face,
            local:[(b*sector+g*(sector+1))/3,b+g],
            chart:[diff(q[17],q[5]),diff(q[9],q[0])]});
        }
      }
    }
  }
  const opposite=1-hand.side, elbow=body[13+opposite], wrist=body[15+opposite];
  if (elbow && wrist && hasBodyDepth(frame,13+opposite) && hasBodyDepth(frame,15+opposite)) {
    const {point,t}=nearest(pad.center,elbow,wrist), length=elbow.distanceTo(wrist);
    if (t>.04 && t<.98 && length>width && Math.abs(pad.center.z-point.z)>.035*width) {
      const radius=length*(.135-.055*t), shaft=direction(elbow,wrist);
      const reference=other?.basis?.radial ?? (body[11] && body[12] ? direction(body[11],body[12]) : null);
      const lateral=reference && perp(shaft,reference).normalize();
      const radial=perp(shaft,diff(pad.center,point)).normalize();
      const angular=lateral && lateral.lengthSq()>.5 ? signedAngle(lateral,radial,shaft) : null;
      const hit=collision(pad.center,point,pad.radius*.83+radius,
        {target:SIDES[opposite]+'-forearm',otherDigit:null,otherPhalanx:null,face:'forearm',surfaceId:'forearm',
          local:angular===null ? [t] : [t,angular],chart:[diff(wrist,elbow),shaft.clone().cross(radial).multiplyScalar(radius)],kind:'support'},radius);
      if(hit) out.push(hit);
    }
  }
  return out;
}

function hasBodyDepth(frame,index) {
  const has=(container,i)=>Number.isFinite(container?.[i]?.[2]) && frame.usable?.[i]!==false;
  return Boolean((has(frame.world?.pose,index) && [11,12].some(i=>has(frame.world?.pose,i))) ||
    (has(frame.native_xyz,index) && [11,12].some(i=>has(frame.native_xyz,i))));
}

function patchDepth(frame,target) {
  const ids={'cheek-right':[234,205,132],'cheek-left':[454,361,425],chin:[175,199,152],forehead:[10,67,297]};
  if (target==='chest') return [11,12,23,24].every(i=>hasBodyDepth(frame,i));
  return ids[target].every(i=>Number.isFinite(frame.native_xyz?.[33+i]?.[2])) &&
    [234,454,1].some(i=>Number.isFinite(frame.native_xyz?.[33+i]?.[2]));
}

function pick(candidates,held,width) {
  const valid=candidates.filter(c=>c && c.gap>=-.25*width &&
    c.gap <= width*(held?.target===c.target && held?.otherDigit===c.otherDigit ? .016 : .001));
  valid.sort((a,b)=>a.gap-b.gap);
  const best=valid[0];
  if (!best || !held) return best;
  // Keep a contacting phalanx identifiable under small geometric fluctuations.
  return valid.find(c=>c.target===held.target && c.surfaceId===held.surfaceId && c.gap<=best.gap+.035*width) ?? best;
}

function eventsFor(hands,positions,frame,active) {
  const patches=triangles(positions).filter(p=>patchDepth(frame,p.target));
  const next=new Map();
  function record(h,d,slot,c) {
    const key=h.side+'-'+d+'-'+slot, old=active.get(key);
    // A screen interpolation cannot establish or end a measured-clock event.
    if (frame.interpolated) {
      if (old) {h.events.push({...old,phase:'hold',slide:[0,0,0],sliding:false}); next.set(key,old);}
      return;
    }
    const same=old && c?.target===old.target && c?.otherDigit===old.otherDigit;
    if (old && !same) h.events.push({...old,phase:'release',pressure:0,gap:c?.target===old.target ? c.gap : null});
    if (!c) return;
    const n=c.normal.toArray(), width=h.profile.width;
    const pressure=clamp(.12-c.gap/(.15*width),.08,1);
    // Report motion *on* the contacted support, expressed in the current local
    // chart. A translating face/hand/forearm must not create a sliding trace.
    const shift=new Vector3();
    const chartId=c.chartId ?? c.surfaceId;
    if (same && chartId===old.chartId && old.local && c.local?.length===old.local.length && c.chart) {
      for (let i=0;i<c.local.length;i++) {
        let offset=c.local[i]-old.local[i];
        if(chartId==='forearm' && i===1) offset=Math.atan2(Math.sin(offset),Math.cos(offset));
        shift.addScaledVector(c.chart[i],offset);
      }
    }
    const distance=shift.length(), arcLength=(same ? old.arcLength : 0)+distance;
    const e={digit:d,phalanx:2,target:c.target,otherDigit:c.otherDigit,otherPhalanx:c.otherPhalanx,
      face:c.face,surfaceId:c.surfaceId,kind:c.kind,phase:same ? 'hold' : 'onset',gap:c.gap,pressure,
      normal:n,point:array(c.support),chartId,local:c.local ?? null,slide:array(shift),arcLength,
      sliding:same && distance>.008*width,estimated:true};
    next.set(key,e); h.events.push(e);
  }
  hands.forEach((h,side)=>{
    if (!h) return;
    const width=h.profile.width;
    for(let d=1;d<5;d++) {
      const key=side+'-0-pinch'+d;
      const candidates=pinchCandidates(h,d), best=candidates.reduce((a,b)=>!a || b.gap<a.gap ? b : a,null);
      const hit=pick(candidates,active.get(key),width);
      h.output.pinch.push(best ? {digit:d,gap:best.gap,kind:best.kind,thumbNormal:array(h.pads[0].normal),
        fingerNormal:array(h.pads[d].normal),status:hit ? 'estimated-contact' : best.gap>0 ? 'separated' : 'ambiguous'} : null);
      record(h,0,'pinch'+d,hit);
    }
    for(let d=0;d<5;d++) {
      const pad=h.pads[d], candidates=handContacts(h,hands[1-side],d,positions,frame);
      if (h.registered && h.supported[d] && pad)
        for(const patch of patches) candidates.push(patchHit(pad,patch,width));
      record(h,d,'external',pick(candidates,active.get(side+'-'+d+'-external'),width));
    }
  });
  // The batch contact clock is available even on a random seek. Reuse it for
  // its original surfaces; attach the more specific normal and contact chart.
  for (const h of hands) if(h && Array.isArray(h.archived?.contacts)) {
    const archive=h.archived;
    const canonical=['self','cheek-left','cheek-right','chin','chest'];
    const same=(e,f)=>e.digit===f.digit && e.target===f.target && e.otherDigit===f.otherDigit;
    const additional=h.events.filter(e=>!canonical.includes(e.target) && !archive.contacts.some(f=>same(e,f)));
    const events=archive.contacts.map(e=>{
      const geometry=h.events.find(f=>same(e,f));
      const candidates=e.target==='self' ? pinchCandidates(h,e.otherDigit) :
        [...handContacts(h,hands[1-h.side],e.digit,positions,frame),
          ...patches.filter(p=>p.target===e.target && h.pads[e.digit]).map(p=>patchHit(h.pads[e.digit],p,h.profile.width))];
      const nearest=candidates.filter(c=>c && c.target===e.target && c.otherDigit===e.otherDigit)
        .sort((a,b)=>Number(b.kind===e.kind)-Number(a.kind===e.kind) || a.gap-b.gap)[0];
      const inactive=e.phase==='release';
      return {phalanx:2,otherPhalanx:nearest?.otherPhalanx ?? null,face:nearest?.face ?? null,
        surfaceId:nearest?.surfaceId ?? null,point:array(nearest?.support),local:nearest?.local ?? null,
        slide:[0,0,0],sliding:false,arcLength:0,estimated:true,...geometry,...e,
        phase:frame.interpolated && !inactive ? 'hold' : e.phase,
        pressure:inactive ? 0 : archive.pressure?.[e.digit] ?? geometry?.pressure ?? 0,
        normal:array(nearest?.normal) ?? geometry?.normal ?? h.normals[e.digit],source:'package'};
    });
    h.events=[...events,...additional];
    h.output.pinch.forEach((record,d)=>{
      if (!record) return;
      const e=events.find(e=>e.phase!=='release' && e.target==='self' && e.otherDigit===d+1);
      record.status=e ? 'estimated-contact' : record.gap>0 ? 'separated' : 'ambiguous';
      if (e) record.gap=e.gap;
    });
  }
  // The other pad bears the reciprocal load when its distal surface is hit.
  for (const h of hands) if (h) for (const e of h.events) {
    if(e.phase==='release' || !(e.pressure>0) || !e.normal) continue;
    if(e.pressure>=h.pressure[e.digit]) {h.pressure[e.digit]=e.pressure;h.normals[e.digit]=e.normal;}
    if(e.target==='self' && e.pressure>=h.pressure[e.otherDigit]) {
      h.pressure[e.otherDigit]=e.pressure;h.normals[e.otherDigit]=e.normal.map(v=>-v);
    }
    const other=hands[1-h.side];
    if (!other || e.target!==SIDES[1-h.side]+'-hand' ||
      e.otherPhalanx!==2 || e.otherDigit==null) continue;
    if (e.pressure>other.pressure[e.otherDigit]) {
      other.pressure[e.otherDigit]=e.pressure;
      other.normals[e.otherDigit]=e.normal.map(v=>-v);
    }
  }
  return next;
}

function crossingOrders(hand,previous) {
  const out=[];
  for (let d=1;d<4;d++) for(let e=d+1;e<5;e++) {
    const pair=d+'-'+e;
    let crossing=null;
    for(let i=ROOTS[d];i<ROOTS[d]+3 && !crossing;i++) for(let j=ROOTS[e];j<ROOTS[e]+3;j++) {
      const [a,b,c,f]=[i,i+1,j,j+1].map(k=>hand.points[k]);
      if (!a || !b || !c || !f) continue;
      const u=diff(b,a),v=diff(f,c),w=diff(c,a),det=u.x*v.y-u.y*v.x;
      if (Math.abs(det)<1e-10) continue;
      const t=(w.x*v.y-w.y*v.x)/det, s=(w.x*u.y-w.y*u.x)/det;
      if (Math.min(t,s)<0 || Math.max(t,s)>1) continue;
      const dz=(a.z+u.z*t)-(c.z+v.z*s),width=hand.profile.width;
      const depth=[i,i+1,j,j+1].every(k=>hand.depth[k] && !hand.inferred[k]);
      const clear=depth && Math.abs(dz)>.045*width;
      const old=previous.get(pair);
      const front=clear ? (dz>0 ? d : e) : old ?? null;
      crossing={digits:[d,e],phalanxes:[i-ROOTS[d],j-ROOTS[e]],front,
        confidence:clear ? clamp(Math.abs(dz)/(.28*width)) : front===null ? 0 : .22,
        source:clear ? 'estimated-depth' : front===null ? 'ambiguous' : 'trajectory'};
      break;
    }
    if (crossing) out.push(crossing);
  }
  return out;
}

function separateLoadedPads(hand) {
  // Rotate the distal pair around its observed hinges. This cannot increase
  // bone length or draw two separated fingertips together. Keep the packaged
  // offline solution exact when it already supplies the joint centers.
  if (hand.output.solver!=='browser-causal') return;
  const width=hand.profile.width, strongest=Array(5).fill(null);
  for (const e of hand.events) {
    if(e.phase==='release' || !(e.gap<-.008*width)) continue;
    const load=(d,sign,share)=>{
      const distance=Math.min(.07*width,(-e.gap-.008*width)*share);
      if (!strongest[d] || distance>strongest[d].distance) strongest[d]={distance,sign,e};
    };
    load(e.digit,-1,e.target==='self' ? .55 : 1);
    if(e.target==='self')load(e.otherDigit,1,.45);
  }
  for (const [d,hit] of strongest.entries()) {
    if (!hit) continue;
    const r=ROOTS[d], tip=hand.points[r+3], goal=towards(tip,asPoint(hit.e.normal),hit.sign*hit.distance);
    for(const j of [r+2,r+1]) {
      const pivot=hand.points[j],a=direction(pivot,tip),b=direction(pivot,goal),axis=a.clone().cross(b);
      if (axis.lengthSq()<1e-12) continue;
      axis.normalize();
      const angle=Math.min(a.angleTo(b),.085);
      for(let k=j+1;k<=r+3;k++) hand.points[k].sub(pivot).applyAxisAngle(axis,angle).add(pivot);
    }
  }
  if(strongest.some(Boolean)) hand.output.points=hand.points.map(array);
}

function recover(hand,history,anchor,other,width,time) {
  const flags=Array(21).fill(false);
  if (!anchor || (other && anchor.distanceTo(other)<width*.75)) return flags;
  for(let k=history.length-1;k>=0;k--) {
    const prev=history[k],dt=time-prev.time;
    if(dt>100000) break;
    if(!prev.anchor || !prev.points[0] || prev.anchor.distanceTo(anchor)>.7*width) continue;
    const shift=hand.points[0] ? diff(hand.points[0],prev.points[0]) : diff(anchor,prev.anchor);
    if (other && xyDistance(towards(prev.points[0],shift,1),other)+.22*width <
      xyDistance(towards(prev.points[0],shift,1),anchor)) continue;
    for(let i=0;i<21;i++) if(!hand.points[i] && prev.points[i]) {
      hand.points[i]=prev.points[i].clone().add(shift);
      hand.quality[i]=.19*Math.max(.35,1-dt/150000); flags[i]=true;
    }
  }
  return flags;
}

function makeSide(obs,basis,profile,pre,frame,positions,side,history,order,time,swap) {
  const anchor=positions[15+side], other=positions[16-side];
  // Read any batch derivative as authoritative, including genuinely unavailable
  // joints. Never synthesize an interpolated source point into its raw slot.
  const measured=obs.points.map(p=>p?.clone() ?? null);
  let inferred;
  if(pre) {
    obs.points=pre.points.map(asPoint);
    inferred=pre.inferred?.slice() ?? Array(21).fill(false);
  } else inferred=recover(obs,history,anchor,other,profile.width,time);
  if (!obs.points.some(Boolean)) return null;
  const p=obs.points;
  basis=palm(p,side);
  const original=p.map(p=>p?.clone() ?? null);
  const opp=opposition(p,basis);
  const authored=frame.hand_pose_source==='manus-authored';
  if (!pre && !authored) {
    fitRoots(p,basis,profile,obs.quality,opp);
    for(const [d,r] of ROOTS.entries()) {
      const chain=p.slice(r,r+4), quality=obs.quality.slice(r,r+4);
      fingerPrior(chain,quality,d,basis,opp,profile);
      solveChain(chain,original.slice(r,r+4),profile.lengths[d],quality);
    }
    basis=palm(p,side);
  }
  const oppositionValue=pre?.opposition ?? opposition(p,basis);
  const roll=pre?.roll?.slice() ?? ROOTS.map((r,d)=>{
    if (!basis || ![r,r+1,r+2,r+3].every(i=>p[i])) return 0;
    const first=direction(p[r],p[r+1]), last=direction(p[r+2],p[r+3]);
    const hinge=first.clone().cross(last), across=first.clone().cross(basis.normal).normalize();
    const geometric=Math.atan2(hinge.dot(basis.normal),1+Math.abs(hinge.dot(across)))*[.18,.32,.27,.34,.40][d];
    return clamp(geometric+(d===0 ? oppositionValue*(side ? -.58 : .58) : 0),-.82,.82);
  });
  const pads=padGeometry(p,basis,profile);
  const supported=ROOTS.map((r,d)=>Boolean(frame.time_valid!==false && pads[d] && [0,1,2,3].every(j=>
    obs.depth[r+j] && !inferred[r+j] && obs.quality[r+j]>.19)));
  const registered=Boolean(anchor && hasBodyDepth(frame,15+side) && frame.time_valid!==false);
  const hand={side,points:p,inferred,depth:obs.depth,basis,profile,pads,supported,registered,archived:pre,
    pressure:Array(5).fill(0),normals:pads.map(p=>array(p?.normal)),events:[]};
  const controls=jointControls(p,basis,positions[13+side],side,profile);
  const crossings=crossingOrders(hand,order);
  const strong=obs.quality.filter(q=>q>.19);
  const confidence=obs.quality.reduce((sum,q)=>sum+q,0)/21;
  const {lengths,centers,...measurements}=profile;
  hand.output={...measurements,...pre,points:p.map(array),inferred,opposition:oppositionValue,roll,
    reassigned:pre?.reassigned ?? swap,controls,crossings,confidence,pointConfidence:obs.quality.slice(),
    sourceSide:SIDES[obs.sourceSide],supportedPoints:strong.length,opticalConfidence:ROOTS.map((_,d)=>({
      nail:obs.optics[d]?.[2] || 0,contour:obs.optics[d]?.[4] || 0})),
    pinch:[],solver:pre ? 'package-with-surface-estimates' : authored ? 'authored-landmarks' : 'browser-causal'};
  if(authored && frame.hand_dorsals?.[side]) hand.output.authoredDorsals=frame.hand_dorsals[side];
  hand.history={time,anchor:anchor?.clone(),points:measured};
  return hand;
}

/** One reconstructor per capture stream. reset() on source changes. All arrays
 * returned here are derived, in scene coordinates. Detector inputs keep their
 * original ownership, side labels and masks. Temporal support is bounded. */
export function createHandReconstructor() {
  let state;
  function reset() {
    state={samples:[[],[]],fixed:[null,null],history:[[],[]],order:[new Map(),new Map()],
      active:new Map(),stamp:null,time:null,index:null,frame:null,result:null};
  }
  reset();
  return {reset,update(frame,positions) {
    if (!frame || !positions) {reset(); return [null,null];}
    if (frame===state.frame) return state.result;
    const time=frame.timestamp_us,index=frame.frame_index ?? frame.index;
    const stamp=JSON.stringify([frame.segment_id,frame.width,frame.height,frame.sample_aspect_num,
      frame.sample_aspect_den,frame.roi,frame.source_id]);
    if (state.stamp!==stamp || !Number.isFinite(time) || frame.time_valid===false ||
      state.time!==null && (time<=state.time || time-state.time>250000 || index<state.index)) reset();
    const body=positions.map(p=>p?.isVector3 ? p : asPoint(p));
    const obs=[0,1].map(s=>observation(frame,body,s));
    const swap=obs.every((h,s)=>{
      const b=palm(h.points,s), own=body[15+s], other=body[16-s];
      if (!b || !own || !other) return false;
      const d=xyDistance(h.points[0],own), c=xyDistance(h.points[0],other);
      return c<.38*d && d>.9*b.width && c<.55*b.width;
    });
    if (swap) {
      obs.reverse();
      // The scene projector used source slots to register Z. Re-register each
      // side to its anatomical wrist when a bilateral identity error is clear.
      obs.forEach((h,s)=>h.points.forEach(p=>{if(p) p.z+=body[15+s].z-body[16-s].z;}));
    }
    const exactTime=Number.isFinite(time) && frame.time_valid!==false && !frame.interpolated;
    const bases=obs.map((h,s)=>palm(h.points,s));
    if (exactTime) obs.forEach((h,s)=>{
      if(state.fixed[s] && !frame.anthropometry?.hands?.[s]?.width) return;
      const sample=measure(h,bases[s]);
      if (sample) {state.samples[s].push(sample); if(state.samples[s].length>64)state.samples[s].shift();}
    });
    const pooled=state.samples.flat();
    const hands=obs.map((h,s)=>{
      const pre=frame.hand_motion?.[s];
      // An archived solver can lack a profile for an entire segment even
      // when this frame contains a measured palm. Fit that palm locally,
      // while an unsupported side stays absent in the archived sequence.
      if (Array.isArray(frame.hand_motion) && !pre && !bases[s]) return null;
      const external=pre || frame.anthropometry?.hands?.[s];
      const fallback=pooled.length ? pooled : bases.filter(Boolean).map(b=>({width:b.width}));
      const shape=state.fixed[s] && !external?.width ? state.fixed[s] : profile(state.samples[s],fallback,external);
      if (!shape) return null;
      if (!state.fixed[s] && shape.lengthSamples>=16 && !external?.width) state.fixed[s]=shape;
      return makeSide(h,bases[s],shape,pre,frame,body,s,state.history[s],state.order[s],time,swap);
    });
    const active=eventsFor(hands,body,frame,state.active);
    const result=hands.map((h,s)=>{
      if (!h) return null;
      separateLoadedPads(h);
      if(exactTime) {
        const hist=state.history[s]; hist.push(h.history);
        if(hist.length>4) hist.shift();
      }
      return {...h.output,contacts:h.events,pressure:h.pressure,padNormals:h.normals};
    });
    if(exactTime) {
      state.active=active;
      state.order=hands.map(h=>new Map(h?.output.crossings.filter(c=>c.front!==null).map(c=>[c.digits.join('-'),c.front]) ?? []));
    }
    Object.assign(state,{time,index,stamp,frame,result});
    return result;
  }};
}
