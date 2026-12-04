const slots = 553;
const regions = [
  ['poseLandmarks', 0, 33], ['faceLandmarks', 33, 478],
  ['leftHandLandmarks', 511, 21], ['rightHandLandmarks', 532, 21],
];

function frameFromPoints(native, width, height, time, index, world, usable) {
  return {index, frame_index: index, timestamp_us: Math.round(time * 1e6), width, height,
    native_xyz: native, xy: native.map(p => p && p.slice(0, 2)), usable, world};
}

export function detectedFrame(result, width, height, time, index) {
  const native = Array(slots).fill(null);
  const usable = Array(slots).fill(false);
  const xyz = p => [p.x, p.y, p.z];
  for (const [name, offset, count] of regions) {
    (result[name]?.[0] || []).slice(0, count).forEach((p, i) => {
      if (!xyz(p).every(Number.isFinite)) return;
      native[offset + i] = xyz(p);
      usable[offset + i] = name !== 'poseLandmarks' || (p.visibility ?? 1) >= .5;
    });
  }
  const world = name => (result[name]?.[0] || []).map(xyz);
  return frameFromPoints(native, width, height, time, index, {
    pose: world('poseWorldLandmarks'), hands: [world('leftHandWorldLandmarks'), world('rightHandWorldLandmarks')],
  }, usable);
}

export const demoDuration = 6;
export function demoFrame(canonical, time) {
  const phase = 2 * Math.PI * time / demoDuration;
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
    const wrist = [.5+sign*(.164+.035*swing), .574-.084*swing, -.19];
    native[11+side] = [.5+sign*.164,.448,0];
    native[13+side] = [.5+sign*.203,.699-.035*swing,-.07];
    native[15+side] = wrist;
    native[23+side] = [.5+sign*.113,.926,.018];
    const hand = [wrist];
    const rotation = sign*(.22-.54*swing);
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
    hand.forEach((p,i) => native[start+i] = p);
    [20,8,4].forEach((id,i) => native[17+2*i+side] = hand[id]);
  }
  const local = (p, origin) => p && [(p[0]-origin[0])*aspect,p[1]-origin[1],(p[2]-origin[2])*aspect];
  const pose = native.slice(0,33).map(p => local(p,[.5,.926,.018]));
  const hands = [511,532].map(k => native.slice(k,k+21).map(p => local(p,native[k])));
  return frameFromPoints(native,640,480,time,Math.floor(time*15),{pose,hands},native.map(Boolean));
}

// Covariance of the observed positions in the image plane, in squared image-height units.
export function regionTensor(frame, ids) {
  const points = ids.filter(i => frame.usable[i]).map(i => [frame.xy[i][0]*frame.width/frame.height,frame.xy[i][1]]);
  if (points.length < 2) return {count: points.length, covariance: null};
  const mean = [0,0];
  for (const p of points) { mean[0]+=p[0]/points.length; mean[1]+=p[1]/points.length; }
  let xx=0, xy=0, yy=0;
  for (const p of points) { const x=p[0]-mean[0], y=p[1]-mean[1]; xx+=x*x; xy+=x*y; yy+=y*y; }
  const n=points.length;
  return {count:n,covariance:[[xx/n,xy/n],[xy/n,yy/n]]};
}

export function relationsFor(frame, edges) {
  const aspect = frame.width/frame.height;
  return edges.flatMap(({kind,source,target}) => {
    if (!frame.usable[source] || !frame.usable[target]) return [];
    const a=frame.xy[source], b=frame.xy[target];
    return [{kind,source,target,value:Math.hypot((a[0]-b[0])*aspect,a[1]-b[1])}];
  });
}

