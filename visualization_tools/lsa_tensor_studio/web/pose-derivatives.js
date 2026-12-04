import {createAnthropometry} from './anthropometry.js';
import {createHandReconstructor} from './hand-reconstruction.js';

export function createPoseDerivatives() {
  const measurements=createAnthropometry(), solver=createHandReconstructor();
  let prior=null, lastFrame=null, lastResult=null, segment;
  function reset() {
    solver.reset(); measurements.reset(); prior=null;lastFrame=null;lastResult=null;segment=undefined;
  }
  function update(frame,positions,adjustProfile) {
    if(frame===lastFrame) return lastResult;
    if(frame.segment_id!==segment || frame.timestamp_us<lastFrame?.timestamp_us)reset();
    segment=frame.segment_id;
    const measured=frame.anthropometry || measurements.update(frame,positions);
    const anthropometry=adjustProfile?adjustProfile(measured):measured;
    const input=anthropometry?{...frame,anthropometry}:frame;
    const hands=solver.update(input,positions);
    const dt=(frame.timestamp_us-(lastFrame?.timestamp_us??frame.timestamp_us))/1e6;
    const result=hands.map((hand,side)=>{
      if(!hand)return null;
      const previous=prior?.[side];
      const activity=[4,8,12,16,20].map(tip=>{
        const a=hand.points[tip], b=previous?.points[tip];
        if(!a || !b || !(dt>0 && dt<.25))return 0;
        return Math.min(1,Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2])/(dt*Math.max(.001,hand.width)*4));
      });
      return {...hand,sections:anthropometry?.hands?.[side]?.sections,activity};
    });
    prior=result;lastFrame=frame;
    lastResult={schema:'lsa-avatar-derivative/2',units:'scene_image_heights',anthropometry,hands:result};
    return lastResult;
  }
  return {update,reset};
}
