const slots = 553;
const regions = [
  ['poseLandmarks', 0, 33], ['faceLandmarks', 33, 478, 468],
  ['leftHandLandmarks', 511, 21], ['rightHandLandmarks', 532, 21],
];

// Visibility gates display, while in-frame coordinates retain their raw mask.
export function poseVisible(visibility) {
  return !Number.isFinite(visibility) || visibility >= .5;
}

function landmarks(result, name, count, alternateCount) {
  const groups=result[name];
  if (groups==null || (Array.isArray(groups) && groups.length===0)) return [];
  const points=groups[0];
  if (!Array.isArray(groups) || groups.length!==1 || !Array.isArray(points) ||
      (points.length!==0 && points.length!==count && points.length!==alternateCount))
    throw Error(`MediaPipe devolvió un bloque incompatible para ${name}.`);
  return points;
}

function frameFromPoints(native, width, height, time, index, world, usable) {
  return {index, frame_index: index, timestamp_us: Math.round(time * 1e6), width, height,
    native_xyz: native, xy: native.map(p => p && p.slice(0, 2)), usable, world};
}

export function detectedFrame(result, width, height, time, index) {
  const native = Array(slots).fill(null);
  const usable = Array(slots).fill(false);
  const pointUsable = Array(slots).fill(false);
  const finite = value => Number.isFinite(value) ? value : null;
  const xyz = p => [finite(p?.x), finite(p?.y), finite(p?.z)];
  const within = value => value !== null && value >= 0 && value <= 1;
  for (const [name, offset, count, alternateCount] of regions) {
    landmarks(result,name,count,alternateCount).forEach((p, i) => {
      const coordinates = xyz(p);
      if (coordinates.every(value => value === null)) return;
      const slot = offset + i;
      native[slot] = coordinates;
      pointUsable[slot] = coordinates.slice(0, 2).every(within);
      usable[slot] = pointUsable[slot] && (name !== 'poseLandmarks' || poseVisible(p?.visibility));
    });
  }
  const world = (name,count) => landmarks(result,name,count).map(xyz);
  const frame=frameFromPoints(native, width, height, time, index, {
    pose: world('poseWorldLandmarks',33), hands: [world('leftHandWorldLandmarks',21), world('rightHandWorldLandmarks',21)],
  }, usable);
  frame.xy = native.map((p, slot) => pointUsable[slot] ? p.slice(0, 2) : null);
  frame.point_usable = pointUsable;
  frame.native_valid = native.map(p => p?.map(value => value !== null) ?? [false, false, false]);
  const pose = result.poseLandmarks?.[0] ?? [];
  frame.pose_visibility = Array.from({length:33}, (_, i) => finite(pose[i]?.visibility));
  frame.pose_presence = Array.from({length:33}, (_, i) => finite(pose[i]?.presence));
  frame.face_expression=Object.fromEntries((result.faceBlendshapes?.[0]?.categories || [])
    .filter(c=>c.categoryName && Number.isFinite(c.score)).map(c=>[c.categoryName,c.score]));
  return frame;
}

export const demoDuration = 6;
export function demoFrame(canonical, time, poseLibrary, exercise='sequence') {
  const phase = 2 * Math.PI * time / demoDuration;
  const dorsals=[];
  const native = Array(slots).fill(null);
  const aspect = 4 / 3;
  const head = canonical.map(([x,y,z]) => [.5 + x*.015/aspect, .234-y*.015, -z*.016]);
  for (const [inner, outer] of [[133,33],[362,263]]) {
    const eye = head[inner].map((v,i) => (v + head[outer][i]) / 2);
    eye[2] -= .003;
    head.push(eye, ...[[1,0],[0,-1],[-1,0],[0,1]].map(([x,y]) => [eye[0]+x*.006, eye[1]+y*.008, eye[2]]));
  }
  head.forEach((p,i) => native[33+i] = p);
  [1,362,473,263,133,468,33,454,234,291,61].forEach((id,i) => native[i] = [...head[id]]);
  for (let side=0; side<2; side++) {
    const sign = side===0 ? 1 : -1;
    const swing = (1-Math.cos(phase+side*.44))*.5;
    const wristStudy=exercise==='wrist';
    const wrist = wristStudy ? [.5+sign*.172,.532,-.11] : [.5+sign*(.164+.035*swing), .574-.084*swing, -.19];
    native[11+side] = [.5+sign*.164,.448,0];
    native[13+side] = wristStudy ? [.5+sign*.183,.731,-.074] : [.5+sign*.203,.699-.035*swing,-.07];
    native[15+side] = wrist;
    native[23+side] = [.5+sign*.113,.926,.018];
    const hand = [wrist];
    const rotation = sign*(wristStudy ? .19*Math.cos(phase) : .22-.54*swing);
    const place = (x,y,z) => [wrist[0]+sign*(x*Math.cos(rotation)-y*Math.sin(rotation))/aspect,
      wrist[1]+x*Math.sin(rotation)+y*Math.cos(rotation), wrist[2]+z/aspect];
    for (const [x,y,z] of [[-.021,-.021,-.004],[-.043,-.039,-.009],[-.057,-.052,-.014],[-.068,-.064,-.020]]) {
      hand.push(place(x+swing*(-x)*.36,y-.009*swing,z-.023*swing));
    }
    for (const [digit, length] of [.067,.077,.070,.053].entries()) {
      let x = [-.025,-.006,.013,.031][digit], y = [-.07,-.076,-.071,-.06][digit], z = 0;
      hand.push(place(x,y,z));
      for (const [joint, ratio] of [.44,.32,.24].entries()) {
        const flexion = (.08+.11*joint) + swing*(.62+.35*joint);
        x += (digit-1.35)*length*ratio*(.14-.08*swing);
        y -= length*ratio*Math.cos(flexion);
        z -= length*ratio*Math.sin(flexion);
        hand.push(place(x,y,z));
      }
    }
    const start = side === 0 ? 511 : 532;
    if(poseLibrary){
      const turn=sign*(wristStudy ? .26+.78*Math.sin(phase) : .18+.50*Math.sin(phase));
      const flex=wristStudy ? .18+.62*Math.sin(phase) : 0;
      const ct=Math.cos(turn),st=Math.sin(turn),cf=Math.cos(flex),sf=Math.sin(flex);
      const cr=Math.cos(rotation),sr=Math.sin(rotation);
      // Positions and nail normals undergo the same rigid wrist rotation.
      const orient=v=>{
        const x=v.x*ct+v.z*st,rolledZ=v.z*ct-v.x*st;
        const y=v.y*cf-rolledZ*sf,z=v.y*sf+rolledZ*cf;
        return [x*cr+y*sr,-x*sr+y*cr,z];
      };
      const posed=poseLibrary(side,time/demoDuration,exercise);
      dorsals[side]=posed.dorsals.map(orient);
      for(let i=0;i<21;i++){
        const [x,y,z]=orient(posed[i]);
        hand[i]=[wrist[0]+.82*x/aspect,wrist[1]-.82*y,wrist[2]-.82*z/aspect];
      }
    }
    hand.forEach((p,i) => native[start+i] = p);
    [20,8,4].forEach((id,i) => native[17+2*i+side] = hand[id]);
  }
  if(exercise==='stance'){
    const transfer=.026*Math.sin(phase);
    for(const p of new Set(native.filter(Boolean)))p[0]+=transfer;
    for(const s of [0,1]){
      const sign=s===0?1:-1,lift=Math.max(0,sign*Math.sin(phase));
      native[25+s]=[.5+sign*.103+transfer*.4,1.31-.021*lift,-.03-.055*lift];
      native[27+s]=[.5+sign*.126,1.69-.045*lift,.014];
      native[29+s]=[.5+sign*.127,1.735-.055*lift,.042];
      native[31+s]=[.5+sign*.144,1.752,-.112];
    }
    for(const p of new Set(native.filter(Boolean))){p[0]=.5+(p[0]-.5)*.53;p[1]=.025+p[1]*.53;p[2]*=.53;}
  }
  const local = (p, origin) => p && [(p[0]-origin[0])*aspect,p[1]-origin[1],(p[2]-origin[2])*aspect];
  const hip=native[23].map((v,i)=>(v+native[24][i])/2);
  const pose = native.slice(0,33).map(p => local(p,hip));
  const hands = [511,532].map(k => native.slice(k,k+21).map(p => local(p,native[k])));
  const f=frameFromPoints(native,640,480,time,Math.floor(time*15),{pose,hands},native.map(Boolean));
  if(poseLibrary){f.hand_pose_source='manus-authored';f.hand_dorsals=dorsals;}
  return f;
}

function displayedAspect(frame) {
  return frame.width / frame.height * ((frame.sample_aspect_num ?? 1) / (frame.sample_aspect_den ?? 1));
}

// Covariance in the aspect-corrected image plane, in squared image-height units.
export function regionTensor(frame, ids) {
  const aspect = displayedAspect(frame);
  const points = ids.filter(i => frame.usable[i]).map(i => [frame.xy[i][0]*aspect,frame.xy[i][1]]);
  if (points.length < 2) return {count: points.length, covariance: null};
  const mean = [0,0];
  for (const p of points) { mean[0]+=p[0]/points.length; mean[1]+=p[1]/points.length; }
  let xx=0, xy=0, yy=0;
  for (const p of points) { const x=p[0]-mean[0], y=p[1]-mean[1]; xx+=x*x; xy+=x*y; yy+=y*y; }
  const n=points.length;
  return {count:n,covariance:[[xx/n,xy/n],[xy/n,yy/n]]};
}

export function relationsFor(frame, edges) {
  const aspect = displayedAspect(frame);
  return edges.flatMap(({kind,source,target}) => {
    if (!frame.usable[source] || !frame.usable[target]) return [];
    const a=frame.xy[source], b=frame.xy[target];
    return [{kind,source,target,value:Math.hypot((a[0]-b[0])*aspect,a[1]-b[1])}];
  });
}

