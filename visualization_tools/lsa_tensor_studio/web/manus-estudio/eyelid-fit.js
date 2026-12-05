// Central upper/lower skin margins in head space, divided by interocular
// distance. Each coefficient is the displacement at full channel weight in
// the native GLB or its matching facial surface table.
const calibration={
  female:{rest:.1749310,blink:.1672710,wide:.0707363,squint:.0732932,
    browInner:.0288879,browOuter:.0102157,browDown:.0268197,minBlink:-.08,maxBlink:1.29,
    lashRest:10.42318,lashBlink:10.57130,lashWide:4.17304,lashSquint:4.31502},
  male:{rest:.1295583,blink:.1672710,wide:.0661939,squint:.0647559,
    browInner:.0218230,browOuter:.0156548,browDown:.0230247,minBlink:-.12,maxBlink:1.01,
    lashRest:7.37977,lashBlink:10.57130,lashWide:4.17101,lashSquint:4.31502}
};
const unit=x=>Number.isFinite(x)?Math.max(0,Math.min(1,x)):0;

// The returned blink values are presentation-only morph weights. Persist
// capture.faceMotion as observed. With no visible margin on one side, its
// existing detector weights (or the manual fallback) pass through.
export function fitEyelids(variant, aperture, motion) {
  const c=Object.hasOwn(calibration,variant)?calibration[variant]:null;
  if(!c||!aperture||(!Number.isFinite(aperture.L)&&!Number.isFinite(aperture.R)))return motion;
  const result={...motion};
  const sidedInner=['browInnerUpLeft','browInnerUpRight'].some(key=>Number.isFinite(motion[key]));
  for(const [id,side] of [['L','Left'],['R','Right']]){
    if(!Number.isFinite(aperture[id]))continue;
    const gap=Math.max(0,aperture[id]);
    const rest=c.rest+c.browInner*unit(sidedInner?motion['browInnerUp'+side]:motion.browInnerUp)
      +c.browOuter*unit(motion['browOuterUp'+side])-c.browDown*unit(motion['browDown'+side]);
    let wide=unit(motion['eyeWide'+side]),squint=unit(motion['eyeSquint'+side]);
    const form=c.wide*wide-c.squint*squint;
    // Native skin multiplies both shape weights by (1 - clamped blink).
    // Invert that same relation once. Preserve the observed wide/squint
    // distribution whenever a change of blink alone can achieve the target.
    let blink;
    if(gap<=rest-c.blink){
      blink=Math.min(c.maxBlink,(rest-gap)/c.blink);
    }else if(gap<=rest+form){
      blink=(rest+form-gap)/(c.blink+form);
    }else{
      // Open using the authored widening of both margins before extending
      // the upper lid. Clamp extremes to each body’s fitted travel.
      const room=c.wide-form;
      const fraction=room>0?Math.min(1,(gap-rest-form)/room):1;
      wide+=(1-wide)*fraction;
      squint*=1-fraction;
      blink=Math.max(c.minBlink,Math.min(0,(rest+c.wide-gap)/c.blink));
    }
    result['eyeBlink'+side]=blink;
    result['eyeWide'+side]=wide;
    result['eyeSquint'+side]=squint;
    // The lash roots have their own rest separation and blink travel (mm).
    // Their facial table omits brow motion. Match the fitted skin fraction
    // using the same effective wide/squint weights that reach both meshes.
    const open=1-unit(blink);
    const fittedGap=rest-c.blink*blink+(c.wide*wide-c.squint*squint)*open;
    const lashGap=c.lashRest+(c.lashWide*wide-c.lashSquint*squint)*open;
    result['eyelashBlink'+side]=(lashGap-c.lashRest*fittedGap/c.rest)/c.lashBlink;
  }
  return result;
}
