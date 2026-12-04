import {MathUtils, Vector3} from './vendor/three/three.module.min.js';

const {clamp, lerp, smoothstep}=MathUtils;
const sides = [
  {cheek:[425,411,427,266,371], fold:[436,426,391], alar:327, corner:291,
    medial:336, lateral:300, lid:386, foreheadInner:[9,337,285], foreheadOuter:[299,333,298]},
  {cheek:[205,187,207,36,142], fold:[216,206,165], alar:98, corner:61,
    medial:107, lateral:70, lid:159, foreheadInner:[9,108,55], foreheadOuter:[69,104,68]},
];
const upperLip = [37,0,267,39,269], lowerLip = [84,17,314,181,405];

export function headEnvelope(face, frame, width, fallbackHeight, poseEars=[]) {
  const temples=face[454].clone().lerp(face[234],.5);
  const crown=face[10], noseBase=face[2];
  const height=noseBase ? clamp(crown.clone().sub(noseBase).dot(frame.y)*1.62,width*.92,width*1.61) : fallbackHeight;
  const center=crown.clone().addScaledVector(frame.y,-height*.50);
  center.addScaledVector(frame.x,temples.clone().sub(center).dot(frame.x));
  const ears=[face[454],face[234]].map((temple,i)=>{
    const sign=i===0 ? 1 : -1;
    const base=temple.clone().addScaledVector(frame.z,-width*.155)
      .addScaledVector(frame.x,sign*width*.013).addScaledVector(frame.y,-height*.015);
    const ear=poseEars[i];
    if (!ear) return base;
    const offset=ear.clone().sub(base);
    return base.addScaledVector(frame.z,clamp(offset.dot(frame.z),-width*.14,width*.14)*.40)
      .addScaledVector(frame.y,clamp(offset.dot(frame.y),-height*.07,height*.07)*.35);
  });
  const earCenter=ears[0].clone().lerp(ears[1],.5);
  const bridge=face[168] || face[1];
  const profile=bridge ? clamp(bridge.clone().sub(earCenter).dot(frame.z)/width,.22,.78) : .45;
  const radii=new Vector3(width*.518,height*.574,width*(.56+.064*smoothstep(profile,.24,.72)));
  const scalpCenter=center.addScaledVector(frame.z,-width*(.425+.035*smoothstep(profile,.24,.72)))
    .addScaledVector(frame.y,height*.065);
  return {scalpCenter,radii,ears,height,skullBase:earCenter.clone().addScaledVector(frame.y,-height*.074)};
}

// Retain all facial observations for inspection. Only the shaded mesh receives
// soft tissue corrections, driven independently by jaw, lips and both brows.
export function facialTissue(observed, frame, width, expression=null) {
  if (!frame || !(width>1e-5)) return {face:observed};
  const face=observed.slice(), nose=face[2], chin=face[152];
  function move(i, axis, amount) {
    if (face[i] && amount) face[i]=face[i].clone().addScaledVector(axis,amount*width);
  }
  const vertical=(a,b)=>a && b ? a.clone().sub(b).dot(frame.y)/width : 0;
  const depth=(a,b)=>a && b ? a.clone().sub(b).dot(frame.z)/width : 0;
  const signal=(name,estimate)=>Number.isFinite(expression?.[name]) ? clamp(expression[name],0,1) : estimate;
  const separation=vertical(nose,chin);
  const lipGap=vertical(face[13],face[14]);
  const jaw=signal('jawOpen',.58*smoothstep(separation,.49,.68)+.42*smoothstep(lipGap,.016,.17));
  const hinge=face[454] && face[234] && face[454].clone().lerp(face[234],.5).addScaledVector(frame.z,-.12*width);
  // The captured chin supplies translation in the image plane. The condylar
  // hinge supplies a small bounded depth correction to the inferior mandible.
  if (hinge && chin) {
    const angle=-.024*jaw, protraction=signal('jawForward',jaw*.30);
    for (let i=0;i<468;i++) {
      if (!observed[i] || !nose) continue;
      const below=vertical(nose,observed[i]);
      if (below<=.17) continue;
      const w=smoothstep(below,.17,.50);
      const v=observed[i].clone().sub(hinge);
      const advance=clamp(v.clone().applyAxisAngle(frame.x,angle).sub(v).dot(frame.z)/width + .014*protraction,-.020,.024)*w;
      move(i,frame.z,advance);
    }
  }
  const lipWidth=face[61] && face[291] ? face[61].distanceTo(face[291])/width : .37;
  const pucker=signal('mouthPucker',clamp((.37-lipWidth)*2.8 + 1.6*depth(face[0],face[61]),0,1));
  for(const i of [...upperLip,...lowerLip]) move(i,frame.z,.012*pucker);
  for(const [side,s] of sides.entries()) {
    const suffix=side===0 ? 'Left' : 'Right';
    const cheek=observed[s.cheek[0]], ala=observed[s.alar], corner=observed[s.corner];
    if (cheek && ala && corner) {
      const localPuff=clamp(depth(cheek,ala)*2.5+.16,-.33,.60);
      const puff=.50*localPuff+.50*signal('cheekPuff',localPuff);
      const lift=signal('mouthUpperUp'+suffix,clamp(.16-vertical(ala,corner),-.08,.14)*4);
      s.cheek.forEach((i,k)=>move(i,frame.z,(.015*puff+.007*lift)*(1-.12*k)));
      s.fold.forEach((i,k)=>move(i,frame.z,-.013*Math.max(0,lift)*(1-.16*k)));
      move(s.alar,frame.z,.004*puff);
    }
    if (observed[s.medial] && observed[s.lateral] && observed[s.lid]) {
      const browDown=signal('browDown'+suffix,0);
      const inner=signal('browInnerUp',clamp((vertical(observed[s.medial],observed[s.lid])-.105)*5,-.45,.65))-browDown*.55;
      const outer=signal('browOuterUp'+suffix,clamp((vertical(observed[s.lateral],observed[s.lid])-.115)*5,-.45,.65))-browDown*.30;
      s.foreheadInner.forEach((i,k)=>move(i,frame.z,(k===0 ? -.008 : .012)*(-inner)));
      s.foreheadOuter.forEach((i,k)=>move(i,frame.z,.009*outer*(k===1?-1:1)));
    }
  }
  return {face,jaw,pucker,hinge,maxilla:nose,mandible:face[152]};
}

// Sagitta relative to the canthal plane. The same calibrated globe supports
// the sclera and the moving lid margins, independently of the measured iris.
export function globeDepth(opening, point) {
  const delta=point.clone().sub(opening.center), x=delta.dot(opening.horizontal)/opening.width;
  const y=delta.dot(opening.vertical)/opening.width;
  const r=opening.globeRadius || .56;
  return opening.width*Math.max(0,Math.sqrt(Math.max(0,r*r-x*x-y*y))-Math.sqrt(r*r-.25))*.28;
}

export function eyeSample(memory, iris, clock, segment, showIris) {
  const sequential=memory.segment===segment && Number.isFinite(clock) && clock>=memory.time && clock-memory.time<180000;
  if (!sequential) {memory.gaze=null;memory.radius=.56;memory.seen=-Infinity;}
  if (iris) {
    const radius=clamp(iris[2]*2.8,.51,.66);
    if (!memory.gaze || !sequential) memory.radius=radius;
    else if(clock!==memory.time) memory.radius=lerp(memory.radius,radius,.18);
    memory.gaze=iris;memory.seen=clock;
  }
  memory.time=clock;memory.segment=segment;
  return {radius:memory.radius,gaze:showIris && (iris || (sequential && clock-memory.seen<=70000 && memory.gaze)) || null};
}

export function dentalArc(mouth, column, tissue, headWidth, lower=false) {
  const anchor=lower ? tissue.mandible : tissue.maxilla;
  if (!anchor || column.taper<.56 || !headWidth || column.height<=headWidth*.009) return null;
  const wide=smoothstep(mouth.width/headWidth,.25,.39);
  const opened=smoothstep(mouth.aperture,lower ? .24 : .075,lower ? .55 : .34);
  const coverage=wide*opened*smoothstep(column.taper,.56,.97);
  if (coverage<.015) return null;
  // Tooth positions follow their bony anchors. Each visible band is clipped by
  // the current opening, so a lip advancing across it does not move the teeth.
  const height=(p)=>p.clone().sub(mouth.center).dot(mouth.vertical);
  const upper=height(column.upper), bottom=height(column.lower);
  const gum=height(anchor)+(lower ? .19 : -.155)*headWidth;
  const edge=gum+(lower ? .04 : -.045)*headWidth;
  const lo=Math.max(bottom,Math.min(edge,gum)), hi=Math.min(upper,Math.max(edge,gum));
  if (hi-lo<headWidth*.001) return null;
  return {lo:lerp(hi,lo,coverage),hi};
}
