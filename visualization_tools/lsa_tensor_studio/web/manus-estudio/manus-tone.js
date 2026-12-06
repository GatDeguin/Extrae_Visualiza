// The dark MANUS atlas includes painted highlights in the albedo.
// Compress the upper values in linear RGB and keep hue and shadow detail.
export const MANUS_ALBEDO_SHOULDER = Object.freeze({knee: 0.11, width: 0.035, strength: 0.82});

export function manusAlbedoGain(luma) {
  const {knee, width, strength} = MANUS_ALBEDO_SHOULDER;
  if (luma <= knee) return 1;
  const excess = luma - knee;
  return 1 - strength * excess * excess / ((excess + width) * luma);
}
