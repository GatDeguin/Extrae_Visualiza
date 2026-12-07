import {HAND_STARTS} from './h553-observations.js';

const ELBOWS = [13, 14], WRISTS = [15, 16];
const ZERO = [0, 0, 0, 0];
const clamp = (value, min, max) => Math.max(min, Math.min(max, value));
const mix = (a, b, fraction) => a + (b - a) * fraction;
function ramp(value, min, max) {
  const x = clamp((value - min) / (max - min), 0, 1);
  return x*x*(3 - 2*x);
}
const projectedDistance = (a,b) => Math.hypot(a.x-b.x,a.y-b.y);

function chestSupport(points) {
  const [left, right] = [points[11], points[12]];
  if (!left || !right) return null;
  const span = left.distanceTo(right), projected = projectedDistance(left,right);
  if (span < .002 || projected < .18*span) return null;
  const [lHip,rHip] = [points[23],points[24]];
  const x = (left.x+right.x)/2, y = (left.y+right.y)/2, z = (left.z+right.z)/2;
  const hasHips = lHip && rHip && y-(lHip.y+rHip.y)/2 > .42*span;
  const hipX = hasHips ? (lHip.x+rHip.x)/2 : x;
  const hipZ = hasHips ? (lHip.z+rHip.z)/2 : z;
  const trunk = hasHips ? y-(lHip.y+rHip.y)/2 : .92*span;
  const hipWidth = hasHips ? clamp(projectedDistance(lHip,rHip)*.58, .30*projected,.53*projected) : .43*projected;
  const slope = clamp((right.z-left.z)/(right.x-left.x || 1e-8),-.70,.70);
  return {span, frontGap(px,py,pz,radius) {
    const level = (y-py)/trunk;
    const coverage = ramp(level,-.07,.06)*(1-ramp(level,.93,1.06));
    if (!coverage) return null;
    const t = clamp(level,0,1);
    const center = mix(x,hipX,t), radiusX = mix(.51*projected,hipWidth,t);
    const across = Math.abs(px-center)/(radiusX+radius);
    const edge = 1-ramp(across,.83,1.04);
    if (coverage*edge<.05) return null;
    const depth = span * (.164 + .063*Math.sin(Math.PI*t));
    const surface = mix(z,hipZ,t) + (px-center)*slope
      + depth*Math.sqrt(Math.max(0,1-across*across)) + .86*radius;
    return (surface-pz)*coverage*edge;
  }};
}

function armParts(points, side, span, motion, support, status) {
  const start = HAND_STARTS[side], elbow = points[ELBOWS[side]];
  // A pure rest pose draws with the fitted arm. Its invented surface must not change that fit.
  const hand = status==='neutral' ? null : points[start];
  const wrist = hand ?? points[WRISTS[side]], knuckleA = hand && points[start+5], knuckleB = hand && points[start+17];
  const palm = knuckleA && knuckleB && knuckleA.distanceTo(knuckleB);
  const width = clamp(motion?.width || palm || .24*span,.13*span,.40*span);
  const wristSupported = !hand || support?.[0]!==false;
  const segments = [];
  function add(a,b,ta,tb,radius,supported) {
    if (a && b) segments.push({a,b,ta,tb,radius,supported,
      left:Math.min(a.x,b.x)-radius,right:Math.max(a.x,b.x)+radius,
      bottom:Math.min(a.y,b.y)-radius,top:Math.max(a.y,b.y)+radius});
  }
  if (elbow && wrist) {
    const half = elbow.clone().lerp(wrist,.5);
    add(elbow,half,0,.5,.080*span,wristSupported);
    add(half,wrist,.5,1,.062*span,wristSupported);
  }
  if (hand) {
    for (const index of [5,9,17]) add(wrist,points[start+index],1,1,.142*width,
      wristSupported && support?.[index]!==false);
    for (let root=1; root<21; root+=4) {
      for (let joint=0; joint<3; joint++) {
        const index=root+joint;
        add(points[start+index],points[start+index+1],1,1,width*(.091-.012*joint),
          support?.[index]!==false && support?.[index+1]!==false);
      }
    }
  }
  return {segments,wrist,held:status==='held' && Boolean(points[start])};
}

function torsoConstraints(chest, arms) {
  const rows = [[],[]];
  for (const [side,arm] of arms.entries()) {
    for (const {a,b,ta,tb,radius} of arm.segments) {
      for (const t of [0,.5,1]) {
        const gap = chest.frontGap(mix(a.x,b.x,t),mix(a.y,b.y,t),mix(a.z,b.z,t),radius);
        if (gap!==null && gap>-.035*chest.span) rows[side].push([mix(ta,tb,t),gap]);
      }
    }
  }
  return rows;
}

function opposingConstraints(left, right, previousOrder) {
  const rows = [];
  let front = previousOrder;
  let best = 0;
  for (const a of left.segments) for (const b of right.segments) {
    if (a.left>b.right || b.left>a.right || a.bottom>b.top || b.bottom>a.top) continue;
    const ux=a.b.x-a.a.x, uy=a.b.y-a.a.y, vx=b.b.x-b.a.x, vy=b.b.y-b.a.y;
    const x=b.a.x-a.a.x,y=b.a.y-a.a.y,cross=ux*vy-uy*vx;
    const u2=ux*ux+uy*uy, v2=vx*vx+vy*vy, radius=a.radius+b.radius;
    const observed=a.supported && b.supported;
    const estimatedSide=a.supported===b.supported ? null : (a.supported ? 1 : 0);
    function sample(s,t) {
      const dx=s*ux-t*vx-x, dy=s*uy-t*vy-y;
      const needed=radius*radius-dx*dx-dy*dy;
      if (needed<=0) return;
      const gap=Math.sqrt(needed), dz=mix(a.a.z,a.b.z,s)-mix(b.a.z,b.b.z,t);
      const score=Math.min(Math.abs(dz),gap);
      if (observed && !previousOrder && Math.abs(dz)<gap*1.45 && score>best) {
        best=score;
        front=Math.sign(dz);
      }
      rows.push({a:mix(a.ta,a.tb,s),b:mix(b.ta,b.tb,t),gap,dz,observed,estimatedSide});
    }
    if (Math.abs(cross)>1e-10) {
      const s=(x*vy-y*vx)/cross,t=(x*uy-y*ux)/cross;
      if (s>0 && s<1 && t>0 && t<1) sample(s,t);
    }
    if (v2>1e-10) {
      sample(0,clamp((-x*vx-y*vy)/v2,0,1));
      sample(1,clamp(((ux-x)*vx+(uy-y)*vy)/v2,0,1));
    }
    if (u2>1e-10) {
      sample(clamp((x*ux+y*uy)/u2,0,1),0);
      sample(clamp(((x+vx)*ux+(y+vy)*uy)/u2,0,1),1);
    }
    if (u2>1e-10 && v2>1e-10 && cross*cross<.01*u2*v2) {
      // Nearly parallel rails can swap depth between their endpoints.
      const first=(x*ux+y*uy)/u2,last=first+(vx*ux+vy*uy)/u2;
      const lo=Math.max(0,Math.min(first,last)),hi=Math.min(1,Math.max(first,last));
      if (lo<hi) {
        const fraction=s=>clamp(((s*ux-x)*vx+(s*uy-y)*vy)/v2,0,1);
        const difference=s=>mix(a.a.z,a.b.z,s)-mix(b.a.z,b.b.z,fraction(s));
        const near=difference(lo),far=difference(hi);
        if (near*far<0) {
          const s=mix(lo,hi,near/(near-far));
          sample(s,fraction(s));
        }
      }
    }
    if (u2<=1e-10 && v2<=1e-10) sample(0,0);
  }
  front ||= Math.sign((left.wrist?.z ?? 0)-(right.wrist?.z ?? 0)) || 1;
  const witness=rows.find(row=>row.observed);
  const observedOrder=Math.sign(witness?.dz ?? 0);
  if (observedOrder && rows.every(row=>!row.observed || observedOrder*row.dz>=row.gap)) front=observedOrder;
  // A clearly separated pair keeps its own ordering, even while another
  // finger or the opposite forearm imposes a constraint in the same pose.
  for (const row of rows) {
    const useDepth = row.estimatedSide!==null ? row.dz!==0 : Math.abs(row.dz)>=row.gap*.82;
    row.order = useDepth ? Math.sign(row.dz) : front;
  }
  return {rows,front:witness ? front : 0};
}

function advance(offsets, side, fraction, amount, bounds, increase) {
  if (amount <= 1e-9) return 0;
  const index=2*side, u=1-fraction, v=fraction;
  const a=Math.max(0,increase ? bounds[index]-offsets[index] : offsets[index]-bounds[index]);
  const b=Math.max(0,increase ? bounds[index+1]-offsets[index+1] : offsets[index+1]-bounds[index+1]);
  const rate=amount/(u*u+v*v);
  let da=Math.min(a,u*rate), db=Math.min(b,v*rate);
  const residual=amount-u*da-v*db;
  if (residual>1e-9) {
    if (u>1e-5 && da<a) da=Math.min(a,da+residual/u);
    else if (v>1e-5 && db<b) db=Math.min(b,db+residual/v);
  }
  const sign=increase?1:-1;
  offsets[index]+=sign*da;
  offsets[index+1]+=sign*db;
  return u*da+v*db;
}

function leftMinusRight(row, offsets) {
  return row.dz+mix(offsets[0],offsets[1],row.a)-mix(offsets[2],offsets[3],row.b);
}

function safeCrossingScale(rows, offsets, span) {
  const tolerance=.002*span;
  for (const scale of [1,.75,.5,.25,0]) {
    const uncertainBefore=[0,0], uncertainAfter=[0,0];
    const safe=rows.every(row=>{
      const delta=mix(offsets[0],offsets[1],row.a)-mix(offsets[2],offsets[3],row.b);
      const before=Math.max(0,row.gap-Math.abs(row.dz));
      const after=Math.max(0,row.gap-Math.abs(row.dz+delta*scale));
      if (row.estimatedSide===null) return after<=before+tolerance;
      const side=row.estimatedSide;
      // A rigid estimated hand can overlap several rails on opposite sides.
      // Constrain its worst penetration without requiring every speculative pair to clear at once.
      uncertainBefore[side]=Math.max(uncertainBefore[side],before);
      uncertainAfter[side]=Math.max(uncertainAfter[side],after);
      return true;
    });
    if (safe && uncertainAfter.every((overlap,side)=>overlap<=uncertainBefore[side]+tolerance)) return scale;
  }
  return 0;
}

function safeTorsoScale(rows, elbow, wrist) {
  let scale=1;
  for (const [t,gap] of rows) {
    const depth=mix(elbow,wrist,t), limit=Math.min(0,gap);
    if (depth<limit) scale=Math.min(scale,limit/depth);
  }
  return scale;
}

function lengthLimit(a,b,change,span) {
  if (!a || !b || Math.abs(change)<1e-9) return 1;
  const dx=b.x-a.x,dy=b.y-a.y,dz=b.z-a.z;
  const plane=dx*dx+dy*dy,length=Math.sqrt(plane+dz*dz);
  const tolerance=.05*span;
  const outer=Math.sqrt((length+tolerance)**2-plane);
  const inner=Math.sqrt(Math.max(0,Math.max(0,length-tolerance)**2-plane));
  const lower=dz>0 && inner>0 ? inner : -outer;
  const upper=dz<0 && inner>0 ? -inner : outer;
  return clamp((change>0 ? upper-dz : dz-lower)/Math.abs(change),0,1);
}

function solve(frame, points, motion, support, tracking, oldOffsets, priorOrder, previousOffsets, elapsed, faceClearance) {
  const chest=chestSupport(points);
  if (!chest) return null;
  const {span}=chest;
  const arms=[0,1].map(side=>armParts(points,side,span,motion?.[side],support?.[side],tracking?.[side]));
  const body=torsoConstraints(chest,arms);
  const face=faceClearance?.(frame,points,arms,span);
  if (face) for (const [side,rows] of face.entries()) body[side].push(...rows);
  const {rows,front}=opposingConstraints(...arms,priorOrder);
  const upper=[.17*span,.22*span,.17*span,.22*span];
  const floor=[-.09*span,-.13*span,-.09*span,-.13*span];
  const offsets=oldOffsets.map((value,i)=>clamp(value,floor[i],upper[i]));
  for (const [side,constraints] of body.entries()) {
    for (const [t,gap] of constraints) {
      advance(offsets,side,t,gap-mix(offsets[2*side],offsets[2*side+1],t),upper,true);
    }
    if (constraints.length) {
      floor[2*side]=offsets[2*side];
      floor[2*side+1]=offsets[2*side+1];
    }
  }
  for (let pass=0;pass<3;pass++) {
    for (const row of rows) {
      const need=row.gap-row.order*leftMinusRight(row,offsets);
      if (need<=1e-9) continue;
      const ahead=row.order===1 ? 0 : 1, behind=1-ahead;
      const near=ahead===0 ? row.a : row.b, far=ahead===0 ? row.b : row.a;
      if (row.estimatedSide!==null) {
        // Protect a supported rail from displacements demanded by estimated geometry.
        const estimateAhead=row.estimatedSide===ahead;
        advance(offsets,row.estimatedSide,estimateAhead ? near : far,need,
          estimateAhead ? upper : floor,estimateAhead);
        continue;
      }
      const pushed=advance(offsets,ahead,near,.56*need,upper,true);
      const pulled=advance(offsets,behind,far,need-pushed,floor,false);
      advance(offsets,ahead,near,need-pushed-pulled,upper,true);
    }
  }
  for (const [side,arm] of arms.entries()) {
    const index=2*side, elbow=points[ELBOWS[side]];
    if (previousOffsets) {
      const change=Math.max(Math.abs(offsets[index]-previousOffsets[index]),
        Math.abs(offsets[index+1]-previousOffsets[index+1]));
      const travel=span*(.006+1.14*elapsed);
      const fraction=change>travel ? travel/change : 1;
      offsets[index]=mix(previousOffsets[index],offsets[index],fraction);
      offsets[index+1]=mix(previousOffsets[index+1],offsets[index+1],fraction);
    }
    const scale=Math.min(safeTorsoScale(body[side],offsets[index],offsets[index+1]),
      lengthLimit(points[11+side],elbow,offsets[index],span),
      lengthLimit(elbow,arm.wrist,offsets[index+1]-offsets[index],span));
    const useScale=Math.max(Math.abs(offsets[index]),Math.abs(offsets[index+1]))*scale<.004*span ? 0 : scale;
    offsets[index]*=useScale;
    offsets[index+1]*=useScale;
  }
  const scale=safeCrossingScale(rows,offsets,span);
  return {offsets:scale===1 ? offsets : offsets.map(value=>scale*value),front};
}

/** Render-only clearance. Original XY, masks and the rigid hand shape are retained. */
export function createSigningContact(faceClearance) {
  let previous;
  return {
    reset() { previous=undefined; },
    update(frame, points, motion, support, tracking) {
      const time=frame?.timestamp_us, slot=frame?.index??frame?.frame_index;
      const dt=time-(previous?.time??time), step=slot-previous?.slot;
      const sequential=frame?.playbackOnly && frame.time_valid!==false && dt>0 && dt<=135_000 && frame.segment_id===previous?.segment
        && step>=0 && step<=8;
      const residual=sequential ? previous.offsets.map(v=>v*Math.exp(-dt/74_000)) : ZERO;
      const repeated=previous && (frame===previous.frame ||
        dt===0 && slot===previous.slot && frame.segment_id===previous.segment && frame.xy && frame.xy===previous.frame.xy);
      const fit=repeated ? previous : solve(frame,points,motion,support,tracking,residual,sequential?previous.front:0,
        sequential?previous.offsets:null,dt/1e6,faceClearance);
      previous=fit && Number.isFinite(time) && frame.time_valid!==false
        ? {...fit,frame,time,slot,segment:frame.segment_id} : undefined;
      if (!fit) return {positions:points,offsets:ZERO};
      const {offsets}=fit;
      let positions=points;
      for (let side=0;side<2;side++) {
        const [elbow,wrist]=[offsets[2*side],offsets[2*side+1]], start=HAND_STARTS[side];
        function translate(index, depth) {
          const point=points[index];
          if (!point || Math.abs(depth)<1e-7) return;
          if (positions===points) positions=points.slice();
          positions[index]=point.clone();
          positions[index].z+=depth;
        }
        translate(ELBOWS[side],elbow);
        translate(WRISTS[side],wrist);
        for(let i=start;i<start+21;i++) translate(i,wrist);
      }
      return {positions,offsets};
    },
  };
}
