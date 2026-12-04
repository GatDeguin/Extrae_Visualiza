import {MathUtils, Vector3} from './vendor/three/three.module.min.js';

const {clamp, smoothstep} = MathUtils;
const DORSAL_ROLL_LIMIT = [.52,.40,.34,.38,.47];
const gaussian = (distance, spread) => Math.exp(-(distance*distance)/(spread*spread));

// The contact vector points from the finger toward the support in scene space.
// An older package carries only pressure. Its conservative default is a volar touch.
function contactDirection(motion, digit) {
  const event = motion?.contacts?.find(c => c.digit === digit && c.phase !== 'release' && c.normal);
  const direction = motion?.padNormals?.[digit] ?? event?.normal;
  if (!direction || direction.length !== 3 || !Array.from(direction).every(Number.isFinite)) return null;
  const unit = new Vector3().fromArray(direction);
  return unit.lengthSq() > 1e-9 ? unit.normalize() : null;
}

// Flexion and pressure deform flesh in the transported frame of each bone.
// A landmark is the centre of the joint. Never move a measured centre to add a crease.
export function digitTissue(frames, levels, track, digit, width, motion, appearance, attachment = digit === 0 ? .5 : .125, referenceSections = null) {
  const angles = [1,2,3].map(i => {
    if (!track[i-1] || !track[i] || !track[i+1]) return 0;
    const a = track[i].clone().sub(track[i-1]), b = track[i+1].clone().sub(track[i]);
    return Math.min(1.65, a.angleTo(b));
  });
  const pressure = clamp(motion?.pressure?.[digit] || 0, 0, 1);
  frames.flexion = angles.map(angle => smoothstep(angle, .10, 1.48));
  const support = pressure ? contactDirection(motion, digit) : null;
  const opticalRoll = appearance?.[2] > .18 ? appearance[1]*appearance[2] : 0;
  const widthFactor = motion?.digitWidth?.[digit] || 1;
  const depthFactor = motion?.digitDepth?.[digit] || 1;
  const sections = referenceSections && motion?.sections?.[digit]?.map((s,i)=>{
    const ref=referenceSections[i];
    if (!ref || !s) return null;
    const gain=(value,base)=>Number.isFinite(value) && value>0 ? clamp(value/base,.78,1.23) : null;
    return {w:gain(s.breadth,ref[0]),h:gain(s.thickness,ref[1]),
      offset:Number.isFinite(s.centerOffset) ? clamp(s.centerOffset,-.037,.037) : 0};
  });
  const limit = DORSAL_ROLL_LIMIT[digit];
  const roll = clamp(motion?.roll?.[digit] || 0, -limit, limit);
  const radius = [.136,.119,.122,.111,.099][digit];
  const scratch = new Vector3();
  for (let i = 0; i < levels.length; i++) {
    const f = frames[i], t = levels[i];
    if (!f) continue;
    const distal = smoothstep(t, .20, 2.62);
    // The optical sign is screen lateral. Convert it to this digit's signed
    // cross-section, and suppress the cue when the nail faces away from camera.
    const imageAcross = Math.hypot(f.tangent.x,f.tangent.y);
    const lateral = imageAcross > .12 ? (f.across.x*f.tangent.y - f.across.y*f.tangent.x)/imageAcross : 0;
    const nailCue = opticalRoll * lateral * smoothstep(f.axis.z, -.08, .48) * .68;
    const twist = distal * clamp(roll + nailCue, -limit, limit);
    if (twist) {
      f.axis.applyAxisAngle(f.tangent, twist);
      f.across.crossVectors(f.tangent, f.axis).normalize();
    }
    const joint = Math.round(t);
    const distance = t-joint;
    const hinge = joint >= 0 && joint <= 2 && Math.abs(distance)<.40
      ? angles[joint]*Math.exp(-distance*distance/.052)*smoothstep(t,attachment,attachment+.24) : 0;
    const load = pressure*smoothstep(t,2.23,2.61);
    const towardX = support ? support.dot(f.across) : 0;
    const towardY = support ? support.dot(f.tangent) : 0;
    const towardZ = support ? support.dot(f.axis) : -1;
    let sectionWidth=widthFactor, sectionDepth=depthFactor, offX=0, offZ=0;
    if (sections) {
      const station=clamp(t-.65,0,2), nearest=Math.floor(station), frac=station-nearest;
      const a=sections[nearest], b=sections[Math.min(2,nearest+1)];
      const weight=smoothstep(t,attachment,attachment+.26);
      const blend=(key,base)=>(1-frac)*(a?.[key]??base)+frac*(b?.[key]??base);
      sectionWidth+=weight*(blend('w',widthFactor)-sectionWidth);
      sectionDepth+=weight*(blend('h',depthFactor)-sectionDepth);
      // The sampler's signed transverse axis is measured in image pixels,
      // where Y runs down. Convert it into the two transported radial axes.
      const offset=weight*blend('offset',0);
      offX=offset*lateral;
      offZ=imageAcross>.12 ? offset*(f.axis.x*f.tangent.y-f.axis.y*f.tangent.x)/imageAcross : 0;
    }
    f.across.multiplyScalar(sectionWidth * (1+.034*hinge));
    f.axis.multiplyScalar(sectionDepth);
    if (hinge < .001 && load < .001 && !offX && !offZ) continue;
    const fold = Math.exp(-((distance+.045)**2)/(.105**2));
    const skinGlide = radius*hinge*smoothstep(t,.38,.75);
    f.warp = (x,z) => {
      const dorsal = Math.max(0,z/radius), volar = Math.max(0,-z/radius);
      const side = Math.min(1,Math.abs(x)/radius);
      const middlePad = volar*(1-side*side);
      const boneSeat=1-smoothstep(t,2.23,2.66)*smoothstep(z/radius,.08,.54);
      let dz = offZ*boneSeat+radius*(.092*hinge*dorsal*dorsal + .11*hinge*fold*middlePad);
      // The palmar crease migrates proximally and bunches, while the dorsal
      // skin tracks farther over the knuckle. Fade at the attachment.
      let glide = skinGlide*(.080*dorsal-.115*volar);
      let dx = offX*boneSeat;
      if (load) {
        // Ellipsoid normal includes the rounding of the end cap. Side-to-side,
        // pulp and end-on contact therefore flatten different surface patches.
        const axial = smoothstep(t,2.68,3);
        const nx=x/radius, nz=z/radius, length=Math.hypot(nx,axial,nz)||1;
        const facing=clamp((towardX*nx+towardY*axial+towardZ*nz)/length,0,1);
        const nailBed=smoothstep(z/radius,.12,.53)*(1-smoothstep(side,.55,.88));
        const footprint=gaussian(t-(2.72+.23*Math.max(0,towardY)), .31);
        const tissue=radius*load*footprint*(1-nailBed);
        const inward=.30*tissue*smoothstep(facing,.21,.94);
        const rim=.11*tissue*Math.exp(-((facing-.43)**2)/.057);
        dx+=-towardX*inward+rim*(nx/length-towardX*facing);
        glide+=-towardY*inward+rim*(axial/length-towardY*facing);
        dz+=-towardZ*inward+rim*(nz/length-towardZ*facing);
      }
      return scratch.copy(f.axis).multiplyScalar(width*dz).addScaledVector(f.tangent,width*glide)
        .addScaledVector(f.across,width*dx);
    };
  }
}

// Rest-space influence fields. Cached per mounted mesh so tendon and web
// placement cost only a few multiply-adds per visible vertex on each pose.
function palmFields(x,y,z) {
  const volar=smoothstep(-z,0,.12), dorsal=smoothstep(z,0,.11);
  const webFace = Math.sign(z)*smoothstep(Math.abs(z),.008,.09);
  const along = gaussian(y-.59,.31);
  const rays = [.5,1/6,-1/6,-.5];
  return {
    opposition: volar*gaussian(x-(.06+.28*y),.19)*gaussian(y-.46,.25),
    forward: volar*gaussian(x-(.20+.29*y),.16)*gaussian(y-.57,.24),
    abduct: volar*gaussian(x-.39,.19)*gaussian(y-.37,.23),
    heel: volar*gaussian(x+.28,.16)*gaussian(y-.27,.15),
    margin: gaussian(x+.46,.13)*gaussian(y-.65,.25),
    tendons:rays.map(ray => dorsal*along*gaussian(x-ray*(.36+.64*y),.040)),
    muscles:[1/3,0,-1/3].map(mid => dorsal*gaussian(y-.63,.23)*gaussian(x-mid*(.32+.68*y),.095)),
    webs:[1/3,0,-1/3].map(mid => gaussian(x-mid,.102)*gaussian(y-.858,.092)),
    webFace,
  };
}

function palmCorrective(opposition, forward, abduction, cup, extension, spread) {
  return (delta,x,y,z,free,width,across,along,normal,part,vertex) => {
    if (free<=0 || y<.045) return;
    const cache=part && (part.tissueFields ??= []);
    const field=cache ? (cache[vertex] ??= palmFields(x,y,z)) : palmFields(x,y,z);
    let dz=-.077*field.opposition*opposition-.066*field.forward*forward-.045*field.abduct*abduction;
    let dy=.016*field.opposition*opposition;
    let dx=-.047*field.opposition*opposition+.031*field.abduct*abduction;
    const roll=cup*field.margin;
    dx+=.047*roll;
    dz-=.063*roll+.022*field.heel*(.45+cup);
    for(let k=0;k<4;k++) dz+=.034*field.tendons[k]*extension[k];
    for(let k=0;k<3;k++) {
      dz+=.030*field.muscles[k]*spread[k];
      // Opening one gap stretches its dorsal and volar lips together. A
      // rounded minimum thickness preserves the membrane in edge-on views.
      const tension=spread[k]*field.webs[k];
      dy-=.047*tension;
      dz-=.017*tension*field.webFace*Math.min(1,Math.abs(z)/.070);
    }
    delta.addScaledVector(across,width*free*dx).addScaledVector(along,width*free*dy)
      .addScaledVector(normal,width*free*dz);
  };
}

export function palmPoseFeatures(points, axes, motion) {
  if (!axes) return {cup:0, opposition:0, depth:1};
  const [wrist,,,,,index,,,,middle,,,,ring,,,,pinky] = points;
  let cup = 0;
  if (index && pinky && middle && ring) {
    const bridge = index.clone().lerp(pinky,.5);
    const arch = middle.clone().lerp(ring,.5).sub(bridge);
    cup = clamp(Math.abs(arch.dot(axes.normal))/axes.width*3.25,0,1);
  }
  const thumbReach = wrist && points[4] && pinky ? points[4].distanceTo(pinky)/axes.width : 2;
  const opposition=clamp(motion?.opposition ?? 1-smoothstep(thumbReach,.45,1.65),0,1);
  const thumb = points[1] && points[2] && points[2].clone().sub(points[1]).normalize();
  const forward = thumb ? smoothstep(Math.abs(thumb.dot(axes.normal)),.08,.82) : 0;
  const abduct = thumb ? smoothstep(thumb.dot(axes.across),.25,.96)*(1-.75*opposition) : 0;
  const rays = [5,9,13,17].map(i => points[i] && points[i+1] && points[i+1].clone().sub(points[i]).normalize());
  const extension=rays.map((ray,j)=>{
    const i=5+j*4;
    if(!ray || !points[i+2]) return 0;
    const middle=points[i+2].clone().sub(points[i+1]).normalize();
    return smoothstep(ray.dot(axes.along),.18,.98)*smoothstep(ray.dot(middle),.16,.97);
  });
  const spread=rays.slice(1).map((ray,j)=>ray && rays[j] ?
    smoothstep(Math.abs(ray.dot(axes.across)-rays[j].dot(axes.across)),.045,.51) : 0);
  return {cup, opposition, palmWarp:palmCorrective(opposition,forward,abduct,cup,extension,spread),
    breadthRatio:motion?.palmBreadthRatio,
    depth:motion?.palmDepth && motion?.width ? clamp(motion.palmDepth/(.40*motion.width),.76,1.28) : 1};
}
