// Shared by the standalone MANUS project, the RGB inspector and the avatar.
export const LANDMARK_COUNT = 553;
export const FACE_START = 33;
export const HAND_STARTS = Object.freeze([511, 532]);

// Old projection inputs may lack a usability mask. When a mask is present,
// a finite placeholder behind a missing component is still unobserved.
export function observedXY(frame, slot) {
  if (frame.usable && !frame.usable[slot]) return null;
  const valid = frame.native_valid;
  if (valid && !(valid[slot]?.[0] && valid[slot]?.[1])) return null;
  const xy = frame.xy?.[slot];
  return Number.isFinite(xy?.[0]) && Number.isFinite(xy?.[1]) ? xy : null;
}

export function nativeDepth(frame, slot) {
  if (frame.native_valid && !frame.native_valid[slot]?.[2]) return null;
  return frame.native_xyz?.[slot]?.[2] ?? frame.z?.[slot];
}

export function sampleAspectRatio(frame) {
  const {sample_aspect_num, sample_aspect_den} = frame;
  return sample_aspect_num > 0 && sample_aspect_den > 0 ? sample_aspect_num / sample_aspect_den : 1;
}
