import {frameAt} from './corpus-sequence.mjs';

const sampleMilliseconds = 10000;
const longDrawIntervalMs = 250;
const allowedModes = new Set(['demo', 'sequence', 'video', 'camera']);
const facingModes = new Set(['user', 'environment', 'left', 'right']);
const round = value => Math.round(value * 100) / 100;
const hertz = (count, milliseconds) => milliseconds > 0 ? round(1000 * count / milliseconds) : null;
const positive = value => Number.isFinite(value) && value > 0;
const datasetNumber = value => value && Number.isFinite(Number(value)) ? Number(value) : null;

function distribution(times) {
  const ordered = times.slice().sort((a, b) => a - b);
  const percentile = fraction => ordered.length ? round(ordered[Math.ceil(fraction * ordered.length) - 1]) : null;
  return {p50:percentile(.5),p90:percentile(.9),p95:percentile(.95),max:percentile(1)};
}

export function intervalSummary(times) {
  const intervals = times.slice(1).map((time, i) => time - times[i]).filter(positive);
  const total = intervals.reduce((sum, delta) => sum + delta, 0);
  const {p50,p90,p95,max} = distribution(intervals);
  return {samples:times.length,rate_hz:hertz(intervals.length,total),p50_interval_ms:p50,
    p90_interval_ms:p90,p95_interval_ms:p95,max_interval_ms:max};
}

export function diagnosticCapabilities(video, env = globalThis) {
  return {secure_context:env.isSecureContext === true,
    camera_request:typeof env.navigator?.mediaDevices?.getUserMedia === 'function',
    video_frame_callback:typeof video.requestVideoFrameCallback === 'function'
      && typeof video.cancelVideoFrameCallback === 'function',
    webcodecs:typeof env.VideoDecoder === 'function' && typeof env.EncodedVideoChunk === 'function',
    worker:typeof env.Worker === 'function',webassembly:typeof env.WebAssembly?.instantiate === 'function'};
}

export function cameraSettings(stream) {
  const settings = stream?.getVideoTracks?.()[0]?.getSettings?.();
  if (!settings) return null;
  const {width,height,frameRate,facingMode} = settings;
  return {width:positive(width) ? width : null,height:positive(height) ? height : null,
    frameRate:positive(frameRate) ? frameRate : null,facingMode:facingModes.has(facingMode) ? facingMode : null};
}

export function createVideoCadence() {
  const callbacks = [], mediaTimes = [], fallback = [];
  let presentedCounterSamples = 0, frameDeltaTotal = 0, clockMs = 0, clockFrames = 0;
  let gaps = 0, counterDiscontinuities = 0, captureTimes = 0, prior;
  return {
    observe(now, metadata) {
      if (Number.isFinite(now)) callbacks.push(now);
      if (Number.isFinite(metadata?.mediaTime)) mediaTimes.push(metadata.mediaTime * 1000);
      if (Number.isFinite(metadata?.captureTime) && metadata.captureTime <= now) captureTimes++;
      const frames = metadata?.presentedFrames;
      if (!Number.isSafeInteger(frames) || frames < 0) return;
      const presentationTime = metadata.presentationTime;
      if (prior) {
        const delta = frames - prior.frames;
        const duration = presentationTime - prior.presentationTime;
        if (delta < 0 || Number.isFinite(duration) && duration < 0) counterDiscontinuities++;
        else if (delta > 0) {
          frameDeltaTotal += delta;
          gaps += delta - 1;
          if (positive(duration)) {clockMs += duration;clockFrames += delta;}
        }
      }
      presentedCounterSamples++;
      prior = {frames,presentationTime};
    },
    observeCurrentTime(seconds) {
      const milliseconds = seconds * 1000;
      if (Number.isFinite(milliseconds) && milliseconds !== fallback.at(-1)) fallback.push(milliseconds);
    },
    summary() {
      return {clock:mediaTimes.length ? 'browser_media_time' : fallback.length ? 'browser_current_time' : 'unavailable',
        pts_valid:false,samples:intervalSummary(mediaTimes.length ? mediaTimes : fallback),
        callbacks:intervalSummary(callbacks),presented_counter_samples:presentedCounterSamples,
        presented_frames_delta:presentedCounterSamples > 1 ? frameDeltaTotal : null,
        presented_rate_hz:hertz(clockFrames,clockMs),presented_rate_clock:clockMs ? 'browser_presentation_time' : null,
        counter_discontinuities:counterDiscontinuities,callback_gap_frames:presentedCounterSamples > 1 ? gaps : null,
        missed_compositor_counter:presentedCounterSamples > 1 ? gaps : null,capture_time_samples:captureTimes};
    },
  };
}

function matchingSourceInterval(frames, fromUs, toUs) {
  if (!frames?.length || fromUs === null || toUs === null || toUs - fromUs <= longDrawIntervalMs * 1000) return null;
  const offset = frameAt(frames, fromUs);
  const from = frames[offset], to = frames[offset + 1];
  if (from.timestamp_us !== fromUs || to?.timestamp_us !== toUs || from.pts_valid !== true || to.pts_valid !== true
    || from.time_valid === false || to.time_valid === false) return null;
  return {duration_us:toUs - fromUs,from_frame:from.index,to_frame:to.index};
}

export function createAvatarCadence({timestampUs,sourceTimestampUs,policyHz,frames}) {
  const times = [], poses = [], longIntervals = [];
  let latestTime = timestampUs, latestSource = sourceTimestampUs, lastPolicy = policyHz;
  let previousDrawUs = null;
  let repeats = 0, exact = 0, interpolations = 0, rewinds = 0;
  return {
    draw(frame) {
      if (!Number.isFinite(frame?.now)) return;
      const drawUs = Number.isSafeInteger(frame.timestampUs) && frame.timestampUs >= 0 ? frame.timestampUs : null;
      const interval = frame.now - times.at(-1);
      if (interval > longDrawIntervalMs) longIntervals.push({wall_ms:round(interval),from_us:previousDrawUs,to_us:drawUs,
        source_interval:matchingSourceInterval(frames,previousDrawUs,drawUs)});
      previousDrawUs = drawUs;
      times.push(frame.now);
      if (positive(frame.policyHz)) lastPolicy = frame.policyHz;
      if (!Number.isFinite(frame.timestampUs) || frame.timestampUs === latestTime) {repeats++;return;}
      if (Number.isFinite(latestTime) && frame.timestampUs < latestTime) rewinds++;
      latestTime = frame.timestampUs;
      poses.push(frame.now);
      if (frame.interpolated === true) interpolations++;
      else if (Number.isFinite(frame.sourceTimestampUs) && frame.sourceTimestampUs !== latestSource) {
        exact++;
        latestSource = frame.sourceTimestampUs;
      }
    },
    summary(elapsed) {
      return {policy_hz_start:policyHz,policy_hz_end:lastPolicy,draw_clock:times.length ? 'avatar_draw_event' : 'unavailable',
        draw_commits:times.length,draw_commits_hz:hertz(times.length,elapsed),observed_commit_intervals:intervalSummary(times),
        batched_commits:0,pose_updates:poses.length,pose_updates_hz:hertz(poses.length,elapsed),
        observed_pose_intervals:intervalSummary(poses),repeated_or_unidentified_commits:repeats,pose_clock_rewinds:rewinds,
        exact_source_samples_seen:exact,interpolated_source_samples_seen:interpolations,
        draw_gaps_over_250_ms:times.length>1 ? longIntervals.length : null,long_draw_intervals:longIntervals.slice()};
    },
  };
}

export function createSequenceClock(initialTimestampUs) {
  const valid=value=>Number.isSafeInteger(value) && value>=0;
  let start=valid(initialTimestampUs) ? initialTimestampUs : null, last=start, rewinds=0;
  return {
    observe(timestampUs) {
      if(!valid(timestampUs)) return;
      if(last!==null && timestampUs<last) rewinds++;
      start??=timestampUs;
      last=timestampUs;
    },
    summary(elapsed) {
      const advance=start===null || rewinds>0 ? null : last-start;
      return {start_us:start,end_us:last,elapsed_source_us:advance,
        pace_ratio:advance!==null && positive(elapsed) ? round(advance/(elapsed*1000)) : null,rewinds};
    },
  };
}

export function describeDiagnosticSequence(sequence) {
  if (!sequence?.frames || sequence.frames.length<2) return null;
  const first=sequence.frames[0].timestamp_us, last=sequence.frames.at(-1).timestamp_us;
  if (!Number.isSafeInteger(first) || !Number.isSafeInteger(last) || first<0 || last<=first) return null;
  const identity={frames:sequence.frames.length,first_us:first,last_us:last};
  for (const field of ['points_sha256','tensor_index_sha256','source_video_sha256']) {
    const value=sequence[field];
    if (typeof value==='string' && /^[a-f0-9]{64}$/u.test(value)) identity[field]=value;
  }
  return identity;
}

export function sequenceMeasurement(clock, identity) {
  return {...clock,identity,complete_source_interval:Boolean(identity && clock.rewinds===0 &&
    clock.start_us===identity.first_us && clock.end_us===identity.last_us)};
}

function element(tag, text) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  return result;
}

export function mountMobileDiagnostics({anchor, video, getAvatar, getState, getSequence, subscribeSamples, subscribeSequenceStart}) {
  const panel = element('section');
  panel.id = 'mobile-diagnostics';
  panel.className = 'panel';
  const title = element('h3', 'Diagnóstico móvil');
  title.id = 'mobile-diagnostics-title';
  panel.setAttribute('aria-labelledby', title.id);
  const hint = element('p', 'Medí diez segundos con el avatar visible o prepará la próxima secuencia para medirla hasta el final.');
  const actions = element('div');
  actions.className = 'sources';
  const measure = element('button', 'Iniciar medición');
  const nextSequence = element('button', 'Medir próxima secuencia');
  const download = element('button', 'Descargar diagnóstico JSON');
  measure.type = nextSequence.type = download.type = 'button';
  nextSequence.hidden = typeof subscribeSequenceStart!=='function';
  download.disabled = true;
  const origin = element('label', 'Dispositivo declarado ');
  const selection = element('select');
  for (const [value, label] of [
    ['unknown', 'Sin identificar'], ['physical_phone', 'Teléfono físico'], ['desktop_or_emulated', 'PC o emulación'],
  ]) selection.append(new Option(label, value));
  origin.append(selection);
  actions.append(origin, measure, nextSequence, download);
  const status = element('p');
  status.setAttribute('role', 'status');
  const capabilities = diagnosticCapabilities(video);
  const supported = value => value ? 'sí' : 'no';
  const capabilityText = `Contexto seguro ${supported(capabilities.secure_context)} · API de cámara ${supported(capabilities.camera_request)}`
    + ` · Reloj de cuadros ${supported(capabilities.video_frame_callback)} · WebCodecs ${supported(capabilities.webcodecs)}`
    + ` · Worker y WebAssembly ${supported(capabilities.worker && capabilities.webassembly)}.`;
  panel.append(title, hint, element('p', capabilityText), actions, status);
  anchor.before(panel);

  let active, result, armed=false;
  function setArmed(value) {
    armed=value;
    nextSequence.textContent=value ? 'Cancelar espera' : 'Medir próxima secuencia';
    measure.disabled=value;
    selection.disabled=value;
    download.disabled=value || !result;
  }

  function stop(reason) {
    if (!active) return;
    const reading = active;
    active = null;
    clearTimeout(reading.timeout);
    cancelAnimationFrame(reading.animation);
    if (reading.videoCallback !== undefined) video.cancelVideoFrameCallback(reading.videoCallback);
    if (reading.onSeek) video.removeEventListener('seeking', reading.onSeek);
    reading.avatar.removeEventListener('lsa-avatar-draw', reading.onDraw);
    reading.unsubscribe?.();
    reading.visibilityObserver?.disconnect();

    const elapsed = performance.now() - reading.start;
    const avatar = reading.draws.summary(elapsed);
    const state = reading.sequenceClock && getState();
    if (state && state.epoch===reading.epoch && state.seekGeneration===reading.seekGeneration)
      reading.sequenceClock.observe(state.sourceTimestampUs);
    const sequence = reading.sequenceClock
      ? sequenceMeasurement(reading.sequenceClock.summary(elapsed),reading.sequenceIdentity) : null;
    const sameSource = reason !== 'source_changed';
    const sourceVideo = reading.videoCadence ? {resolution:reading.resolution,
      resolution_end:sameSource ? [video.videoWidth,video.videoHeight] : null,...reading.videoCadence.summary()} : null;
    const camera = reading.mode === 'camera' ? {...sourceVideo,settings_start:reading.settings,
      settings_end:sameSource && reading.stream === video.srcObject ? cameraSettings(reading.stream) : null} : null;
    const fileVideo = reading.mode === 'video' ? {...sourceVideo,playback_rate_start:reading.playbackRate,
      playback_rate_end:sameSource ? video.playbackRate : null} : null;
    const detectCosts = distribution(reading.detectorCosts);
    const detector = reading.detectorObserved ? {samples:reading.detectorTimes.length,
      execution_counts:reading.detectorExecutions,
      timing_scope:{main_cpu:'synchronous_detect',worker_cpu:'round_trip_raster_detect'},
      samples_hz:hertz(reading.detectorTimes.length,elapsed),intervals:intervalSummary(reading.detectorTimes),
      source_samples:intervalSummary(reading.detectorSourceTimes),cost_samples:reading.detectorCosts.length,
      p50_detection_ms:detectCosts.p50,p90_detection_ms:detectCosts.p90,
      p95_detection_ms:detectCosts.p95,max_detection_ms:detectCosts.max} : null;
    result = {schema:'lsa-mobile-diagnostics/2', source:reading.mode, device_declared:reading.device,
      secure_context:capabilities.secure_context,capabilities,viewport:reading.viewport,
      elapsed_ms:round(elapsed), stop_reason:reason, measurement_trigger:reading.trigger,
      measurement_scope:reading.fullSequence ? 'full_sequence' : 'timed_window',
      browser_animation:intervalSummary(reading.animationTimes),
      avatar:{renderer:reading.renderer,render_device:reading.renderDevice,...avatar,visibility_samples:reading.visibilitySamples,
        avatar_half_visible_percent:reading.visibilitySamples ? round(100 * reading.visibleSamples / reading.visibilitySamples) : null},
      camera,file_video:fileVideo,detector};
    if (sequence) result.sequence={...sequence,requested_speed:reading.sequenceSpeed};
    const parts = [reason === 'window_complete' || sequence?.complete_source_interval
      ? 'Medición terminada.' : 'Medición parcial.',
      avatar.draw_clock === 'unavailable' ? 'No se observaron dibujos del avatar.'
        : `${avatar.draw_commits_hz} dibujos del avatar por segundo. ${avatar.pose_updates_hz} poses nuevas por segundo.`];
    if (sequence?.pace_ratio != null) parts.push(`Avance medido ${sequence.pace_ratio.toLocaleString('es-AR')}×. `+
      `Velocidad elegida ${reading.sequenceSpeed.toLocaleString('es-AR')}×.`);
    const gaps=avatar.draw_gaps_over_250_ms;
    if (gaps>0) parts.push(gaps===1 ? 'Un intervalo entre dibujos superó los 250 ms.'
      : `${gaps} intervalos entre dibujos superaron los 250 ms.`);
    const sourceGaps=avatar.long_draw_intervals.filter(interval=>interval.source_interval).length;
    if (sourceGaps>0) parts.push(sourceGaps===1 ? 'Una pausa coincide con un intervalo entre muestras de la secuencia.'
      : `${sourceGaps} pausas coinciden con intervalos entre muestras de la secuencia.`);
    if (camera) parts.push(`Cámara ${camera.resolution.join(' × ')}. ${camera.samples.samples} muestras del reloj.`);
    status.textContent = parts.join(' ');
    measure.textContent = 'Iniciar medición';
    nextSequence.disabled = false;
    selection.disabled = false;
    download.disabled = false;
  }

  function start(trigger='manual') {
    const {mode, playing, epoch,seekGeneration,sourceTimestampUs,sequenceSpeed=1} = getState();
    const avatar = getAvatar();
    if (!allowedModes.has(mode) || !playing || !avatar) {
      if (trigger==='manual') status.textContent = 'Reproducí una toma o abrí la cámara y esperá a ver el avatar.';
      return;
    }
    setArmed(false);
    const measuresVideo = mode === 'camera' || mode === 'video';
    const stream = mode === 'camera' ? video.srcObject : null;
    const sequence = mode === 'sequence' ? getSequence?.() : null;
    const sequenceIdentity = describeDiagnosticSequence(sequence);
    const fullSequence = trigger==='next_sequence' && sequenceIdentity!==null;
    const reading = {mode, epoch, seekGeneration, sequenceSpeed, trigger, fullSequence, start:performance.now(), device:selection.value,
      viewport:[window.innerWidth,window.innerHeight],stream,settings:cameraSettings(stream),avatar,
      renderer:avatar.dataset.renderer || 'unknown',renderDevice:avatar.dataset.renderDevice || 'unknown',
      sequenceClock:mode === 'sequence' ? createSequenceClock(sourceTimestampUs) : null,
      sequenceIdentity,draws:createAvatarCadence({
        frames:sequence?.frames,
        policyHz:datasetNumber(avatar.dataset.presentationHz),timestampUs:datasetNumber(avatar.dataset.timestampUs),
        sourceTimestampUs:datasetNumber(avatar.dataset.sourceTimestampUs),
      }),animationTimes:[],visibilitySamples:0,visibleSamples:0,visible:null,
      videoCadence:measuresVideo ? createVideoCadence() : null,resolution:[video.videoWidth,video.videoHeight],
      playbackRate:video.playbackRate,detectorTimes:[],detectorCosts:[],detectorSourceTimes:[],
      detectorExecutions:{main_cpu:0,worker_cpu:0},
      detectorObserved:measuresVideo && typeof subscribeSamples === 'function'};
    active = reading;
    measure.textContent = 'Detener medición';
    nextSequence.disabled = true;
    selection.disabled = true;
    download.disabled = true;
    status.textContent = 'Midiendo. Mantené visible el avatar.';
    const stage = avatar.querySelector('.model3d-stage') || avatar;
    if (window.matchMedia('(max-width: 820px)').matches) {
      stage.scrollIntoView({block:'center',behavior:'instant'});
    }

    function current() {
      if (active !== reading) return false;
      const state = getState();
      if (state.epoch !== epoch || mode === 'camera' && reading.stream !== video.srcObject) stop('source_changed');
      else if (reading.sequenceClock && state.seekGeneration!==seekGeneration) stop('position_changed');
      else {
        reading.sequenceClock?.observe(state.sourceTimestampUs);
        if (!state.playing) stop('playback_stopped');
      }
      return active === reading;
    }

    reading.onDraw = event => {if (current()) reading.draws.draw(event.detail);};
    avatar.addEventListener('lsa-avatar-draw', reading.onDraw);
    if (mode === 'video') {
      reading.onSeek = () => stop('position_changed');
      video.addEventListener('seeking', reading.onSeek);
    }
    if (reading.detectorObserved) {
      reading.unsubscribe = subscribeSamples(({now,detectorMs,sourceTimestampUs,execution})=>{
        if (!current() || !Number.isFinite(now)) return;
        reading.detectorTimes.push(now);
        if (Object.hasOwn(reading.detectorExecutions,execution)) reading.detectorExecutions[execution]++;
        if (Number.isFinite(detectorMs) && detectorMs >= 0) reading.detectorCosts.push(detectorMs);
        if (Number.isFinite(sourceTimestampUs)) reading.detectorSourceTimes.push(sourceTimestampUs / 1000);
      });
    }
    if (typeof IntersectionObserver === 'function') {
      reading.visibilityObserver = new IntersectionObserver(([entry])=>{
        reading.visible = entry.intersectionRatio >= .5;
      },{threshold:[.5]});
      reading.visibilityObserver.observe(stage);
    }

    function videoFrame(now, metadata) {
      if (!current()) return;
      reading.videoCadence.observe(now, metadata);
      if (!Number.isFinite(metadata?.mediaTime)) reading.videoCadence.observeCurrentTime(video.currentTime);
      reading.videoCallback = video.requestVideoFrameCallback(videoFrame);
    }
    const observeVideo = measuresVideo && capabilities.video_frame_callback;
    if (observeVideo) reading.videoCallback = video.requestVideoFrameCallback(videoFrame);

    function loop(now) {
      if (!current()) return;
      reading.animationTimes.push(now);
      if (reading.visible !== null) {
        reading.visibilitySamples++;
        if (reading.visible) reading.visibleSamples++;
      }
      if (!observeVideo) reading.videoCadence?.observeCurrentTime(video.currentTime);
      reading.animation = requestAnimationFrame(loop);
    }
    reading.animation = requestAnimationFrame(loop);
    if (!fullSequence) reading.timeout = setTimeout(()=>stop('window_complete'),sampleMilliseconds);
  }

  measure.addEventListener('click',()=>active ? stop('manual') : start());
  nextSequence.addEventListener('click',()=>{
    setArmed(!armed);
    status.textContent=armed ? 'Medición preparada. Reproducí la secuencia que querés medir.' : 'Se canceló la espera.';
  });
  subscribeSequenceStart?.(()=>{if (armed) start('next_sequence');});
  download.addEventListener('click',()=>{
    if (!result) return;
    const url = URL.createObjectURL(new Blob([JSON.stringify(result,null,2)+'\n'],{type:'application/json'}));
    const link = document.createElement('a');
    link.href = url;
    link.download = 'lsa-diagnostico-movil.json';
    link.click();
    setTimeout(()=>URL.revokeObjectURL(url),1000);
  });
  document.addEventListener('visibilitychange',()=>{if(document.hidden)stop('page_hidden');});
  window.addEventListener('pagehide',()=>stop('page_hidden'));
}
