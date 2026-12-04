import {MathUtils, Vector3} from './vendor/three/three.module.min.js';

const {clamp, smoothstep} = MathUtils;
const DORSAL_ROLL_LIMIT = [.52,.40,.34,.38,.47];

// Flexion and pressure deform flesh in the transported frame of each bone.
// A landmark is the centre of the joint. Never move a measured centre to add a crease.
export function digitTissue(frames, levels, track, digit, width, motion, appearance, attachment = digit === 0 ? .5 : .125) {
  const angles = [1,2,3].map(i => {
    if (!track[i-1] || !track[i] || !track[i+1]) return 0;
    const a = track[i].clone().sub(track[i-1]), b = track[i+1].clone().sub(track[i]);
    return Math.min(1.65, a.angleTo(b));
  });
  const pressure = clamp(motion?.pressure?.[digit] || 0, 0, 1);
  const opticalRoll = appearance?.[2] > .18 ? appearance[1]*appearance[2] : 0;
  const widthFactor = motion?.digitWidth?.[digit] || 1;
  const depthFactor = motion?.digitDepth?.[digit] || 1;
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
    const pad = pressure*smoothstep(t,2.25,2.66)*(1-smoothstep(t,2.88,3));
    f.across.multiplyScalar(widthFactor * (1+.034*hinge+.042*pad));
    f.axis.multiplyScalar(depthFactor);
    if (hinge < .001 && pad < .001) continue;
    const fold = Math.exp(-((distance+.045)**2)/(.105**2));
    const skinGlide = radius*hinge*smoothstep(t,.38,.75);
    f.warp = (x,z) => {
      const dorsal = Math.max(0,z/radius), volar = Math.max(0,-z/radius);
      const side = Math.min(1,Math.abs(x)/radius);
      const middlePad = volar*(1-side*side);
      const dz = radius*(.092*hinge*dorsal*dorsal + .11*hinge*fold*middlePad + .23*pad*volar*volar);
      // The palmar crease migrates proximally and bunches, while the dorsal
      // skin tracks farther over the knuckle. Fade at the attachment.
      const glide = skinGlide*(.080*dorsal-.115*volar);
      return scratch.copy(f.axis).multiplyScalar(width*dz).addScaledVector(f.tangent,width*glide);
    };
  }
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
  return {cup, opposition:motion?.opposition ?? 1-smoothstep(thumbReach,.45,1.65),
    breadthRatio:motion?.palmBreadthRatio,
    depth:motion?.palmDepth && motion?.width ? clamp(motion.palmDepth/(.40*motion.width),.76,1.28) : 1};
}
