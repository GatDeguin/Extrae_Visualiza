import { Picture, Chart, byId, number, timeLabel } from './viewer.js';
import { TensorView } from './tensor-view.js';
import { decodeAvatarBlock, playAvatar } from './avatar-motion.js';
import { avatarModeFromRoute, createAvatarWorkspace, createStudioBridge } from './studio-bridge.js';
import { createLibrary, referenceSummary, referenceText } from './library-view.js';
import { setupAvatarRecording } from '/explorar/pages/record-viewport.mjs';

const modeLabels = {
  video: ['Extraer puntos', 'Extracción desde video'],
  camera: ['Iniciar webcam', 'Webcam'],
  batch: ['Procesar lote', 'Extracción por lote'],
  convert: ['Regenerar tensores', 'Conversión tensorial'],
  import_h553: ['Importar puntos', 'Importación H553'],
};
const activeStates = new Set(['queued', 'starting', 'running', 'processing', 'recording', 'stopping']);
const reusableStates = new Set(['failed', 'error', 'partial', 'paused', 'cancelled', 'canceled', 'stopped']);
const successStates = new Set(['ok', 'ready', 'completed', 'complete', 'finished', 'skipped', 'cached', 'saved', 'succeeded', 'done', 'verified', 'reused']);
const state = {
  mode: 'video',
  view: null,
  package: null,
  frame: null,
  slot: 0,
  job: null,
  follow: false,
  lastInput: null,
  starting: false,
  playing: false,
  playbackVersion: 0,
  generation: 0,
};
const picture = new Picture();
const chart = new Chart(slot => navigate(slot));
const tensor = new TensorView(request);
const studio = createStudioBridge(byId('pane-manus'),{mount:byId('model3d-mount'),getModel:()=>state.model,
  onPoint:slot=>{if(picture.selected!==slot)picture.selectPoint(slot);}});
byId('picture').addEventListener('avatar-point',event=>studio.setPoint(event.detail));
const renderLibrary = createLibrary(byId, openPackage, formatPackage);
const views = ['video', 'model', 'tensor'];
const publicViews = { video: 'video', model: 'avatar', tensor: 'tensors' };
const initialRoute = new URL(window.location.href).searchParams;
let avatarMode=avatarModeFromRoute(initialRoute);
const showAvatarMode=createAvatarWorkspace(byId('avatar-workspace'),selectAvatarMode);
const showsModel=()=>state.view==='model' && avatarMode!=='personaje';
const showsStudio=()=>state.view==='model' && avatarMode!=='puntos';
let avatarAnalysis;
let analysisLoading;
let analyzedSource;
let analyzedInput;
let analyzedFrame;
const recorder=setupAvatarRecording({getMode:()=>avatarMode,getModel:()=>state.model,studio,
  caption:()=>({frameIndex:String(state.frame?.frame_index??''),timestampUs:String(state.frame?.timestamp_us??''),text:byId('caption-text').textContent}),
  captionNode:byId('caption-text'),button:byId('record-avatar'),status:byId('record-status')});

function selectAvatarMode(mode){
  if(avatarMode===mode)return;
  recorder.stop();
  const resume=state.playing;
  if(resume)setPlaying(false,0,false);
  avatarMode=mode;
  showAvatarMode(mode);
  studio.setVisible(showsStudio());
  renderModel({resize:true});
  renderCaptions();
  updateRoute();
  if(resume)setPlaying(true);
}

function endpoint(path, params = {}) {
  const query = new URLSearchParams(params).toString();
  return `/api/${path}${query ? `?${query}` : ''}`;
}

async function request(path, { params, value, signal, body, binary = false } = {}) {
  const sending = value !== undefined || body !== undefined;
  const response = await fetch(endpoint(path, params), {
    method: sending ? 'POST' : 'GET',
    body: value === undefined ? body : JSON.stringify(value),
    headers: value === undefined ? {} : { 'Content-Type': 'application/json' },
    signal,
    cache: 'no-store',
  });
  if (response.ok && binary) return response.arrayBuffer();
  const output = await response.json().catch(() => null);
  if (!response.ok) {
    const error = output?.error?.message ?? output?.error ?? output?.message;
    throw new Error(typeof error === 'string' ? error : `El motor local devolvió ${response.status}.`);
  }
  return output;
}

function status(message, kind = 'ok') {
  const label = byId('connection');
  label.dataset.state = kind;
  if (label.textContent !== message) label.textContent = message;
}

function showError(message = '') {
  byId('form-message').hidden = !message;
  byId('form-message').textContent = message;
}

function updateRoute() {
  const url = new URL(window.location.href);
  if (state.package) url.searchParams.set('package', state.package.id);
  else url.searchParams.delete('package');
  if (state.view === 'video') url.searchParams.delete('view');
  else url.searchParams.set('view', publicViews[state.view]);
  if(state.view==='model')url.searchParams.set('modo',avatarMode);
  else url.searchParams.delete('modo');
  if (url.href !== window.location.href) window.history.replaceState(null, '', url);
}

// Both scenes consume the same solved observation. Keep it outside the raw
// frame used by the image, the tensor inspector and dataset exports.
function currentAvatarFrame() {
  const input = state.frame;
  if (!avatarAnalysis) return input;
  const source = state.package?.id ?? (state.follow ? state.job?.current_name ?? state.job?.id : null);
  if (!input || analyzedSource !== source) {
    avatarAnalysis.solver.reset();
    analyzedInput = null;
    analyzedFrame = null;
    analyzedSource = source;
  }
  if (input && analyzedInput !== input) {
    const derivative = input.avatar_derivative ?? avatarAnalysis.solver.update(input, avatarAnalysis.projectFrame(input, 'avatar').positions);
    analyzedFrame = {...input, avatar_derivative: derivative, anthropometry: derivative.anthropometry};
    analyzedInput = input;
  }
  return analyzedFrame;
}

function loadAvatarAnalysis() {
  if (analysisLoading) return;
  analysisLoading = Promise.all([import('./pose-derivatives.js'), import('./model3d.js')])
    .then(([{createPoseDerivatives}, {projectFrame}]) => {
      avatarAnalysis = {solver: createPoseDerivatives(), projectFrame};
      if (avatarView()) {
        renderModel();
        renderCaptions();
      }
    }).catch(() => {
      analysisLoading = null;
      status('No se pudo cargar el ajuste anatómico compartido.', 'error');
    });
}

function renderModel({ resize = false } = {}) {
  if (!showsModel()) return;
  const message = byId('model3d-message');
  if (state.model) {
    message.hidden = true;
    state.model.update(currentAvatarFrame(), state.topology);
    if (resize) state.model.resize();
    return;
  }
  if (state.modelLoading || state.modelUnavailable) return;
  message.hidden = false;
  message.textContent = 'Cargando el avatar 3D…';
  state.modelLoading = import('./model3d.js').then(({ createModel3D }) => {
    return createModel3D(byId('model3d-mount'));
  }).then(model => {
    state.model = model;
    studio.syncModel();
    renderModel({ resize: true });
  }).catch(() => {
    state.modelUnavailable = true;
    message.textContent = 'El avatar 3D no está disponible en esta sesión. Podés revisar el mismo cuadro en Video y puntos.';
  }).finally(() => {
    state.modelLoading = null;
  });
}

function setView(view, { focus = false, syncUrl = true } = {}) {
  if (!views.includes(view)) return;
  if (state.view === view) {
    if (focus) byId(`tab-${view}`).focus();
    return;
  }
  const pendingSlot = picture.imageRequest && state.package && state.slot !== state.frame?.index
    ? state.slot : null;
  const resume = state.playing && state.view !== view;
  if(state.view==='model')recorder.stop();
  if (resume) setPlaying(false, 0, false);
  state.view = view;
  for (const name of views) {
    const selected = name === view;
    const tab = byId(`tab-${name}`);
    tab.setAttribute('aria-selected', String(selected));
    tab.tabIndex = selected ? 0 : -1;
    byId(`pane-${name}`).hidden = !selected;
    if (selected && focus) tab.focus();
  }
  byId('video-overlays').hidden = view !== 'video';
  byId('layer-details').hidden = view !== 'video';
  tensor.open(view === 'tensor');
  if (view === 'video') picture.setFrame(state.frame, state.imageUrl);
  else picture.setFrame(state.frame);
  showAvatarMode(avatarMode);
  studio.setVisible(showsStudio());
  if (view === 'model') {
    loadAvatarAnalysis();
    renderModel({ resize: true });
  }
  ensureCurves();
  renderCaptions();
  if (resume) setPlaying(true);
  else if (pendingSlot !== null) navigate(pendingSlot);
  if (syncUrl) updateRoute();
}

function arraysEqual(previous, next) {
  return previous === JSON.stringify(next);
}

function isActive(job = state.job) {
  return Boolean(job && activeStates.has(job.state));
}

function setMode(mode) {
  state.mode = mode;
  showError();
  document.querySelectorAll('[data-mode]').forEach(button => {
    button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    byId(`${button.dataset.mode}-fields`).hidden = button.dataset.mode !== mode;
  });
  byId('roi-fields').hidden = mode === 'batch';
  byId('reference-fields').hidden = mode !== 'video';
  byId('start').textContent = modeLabels[mode][0];
  syncButtons();
}

function syncButtons() {
  const busy = isActive();
  byId('start').disabled = busy || state.starting;
  byId('stop').hidden = !busy;
  byId('stop').disabled = state.job?.state === 'stopping';
  byId('stop').textContent = state.job?.mode === 'batch' ? 'Pausar lote' : state.job?.mode === 'camera' ? 'Detener y guardar puntos' : 'Detener';
  byId('follow-job').hidden = !state.job?.latest || !busy || state.follow;
  byId('convert').disabled = busy || state.starting;
  byId('legacy-form').querySelector('button').disabled = busy || state.starting;
  byId('retry').disabled = busy || state.starting;
  const available = Number(state.package?.frames) > 0;
  const max = available ? state.package.frames - 1 : 0;
  byId('seek').disabled = !available || max === 0;
  byId('seek').max = String(max);
  byId('seek').value = String(state.slot);
  byId('speed').disabled = !available || max === 0;
  byId('play').disabled = !available || max === 0;
  byId('back').disabled = !available || state.slot <= 0;
  byId('next').disabled = !available || state.slot >= max;
  byId('play').textContent = state.playing ? 'Ⅱ' : '▶';
  const playbackAction = state.playing ? 'Pausar reproducción' : 'Reproducir';
  byId('play').setAttribute('aria-label', playbackAction);
  byId('play').title = playbackAction;
}

function parsedPaths(entered) {
  return entered.split(/\r?\n/).map(text => text.trim().replace(/^"([^"]+)"$/, '$1')).filter(Boolean);
}

function optionalRoi() {
  const raw = byId('roi').value.trim();
  if (!raw || state.mode === 'batch') return undefined;
  const fields = raw.split(',').map(value => value.trim());
  const coordinates = fields.map(Number);
  const [left, top, right, bottom] = coordinates;
  if (fields.length !== 4 || fields.some(value => !/^\d+$/.test(value))
      || coordinates.some(value => !Number.isSafeInteger(value)) || left >= right || top >= bottom) {
    throw new Error('Ingresá cuatro coordenadas enteras de un recorte válido.');
  }
  return coordinates;
}

async function importSelected(input) {
  const paths = [];
  const files = [...input.files];
  for (const [index, file] of files.entries()) {
    status(`Preparando archivo local ${index + 1} de ${files.length}`);
    const result = await request('input', { params: { name: file.name }, body: file });
    if (!result?.path) throw new Error('El motor local no devolvió la ruta del archivo.');
    paths.push(result.path);
  }
  return paths;
}

async function readSource() {
  const { mode } = state;
  const roi = optionalRoi();
  const options = { profile: byId('profile').value, convert: !byId('points-only').checked };
  if (mode === 'camera') {
    const raw = byId('camera-index').value;
    const camera = Number(raw);
    if (!/^[0-9]+$/.test(raw) || camera > 32) throw new Error('Ingresá un índice de cámara de 0 a 32.');
    return { ...options, mode, paths: [], camera, roi };
  }
  if (mode === 'video') {
    const entered = parsedPaths(byId('video-path').value);
    const paths = entered.length ? entered : await importSelected(byId('video-input'));
    if (paths.length !== 1) throw new Error('Elegí un video o ingresá una ruta local.');
    const subtitle = byId('subtitle').value;
    return {
      ...options, mode, paths, roi, track_receipt: byId('track-receipt').value.trim() || undefined,
      subtitle: subtitle.trim() ? subtitle : undefined,
    };
  }
  const batch_manifest = byId('batch-manifest').value.trim();
  const paths = parsedPaths(byId('batch-paths').value).concat(await importSelected(byId('batch-input')));
  if (!paths.length && !batch_manifest) throw new Error('Indicá una ruta, seleccioná videos o ingresá un manifiesto.');
  return { ...options, mode, paths, batch_manifest: batch_manifest || undefined };
}

function formatPackage(item) {
  return [
    `${number(item.frames, 0)} cuadros`,
    item.has_tensors ? 'Tensores' : 'Puntos',
    item.has_video ? 'Video disponible' : 'Vista de esqueleto',
  ].join(' · ');
}

function renderPackages(packages) {
  renderLibrary(packages, state.package?.id);
}

function renderJob(job) {
  byId('job-panel').hidden = !job;
  if (!job) return;
  const message = job.message || modeLabels[job.mode]?.[1] || 'Proceso en curso';
  if (byId('job-message').textContent !== message) byId('job-message').textContent = message;
  const progress = byId('job-progress');
  const frames = Number(job.processed ?? 0);
  const done = (job.results ?? []).length;
  const total = Number(job.total ?? 0);
  if (total > 0) {
    progress.max = total;
    progress.value = done;
  } else if (isActive(job)) progress.removeAttribute('value');
  else {
    progress.max = 1;
    progress.value = 1;
  }
  byId('job-count').textContent = [job.mode === 'batch' && total > 0 ? `${done} / ${total} clips` : '',
    frames > 0 ? `${frames} cuadros` : ''].filter(Boolean).join(' · ');
  byId('retry').hidden = !state.lastInput || (!reusableStates.has(job.state)
    && !(job.results ?? []).some(result => reusableStates.has(result.state)));
  const results = job.results ?? [];
  if (arraysEqual(state.resultDigest, results)) return;
  state.resultDigest = JSON.stringify(results);
  byId('job-results').replaceChildren(...results.map(entry => {
    const li = document.createElement('li');
    li.dataset.state = reusableStates.has(entry.state) ? 'failed' : entry.state ?? '';
    const label = entry.name || entry.id || 'Archivo';
    if (entry.id && (successStates.has(entry.state) || entry.frames > 0)) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.addEventListener('click', () => openPackage(entry.id, { focus: true }));
      li.append(button);
    } else li.textContent = [label, entry.message].filter(Boolean).join(' · ');
    return li;
  }));
}

function showFrame(frame, imageUrl, onPresent) {
  const commit = () => commitFrame(frame, imageUrl, onPresent);
  if (!frame?.playbackOnly) return picture.setFrame(frame, state.view === 'video' ? imageUrl : null, commit);
  if (state.inspectorVisible && picture.selected !== null) {
    picture.frame = frame;
    picture.inspect();
  }
  commit();
  return true;
}

function commitFrame(frame, imageUrl, onPresent) {
  state.frame = frame;
  state.imageUrl = imageUrl;
  onPresent?.();
  if (state.view === 'model') renderModel();
  tensor.context(state.package, state.slot, frame);
  byId('frame-meta').hidden = !frame;
  byId('view-size').textContent = frame ? `${frame.width} × ${frame.height}` : '';
  byId('view-segment').textContent = frame && frame.segment_id != null ? `Tramo ${frame.segment_id}` : '';
  byId('view-segment').hidden = !frame || frame.segment_id == null;
  byId('time').textContent = timeLabel(frame?.timestamp_us);
  byId('time').title = frame ? `Cuadro ${frame.index}` : '';
  byId('seek').setAttribute('aria-valuetext', frame ? `Cuadro ${state.slot}, ${timeLabel(frame.timestamp_us)}` : 'Sin cuadro');
  renderCaptions();
}

function clearMediaRequests() {
  picture.cancelPending();
  state.archiveRequest?.abort();
  state.frameRequest?.abort();
  state.curveRequest?.abort();
  state.curvePackage = null;
  state.curves = null;
  state.captionRequest?.abort();
  state.captionTrack = null;
  renderCaptions();
}

function renderCaptions() {
  const cues = state.captionTrack?.cues ?? [];
  const time = state.frame?.timestamp_us;
  const visible = state.view !== 'tensor' && state.package && cues.length && Number.isFinite(time)
    && byId('captions-enabled').checked;
  byId('subtitle-controls').hidden = state.view === 'tensor' || !state.package;
  byId('captions-enabled').disabled = cues.length === 0;
  const text = visible ? cues.filter(cue => cue.start_us <= time && time < cue.end_us)
    .map(cue => cue.text).join('\n') : '';
  const paragraph = byId('caption-text');
  if (paragraph.textContent !== text) paragraph.textContent = text;
  byId('caption-band').hidden = !visible;
  const source = state.package?.name ?? state.package?.id
    ?? (state.follow ? state.job?.current_name ?? modeLabels[state.job?.mode]?.[1] : '');
  const advancing=Boolean((state.playing && state.frame?.playbackOnly) || (state.follow && isActive()));
  studio.update(avatarView() ? currentAvatarFrame() : state.frame, source ?? '', text, advancing, state.package?.id ?? source);
}

function publishCaptions(track) {
  state.captionTrack = track;
  const count = track?.cues?.length ?? 0;
  const published = /publish|publica/i.test(track?.source ?? '');
  const title = track?.name || (published ? 'Subtítulos publicados' : 'Pista del paquete');
  byId('caption-status').textContent = count ? `${title} · ${number(count, 0)} ${count === 1 ? 'intervalo' : 'intervalos'}`
    : 'Este paquete todavía no tiene subtítulos.';
  renderCaptions();
}

async function loadCaptions(item) {
  state.captionRequest?.abort();
  const controller = new AbortController();
  state.captionRequest = controller;
  byId('caption-status').textContent = 'Cargando la pista…';
  byId('caption-error').hidden = true;
  try {
    const track = await request('subtitles', { params: { id: item.id }, signal: controller.signal });
    if (!controller.signal.aborted) publishCaptions(track);
  } catch (error) {
    if (error.name !== 'AbortError') publishCaptions(null);
  }
}

async function attachCaptions(event) {
  event.preventDefault();
  const item = state.package;
  const file = byId('caption-file').files[0];
  if (!item || !file) return;
  const errorLabel = byId('caption-error');
  errorLabel.hidden = true;
  const format = file.name.split('.').at(-1).toLowerCase();
  if (!['srt', 'vtt'].includes(format)) {
    errorLabel.textContent = 'Elegí un archivo con extensión .srt o .vtt.';
    errorLabel.hidden = false;
    return;
  }
  const offset = Number(byId('caption-offset').value || 0);
  if (!Number.isSafeInteger(offset)) {
    errorLabel.textContent = 'Ingresá un desfase en milisegundos enteros.';
    errorLabel.hidden = false;
    return;
  }
  const button = event.currentTarget.querySelector('button');
  button.disabled = true;
  state.captionRequest?.abort();
  const controller = new AbortController();
  state.captionRequest = controller;
  try {
    const data = await file.arrayBuffer();
    let text;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(data); }
    catch { text = new TextDecoder('windows-1252').decode(data); }
    if (controller.signal.aborted) return;
    const track = await request('subtitles', { params: { id: item.id }, signal: controller.signal,
      value: { text, format, name: file.name, offset_ms: offset } });
    if (!controller.signal.aborted) publishCaptions(track);
  } catch (error) {
    if (error.name !== 'AbortError') {
      errorLabel.textContent = error.message;
      errorLabel.hidden = false;
    }
  } finally {
    button.disabled = false;
  }
}

function followJob() {
  recorder.stop();
  setPlaying(false, 0, false);
  clearMediaRequests();
  state.follow = true;
  state.package = null;
  byId('view-reference').hidden = true;
  byId('web-sequence').hidden = true;
  updateRoute();
  state.slot = 0;
  chart.setCurves(null, 'Las curvas se habilitan al guardar los tensores.');
  byId('export-panel').hidden = true;
  const label = modeLabels[state.job?.mode ?? state.mode]?.[1] ?? 'Extracción en curso';
  byId('view-name').textContent = label;
  byId('stage-label').textContent = 'Esperando el primer cuadro…';
  showFrame(null);
  renderLive(state.job);
  renderPackages(state.packages ?? []);
  syncButtons();
}

function renderLive(job) {
  const frame = job?.latest;
  if (!state.follow || !frame || picture.imageRequest) return;
  const previous = state.frame;
  if (frame.index === previous?.index && frame.timestamp_us === previous?.timestamp_us) return;
  byId('view-name').textContent = job.current_name ?? modeLabels[job.mode]?.[1] ?? 'Extracción en curso';
  showFrame(frame, endpoint('live-image', { index: frame.index, time: frame.timestamp_us }));
}

function selectSavedPackage(job, packages) {
  const ids = new Set(packages.map(item => item.id));
  return (job?.results ?? []).findLast(entry => ids.has(entry.id))?.id
    ?? (ids.has(job?.output_id) ? job.output_id : null)
    ?? packages.find(item => !state.preJobPackages?.has(item.id))?.id;
}

async function refresh() {
  if (state.polling) return;
  state.polling = true;
  const generation = state.generation;
  try {
    const result = await request('state', { params: { summary: '1' } });
    if (generation !== state.generation) return;
    const previous = state.job;
    state.job = result?.job ?? null;
    const active = isActive();
    if (!state.packages || state.libraryVersion !== result.library_version || state.reloadLibrary
        || activeStates.has(previous?.state) && !active) {
      state.reloadLibrary = false;
      const library = await request('library');
      if (generation !== state.generation) return;
      state.packages = library.packages;
      state.libraryVersion = result.library_version;
    }
    if (!state.starting) {
      const wifi = document.body.classList.contains('wifi-view');
      status(wifi ? 'Visor por Wi-Fi' : active ? 'Procesando en este equipo' : 'Motor local conectado');
    }
    renderPackages(state.packages);
    renderJob(state.job);
    if (state.follow && active) renderLive(state.job);
    if (state.follow && state.job && !active && !state.starting) {
      const saved = selectSavedPackage(state.job, state.packages);
      if (saved) {
        await openPackage(saved);
      } else if (previous?.state !== state.job.state || !state.frame) {
        state.follow = false;
        const message = state.job.message || 'La captura terminó.';
        byId('view-name').textContent = message;
        byId('stage-label').textContent = 'Elegí otro video o revisá los paquetes.';
      }
    }
    if (state.pendingConversion && state.job?.mode === 'convert' && !active && !state.starting) {
      const { id, slot } = state.pendingConversion;
      state.pendingConversion = null;
      if (state.job.state === 'complete' && state.package?.id === id) await openPackage(id, { slot });
    }
    syncButtons();
  } catch {
    status('Motor local no disponible', 'failed');
  } finally {
    state.polling = false;
  }
}

async function start(readArgs) {
  if (state.starting || isActive()) return;
  state.starting = true;
  state.generation += 1;
  showError();
  syncButtons();
  try {
    const payload = await readArgs();
    state.preJobPackages = new Set((state.packages ?? []).map(item => item.id));
    await request('start', { value: payload });
    state.generation += 1;
    state.lastInput = payload;
    state.job = { mode: payload.mode, state: 'queued', message: 'Preparando el proceso…', processed: 0, results: [] };
    if (['video', 'camera', 'batch'].includes(payload.mode)) followJob();
    else if (payload.mode === 'convert') {
      state.pendingConversion = { id: payload.package_id, slot: state.slot };
    } else if (payload.mode === 'import_h553') {
      clearMediaRequests();
      state.follow = true;
      byId('stage-label').textContent = 'Preparando la importación…';
    }
    renderJob(state.job);
  } catch (error) {
    showError(error.message);
  } finally {
    state.starting = false;
    syncButtons();
    refresh();
  }
}

function exportsFor(item) {
  byId('export-panel').hidden = false;
  byId('range-form').hidden = !(item.frames > 0);
  byId('range-start').max = String(Math.max(0, item.frames - 1));
  byId('range-start').value = '0';
  byId('range-end').max = String(item.frames);
  byId('range-end').value = String(item.frames);
  const files = [['manifest', 'Manifiesto'], ['points', 'Puntos']];
  if (item.has_tensors) files.push(['tensors', 'Tensores'], ['spaces', 'Espacios tensoriales']);
  if (item.has_dataset || item.dataset) files.push(['dataset', item.library?.task === 'isolated_sign' ? 'Índice con etiqueta' : 'Índice con texto']);
  byId('downloads').replaceChildren(...files.map(([file, name]) => {
    const link = document.createElement('a');
    link.className = 'download';
    link.href = endpoint('download', { id: item.id, file });
    link.textContent = name;
    link.download = '';
    return link;
  }));
}

async function loadCurves(item) {
  chart.setCurves(null, item.has_tensors ? 'Cargando las series tensoriales…' : 'Regenerá los tensores para explorar estas series.');
  state.curves = null;
  if (!item.has_tensors) return;
  const controller = new AbortController();
  state.curveRequest = controller;
  try {
    const data = await request('curves', { params: { id: item.id }, signal: controller.signal });
    if (controller.signal.aborted) return;
    state.curves = data;
    chart.setCurves(data, 'El paquete no contiene series de energía.');
    chart.setFrame(state.slot, state.frame);
  } catch (error) {
    if (error.name !== 'AbortError') chart.setCurves(null, error.message);
  }
}

function avatarView() {
  return state.view === 'model';
}

function ensureCurves() {
  const item = state.package;
  if (!item || state.curvePackage === item || avatarView() && !state.chartVisible) return;
  state.curvePackage = item;
  loadCurves(item);
}

new IntersectionObserver(([entry]) => {
  state.chartVisible = entry.isIntersecting;
  if (state.chartVisible) {
    ensureCurves();
    chart.setFrame(state.slot, state.frame);
  }
}).observe(byId('energy-title').parentElement);

new IntersectionObserver(([entry]) => {
  state.inspectorVisible = entry.isIntersecting;
}).observe(byId('point-title').parentElement);

async function openPackage(id, { focus = false, slot = 0, view } = {}) {
  if(id!==state.package?.id)recorder.stop();
  setPlaying(false, 0, false);
  clearMediaRequests();
  state.follow = false;
  const controller = new AbortController();
  state.archiveRequest = controller;
  byId('view-name').textContent = 'Abriendo paquete…';
  try {
    const item = await request('package', { params: { id }, signal: controller.signal });
    if (controller.signal.aborted) return;
    const changedPackage = state.package?.id !== item.id;
    state.package = item;
    state.slot = 0;
    if (changedPackage) showFrame(null);
    if (view) setView(view, { syncUrl: false });
    updateRoute();
    byId('view-name').textContent = item.name ?? id;
    const reference = byId('view-reference');
    reference.textContent = [referenceSummary(item.library), referenceText(item.library)].filter(Boolean).join('\n');
    reference.hidden = !reference.textContent;
    const sequence = byId('web-sequence');
    sequence.hidden = !item.has_dataset || !['LSA64', 'LSA-T'].includes(item.library?.corpus)
      || !['train', 'dev', 'test'].includes(item.library?.official_split);
    sequence.href = endpoint('web-sequence', { id });
    exportsFor(item);
    renderPackages(state.packages ?? []);
    chart.setCurves(null, 'Abriendo las series del paquete…');
    ensureCurves();
    loadCaptions(item);
    await navigate(slot);
    if (focus && !controller.signal.aborted) byId('viewer').focus({ preventScroll: !window.matchMedia('(max-width: 700px)').matches });
  } catch (error) {
    if (error.name === 'AbortError') return;
    byId('view-name').textContent = error.message;
    if (!state.package) {
      showFrame(null);
      byId('stage-label').textContent = 'No se pudo abrir el paquete.';
    }
  }
}

async function navigate(slot, { playback = false } = {}) {
  const item = state.package;
  if (!item?.frames) return false;
  if (!playback) setPlaying(false, 0, false);
  const target = Math.max(0, Math.min(item.frames - 1, Number(slot)));
  state.frameRequest?.abort();
  picture.cancelPending();
  const controller = new AbortController();
  state.frameRequest = controller;
  if (!playback) state.slot = target;
  if (state.view === 'tensor') tensor.context(item, target, null);
  syncButtons();
  try {
    const frame = await request('frame', { params: { id: item.id, index: target }, signal: controller.signal });
    if (controller.signal.aborted) return false;
    return await presentFrame(item, target, frame);
  } catch (error) {
    if (error.name !== 'AbortError') {
      showFrame(null);
      byId('stage-label').textContent = error.message;
    }
    return false;
  }
}

function presentFrame(item, index, frame) {
  const url = item.has_video ? endpoint('image', { id: item.id, index }) : null;
  return showFrame(frame, url, () => {
    state.slot = index;
    if (!frame.playbackOnly) byId('view-name').textContent = item.name ?? item.id;
    if (state.chartVisible || !frame.playbackOnly) chart.setFrame(index, frame);
    if (!frame.playbackOnly) syncButtons();
    else {
      byId('seek').value = String(index);
      byId('back').disabled = index <= 0;
      byId('next').disabled = index >= item.frames - 1;
    }
  });
}

function frameDuration(item, slot) {
  const timestamps = item.timestamps_us
    ?? (state.curves?.timestamps_us?.length === item.frames ? state.curves.timestamps_us : null);
  const exact = timestamps?.[slot + 1] - timestamps?.[slot];
  if (Number.isFinite(exact) && exact > 0) return exact / 1000;
  if (item.fps > 0) return 1000 / item.fps;
  if (item.duration_us > 0 && item.frames > 1) return item.duration_us / ((item.frames - 1) * 1000);
  return 1000 / 30;
}

function setPlaying(playing, previousFrameCost = 0, restoreDetails = true) {
  if (state.playing && !playing) {
    state.frameRequest?.abort();
    picture.cancelPending();
  }
  const version = ++state.playbackVersion;
  clearTimeout(state.playTimer);
  state.playStartController?.abort();
  state.playStartController = null;
  const avatarWasPlaying = Boolean(state.stopAvatar);
  state.stopAvatar?.();
  state.stopAvatar = null;
  state.playing = playing;
  syncButtons();
  if (!playing || !state.package?.frames) {
    if (avatarWasPlaying && showsStudio()) renderCaptions();
    if (avatarWasPlaying) renderModel();
    if (avatarWasPlaying && restoreDetails && state.frame?.playbackOnly) {
      navigate(state.slot, {playback: true});
    }
    return;
  }
  const item = state.package;
  const current = state.slot;
  if (current >= item.frames - 1 || state.frame?.index !== current) {
    const index = current >= item.frames - 1 ? 0 : current;
    const controller = new AbortController();
    state.frameRequest?.abort();
    state.playStartController = controller;
    request('frame', { params: { id: item.id, index }, signal: controller.signal }).then(async frame => {
      if (version !== state.playbackVersion || controller.signal.aborted) return;
      if (await presentFrame(item, index, frame) && version === state.playbackVersion) setPlaying(true);
    }).catch(error => {
      if (error.name === 'AbortError' || version !== state.playbackVersion) return;
      setPlaying(false);
      byId('view-name').textContent = error.message;
    });
    return;
  }
  const speed = Number(byId('speed').value);
  if (avatarView() && state.frame) {
    state.frameRequest?.abort();
    const manus = showsStudio();
    const links = showsModel() && state.model?.usesRelations?.() ? 1 : 0;
    state.stopAvatar = playAvatar({
      frame: state.frame, length: item.frames, speed,
      // MANUS receives source observations on commit, at the original timestamps.
      minInterpolationInterval: manus ? Infinity : window.matchMedia('(max-width: 700px), (pointer: coarse)').matches ? 45 : 0,
      maxCatchUpMs: manus ? 250 : Infinity,
      readFrames: async (start, end, signal) => {
        const block = await request('avatar-frames', {
          params: {id: item.id, start, end, links}, signal, binary: true,
        });
        return decodeAvatarBlock(block);
      },
      frameDuration: index => frameDuration(item, index),
      draw: frame => state.model?.update(frame, state.topology),
      commit: frame => presentFrame(item, frame.index, frame),
      finish: error => {
        setPlaying(false);
        if (error) byId('view-name').textContent = error.message;
      },
    });
    return;
  }
  const interval = frameDuration(item, current) / speed;
  state.playTimer = window.setTimeout(async () => {
    const next = current + 1;
    const before = performance.now();
    const ok = await navigate(next, { playback: true });
    const frameCost = performance.now() - before;
    if (version === state.playbackVersion) setPlaying(ok && next < item.frames - 1, frameCost);
  }, Math.max(0, interval - previousFrameCost));
}

document.querySelectorAll('[data-mode]').forEach(button => button.addEventListener('click', () => setMode(button.dataset.mode)));
document.querySelectorAll('[data-view]').forEach(tab => {
  tab.addEventListener('click', () => setView(tab.dataset.view));
  tab.addEventListener('keydown', event => {
    const current = views.indexOf(tab.dataset.view);
    const next = {
      ArrowRight: views[(current + 1) % views.length], ArrowLeft: views[(current + views.length - 1) % views.length],
      Home: views[0], End: views.at(-1),
    }[event.key];
    if (!next) return;
    event.preventDefault();
    setView(next, { focus: true });
  });
});
byId('source-form').addEventListener('submit', event => {
  event.preventDefault();
  start(readSource);
});
byId('legacy-form').addEventListener('submit', event => {
  event.preventDefault();
  start(() => ({
    mode: 'import_h553',
    paths: [byId('kp79-path').value.trim(), byId('h553-path').value.trim()],
    receipt: byId('legacy-receipt').value.trim(),
    video_path: byId('legacy-video').value.trim() || undefined,
  }));
});
byId('stop').addEventListener('click', async () => {
  try {
    await request('stop', { value: {} });
    refresh();
  } catch (error) {
    showError(error.message);
  }
});
byId('retry').addEventListener('click', () => start(() => state.lastInput));
byId('reload').addEventListener('click', () => { state.reloadLibrary = true; refresh(); });
byId('follow-job').addEventListener('click', followJob);
byId('back').addEventListener('click', () => navigate(state.slot - 1));
byId('next').addEventListener('click', () => navigate(state.slot + 1));
byId('play').addEventListener('click', () => setPlaying(!state.playing));
byId('seek').addEventListener('input', event => navigate(Number(event.target.value)));
byId('speed').addEventListener('change', () => setPlaying(state.playing));
byId('model3d-mount').addEventListener('avatar-relations-change', () => {
  if (state.playing && state.view === 'model') setPlaying(true);
});
byId('point-form').addEventListener('submit', () => {
  if (state.playing && avatarView()) setPlaying(false);
}, true);
byId('captions-enabled').addEventListener('change', renderCaptions);
byId('caption-form').addEventListener('submit', attachCaptions);
byId('picture').addEventListener('keydown', event => {
  if (!state.package?.frames) return;
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
    event.preventDefault();
    navigate(state.slot + (event.key === 'ArrowLeft' ? -1 : 1));
  } else if (event.key === ' ') {
    event.preventDefault();
    setPlaying(!state.playing);
  }
});
byId('convert').addEventListener('click', () => {
  const item = state.package;
  if (!item) return;
  start(() => ({ mode: 'convert', paths: [], package_id: item.id }));
});
byId('range-form').addEventListener('submit', event => {
  event.preventDefault();
  const start = Number(byId('range-start').value);
  const end = Number(byId('range-end').value);
  if (!state.package || end <= start) {
    byId('range-end').setCustomValidity('El final excluido tiene que ser posterior al inicio.');
    byId('range-end').reportValidity();
    return;
  }
  const link = document.createElement('a');
  link.href = endpoint('download', { id: state.package.id, file: 'interval', start, end });
  link.download = '';
  link.click();
});
byId('range-form').addEventListener('input', () => byId('range-end').setCustomValidity(''));

async function initialize() {
  setMode('video');
  const routeView = initialRoute.get('view')==='manus' ? 'model'
    : Object.keys(publicViews).find(key => publicViews[key] === initialRoute.get('view'));
  setView(routeView ?? 'video', { syncUrl: false });
  try {
    const topology = await request('topology');
    state.topology = topology;
    picture.setTopology(topology);
    if (state.model && state.view === 'model') renderModel();
  } catch (error) {
    showError(error.message);
  }
  const routePackage = initialRoute.get('package');
  if (routePackage) await openPackage(routePackage);
  async function poll() {
    await refresh();
    const wifi = document.body.classList.contains('wifi-view');
    window.setTimeout(poll, wifi ? 5000 : isActive() ? 125 : 700);
  }
  poll();
}
initialize();
window.addEventListener('pagehide', event => {
  recorder.stop(true);
  setPlaying(false, 0, false);
  if (!event.persisted) state.model?.dispose();
});
