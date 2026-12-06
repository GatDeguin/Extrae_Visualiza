const sampleMilliseconds = 10000;
const allowedModes = new Set(['demo', 'sequence', 'video', 'camera']);
const round = value => Math.round(value * 100) / 100;

export function intervalSummary(times) {
  const intervals = times.slice(1).map((time, i) => time - times[i]).filter(delta => delta > 0);
  const ordered = intervals.slice().sort((a, b) => a - b);
  const percentile = fraction => ordered.length ? round(ordered[Math.ceil(fraction * ordered.length) - 1]) : null;
  const total = intervals.reduce((sum, delta) => sum + delta, 0);
  return {samples: times.length, rate_hz: total > 0 ? round(1000 * intervals.length / total) : null,
    p50_interval_ms: percentile(.5), p90_interval_ms: percentile(.9)};
}

function element(tag, text) {
  const result = document.createElement(tag);
  if (text) result.textContent = text;
  return result;
}

export function mountMobileDiagnostics({anchor, video, getAvatar, getState}) {
  const panel = element('section');
  panel.id = 'mobile-diagnostics';
  panel.className = 'panel';
  const title = element('h3', 'Diagnóstico móvil');
  title.id = 'mobile-diagnostics-title';
  panel.setAttribute('aria-labelledby', title.id);
  const hint = element('p', 'Reproducí una toma o abrí la cámara. Medí durante diez segundos con el avatar visible. El informe se descarga como métricas JSON.');
  const actions = element('div');
  actions.className = 'sources';
  const measure = element('button', 'Iniciar medición');
  const download = element('button', 'Descargar diagnóstico JSON');
  measure.type = download.type = 'button';
  download.disabled = true;
  const origin = element('label', 'Dispositivo declarado ');
  const selection = element('select');
  for (const [value, label] of [
    ['unknown', 'Sin identificar'], ['physical_phone', 'Teléfono físico'], ['desktop_or_emulated', 'PC o emulación'],
  ]) selection.append(new Option(label, value));
  origin.append(selection);
  actions.append(origin, measure, download);
  const status = element('p');
  status.setAttribute('role', 'status');
  panel.append(title, hint, actions, status);
  anchor.before(panel);

  let active, result;
  function stop(reason) {
    if (!active) return;
    const reading = active;
    active = null;
    clearTimeout(reading.timeout);
    cancelAnimationFrame(reading.animation);
    if (reading.videoCallback !== undefined) video.cancelVideoFrameCallback(reading.videoCallback);
    reading.renderObserver.disconnect();
    reading.visibilityObserver?.disconnect();

    const elapsed = performance.now() - reading.start;
    const measured = intervalSummary(reading.renderTimes);
    const rate = elapsed > 0 ? round(1000 * reading.renderCommits / elapsed) : 0;
    const camera = reading.mode === 'camera' ? {
      resolution: [reading.cameraWidth, reading.cameraHeight],
      clock: reading.mediaTimes.length ? 'browser_media_time' : reading.fallbackTimes.length ? 'browser_current_time' : 'unavailable',
      pts_valid: false,
      samples: intervalSummary(reading.mediaTimes.length ? reading.mediaTimes : reading.fallbackTimes),
      presented_counter_samples: reading.presentedCounters,
      missed_compositor_counter: reading.presentedCounters > 1 ? reading.missed : null,
      capture_time_samples: reading.captureTimes,
    } : null;
    result = {schema:'lsa-mobile-diagnostics/1', source:reading.mode, device_declared:reading.device,
      secure_context:isSecureContext, viewport:reading.viewport, elapsed_ms:round(elapsed), stop_reason:reason,
      browser_animation:intervalSummary(reading.animationTimes),
      avatar:{renderer:reading.renderer,
        policy_hz_start:reading.targetHz, policy_hz_end:reading.lastTargetHz,
        draw_commits:reading.renderCommits, draw_commits_hz:rate, observed_commit_intervals:measured,
        batched_commits:Math.max(0,reading.renderCommits - reading.renderTimes.length),
        exact_source_samples_seen:reading.exactSourceSamples, interpolated_source_samples_seen:reading.interpolatedSamples,
        visibility_samples:reading.visibilitySamples,
        avatar_half_visible_percent:reading.visibilitySamples ? round(100 * reading.visibleSamples / reading.visibilitySamples) : null},
      camera};
    const parts = [reason === 'window_complete' ? 'Medición terminada.' : 'Medición parcial.',
      `${rate} dibujos del avatar por segundo.`];
    if (camera) parts.push(`Cámara ${camera.resolution.join(' × ')}. ${camera.samples.samples} muestras del reloj.`);
    status.textContent = parts.join(' ');
    measure.textContent = 'Iniciar medición';
    selection.disabled = false;
    download.disabled = false;
  }

  function start() {
    const {mode, playing, epoch} = getState();
    const avatar = getAvatar();
    if (!allowedModes.has(mode) || !playing || !avatar) {
      status.textContent = 'Reproducí una toma o abrí la cámara y esperá a ver el avatar.';
      return;
    }
    const targetHz = Number(avatar.dataset.presentationHz) || null;
    const reading = {mode, epoch, start:performance.now(), device:selection.value,
      viewport:[window.innerWidth,window.innerHeight], stream:video.srcObject,
      renderer:avatar.dataset.renderer || 'unknown', targetHz, lastTargetHz:targetHz,
      renderTimes:[], renderCommits:0, lastRevision:Number(avatar.dataset.visualRevision) || 0,
      lastSourceSample:avatar.dataset.sourceTimestampUs, lastInterpolated:avatar.dataset.timestampUs,
      exactSourceSamples:0, interpolatedSamples:0, animationTimes:[], visibilitySamples:0, visibleSamples:0,
      visible:false, mediaTimes:[], fallbackTimes:[], presentedCounters:0, missed:0, captureTimes:0,
      cameraWidth:video.videoWidth, cameraHeight:video.videoHeight};
    active = reading;
    measure.textContent = 'Detener medición';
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
      else if (!state.playing) stop('playback_stopped');
      return active === reading;
    }

    reading.renderObserver = new MutationObserver(() => {
      if (!current()) return;
      const revision = Number(avatar.dataset.visualRevision) || 0;
      if (revision > reading.lastRevision) {
        reading.renderCommits += revision - reading.lastRevision;
        reading.renderTimes.push(performance.now());
        reading.lastRevision = revision;
        reading.lastTargetHz = Number(avatar.dataset.presentationHz) || null;
        if (avatar.dataset.interpolated === 'true') {
          if (avatar.dataset.timestampUs !== reading.lastInterpolated) {
            reading.interpolatedSamples++;
            reading.lastInterpolated = avatar.dataset.timestampUs;
          }
        } else if (avatar.dataset.sourceTimestampUs && avatar.dataset.sourceTimestampUs !== reading.lastSourceSample) {
          reading.exactSourceSamples++;
          reading.lastSourceSample = avatar.dataset.sourceTimestampUs;
        }
      }
    });
    reading.renderObserver.observe(avatar,{attributes:true,attributeFilter:['data-visual-revision']});
    if (typeof IntersectionObserver === 'function') {
      reading.visibilityObserver = new IntersectionObserver(([entry])=>{
        reading.visible = entry.intersectionRatio >= .5;
      },{threshold:[.5]});
      reading.visibilityObserver.observe(stage);
    }

    function videoFrame(now, metadata) {
      if (!current()) return;
      if (Number.isFinite(metadata?.mediaTime)) reading.mediaTimes.push(metadata.mediaTime * 1000);
      if (Number.isSafeInteger(metadata?.presentedFrames)) {
        if (reading.lastCounter !== undefined) reading.missed += Math.max(0,metadata.presentedFrames-reading.lastCounter-1);
        reading.lastCounter = metadata.presentedFrames;
        reading.presentedCounters++;
      }
      if (Number.isFinite(metadata?.captureTime) && metadata.captureTime <= now) reading.captureTimes++;
      reading.videoCallback = video.requestVideoFrameCallback(videoFrame);
    }
    const observeVideo = mode === 'camera' && typeof video.requestVideoFrameCallback === 'function'
      && typeof video.cancelVideoFrameCallback === 'function';
    if (observeVideo) reading.videoCallback = video.requestVideoFrameCallback(videoFrame);

    function loop(now) {
      if (!current()) return;
      reading.animationTimes.push(now);
      if (reading.visibilityObserver) {
        reading.visibilitySamples++;
        if (reading.visible) reading.visibleSamples++;
      }
      if (mode === 'camera' && !observeVideo) {
        const time = video.currentTime * 1000;
        if (Number.isFinite(time) && time !== reading.fallbackTimes.at(-1)) reading.fallbackTimes.push(time);
      }
      reading.animation = requestAnimationFrame(loop);
    }
    reading.animation = requestAnimationFrame(loop);
    reading.timeout = setTimeout(()=>stop('window_complete'),sampleMilliseconds);
  }

  measure.addEventListener('click',()=>active ? stop('manual') : start());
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
