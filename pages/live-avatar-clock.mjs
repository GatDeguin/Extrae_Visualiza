import {canInterpolate,createPresentationGate,interpolateFrame} from '../visualization_tools/lsa_tensor_studio/web/avatar-motion.js';

const CAMERA_CLOCK = 'browser_media_time';
// A camera gap longer than this goes directly to the next observation.
const MAX_BRIDGE_MS = 100;

function consecutiveCameraFrames(from,to,arrivalGapMs) {
  return from.clock_source===CAMERA_CLOCK && to.clock_source===CAMERA_CLOCK
    && Number.isSafeInteger(from.presented_frames) && from.presented_frames>=0
    && to.presented_frames===from.presented_frames+1
    && to.frame_index===from.frame_index+1
    && from.usable?.some(Boolean) && to.usable?.some(Boolean)
    && arrivalGapMs>0 && arrivalGapMs<=MAX_BRIDGE_MS
    && (to.timestamp_us-from.timestamp_us)/1000<=MAX_BRIDGE_MS
    && canInterpolate(from,to);
}

function renderBetween(from,to,fraction) {
  const visual=interpolateFrame(from,to,fraction);
  if (visual===from || visual===to) return visual;
  visual.clock_source='avatar_interpolated';
  visual.presented_frames=null;
  visual.time_valid=false;
  visual.point_usable=visual.usable.map((seen,index)=>seen
    && (!from.point_usable || from.point_usable[index]===true)
    && (!to.point_usable || to.point_usable[index]===true));
  if (visual.native_xyz) {
    visual.native_xyz=visual.native_xyz.map((point,index)=>point?.map((value,axis)=>
      (!from.native_valid || from.native_valid[index]?.[axis]===true)
      && (!to.native_valid || to.native_valid[index]?.[axis]===true) ? value : null) ?? null);
    visual.native_valid=visual.native_xyz.map(point=>[0,1,2].map(axis=>Number.isFinite(point?.[axis])));
  }
  for(const field of ['pose_visibility','pose_presence']) {
    if (!from[field]) continue;
    visual[field]=from[field].map((value,index)=>Number.isFinite(value)&&Number.isFinite(to[field]?.[index])
      ? Math.min(value,to[field][index]) : null);
  }
  return visual;
}

/** Present camera motion from two observed endpoints, one observation behind live capture. */
export function createLiveAvatarClock({targetHz=60,draw,schedule=requestAnimationFrame,cancel=cancelAnimationFrame}) {
  let present=createPresentationGate(targetHz);
  let latest=null, bridge=null, requestId=null, lastDrawnUs=null;
  let latestPresented=false, lastArrivalMs;
  let generation=0;

  function queue() {
    if (requestId!==null) return;
    const version=generation;
    requestId=schedule(now=>{
      if (version!==generation) return;
      requestId=null;
      tick(now);
    });
  }

  function tick(now) {
    if (!latest || latestPresented) return;
    present(now,rate=>{
      let visual=latest, observation=latest;
      if (bridge && bridge.durationMs>1000/rate+.25 && now<lastArrivalMs+bridge.durationMs) {
        visual=renderBetween(bridge.from,latest,(now-lastArrivalMs)/bridge.durationMs);
        if (visual!==latest) observation=bridge.from;
      }
      if (visual.timestamp_us===lastDrawnUs) return false;
      lastDrawnUs=visual.timestamp_us;
      if (visual===latest) {
        latestPresented=true;
        bridge=null;
      }
      draw(visual,observation);
      return true;
    });
    if (latest && !latestPresented) queue();
  }

  function offer(sample,arrivalMs=performance.now()) {
    if (latest && sample.segment_id===latest.segment_id && sample.timestamp_us===latest.timestamp_us) return;
    bridge=latest && consecutiveCameraFrames(latest,sample,arrivalMs-lastArrivalMs)
      ? {from:latest,durationMs:(sample.timestamp_us-latest.timestamp_us)/1000} : null;
    if (!bridge) lastDrawnUs=null;
    latest=sample;
    latestPresented=false;
    lastArrivalMs=arrivalMs;
    queue();
  }

  function reset() {
    generation++;
    if (requestId!==null) cancel(requestId);
    requestId=null;
    latest=null;
    bridge=null;
    lastDrawnUs=null;
    latestPresented=false;
    lastArrivalMs=undefined;
    present=createPresentationGate(targetHz);
  }

  return {offer,reset};
}
