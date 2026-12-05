export const byId = id => document.getElementById(id);
export const number = (value, digits = 3) => Number.isFinite(value)
  ? value.toLocaleString('es-AR', { maximumFractionDigits: digits })
  : '—';

const fixedNames = {
  body: 'Cuerpo', pose: 'Cuerpo', face: 'Malla facial', head: 'Cabeza',
  left_hand: 'Mano izquierda', hand_left: 'Mano izquierda',
  right_hand: 'Mano derecha', hand_right: 'Mano derecha',
  lips: 'Labios', mouth: 'Boca', outer_lips: 'Labios exteriores', inner_lips: 'Labios interiores',
  left_eye: 'Ojo izquierdo', right_eye: 'Ojo derecho', eye_left: 'Ojo izquierdo', eye_right: 'Ojo derecho',
  left_iris: 'Iris izquierdo', right_iris: 'Iris derecho', iris_left: 'Iris izquierdo', iris_right: 'Iris derecho',
  left_brow: 'Ceja izquierda', right_brow: 'Ceja derecha', brow_left: 'Ceja izquierda', brow_right: 'Ceja derecha',
  left_cheek: 'Mejilla izquierda', right_cheek: 'Mejilla derecha',
  nose: 'Nariz', jaw: 'Mandíbula', chin: 'Mentón', torso: 'Torso', face_oval: 'Óvalo facial',
  foot_left: 'Pie izquierdo', foot_right: 'Pie derecho', head_pose: 'Anclas de cabeza',
  hips: 'Caderas', lip_corners: 'Comisuras', shoulders: 'Hombros', temple_left: 'Sien izquierda',
  temple_right: 'Sien derecha', hand_hand: 'Entre manos',
};
const words = {
  left: 'izquierda', right: 'derecha', eye: 'ojo', iris: 'iris', brow: 'ceja',
  mouth: 'boca', lip: 'labio', lips: 'labios', face: 'cara', pose: 'cuerpo', body: 'cuerpo',
  hand: 'mano', palm: 'palma', thumb: 'pulgar', index: 'índice', middle: 'medio',
  ring: 'anular', pinky: 'meñique', little: 'meñique', arm: 'brazo', leg: 'pierna',
  shoulder: 'hombro', forehead: 'frente', cheek: 'mejilla', upper: 'superior', lower: 'inferior',
  inner: 'interior', outer: 'exterior', nose: 'nariz', jaw: 'mandíbula', chin: 'mentón',
  motion: 'movimiento', movement: 'movimiento', deformation: 'deformación', structure: 'estructura', speed: 'velocidad', graph: 'grafo',
  energy: 'energía', between: 'entre', relation: 'relación',
};
const tones = ['#83dec9', '#ffd38c', '#c7b8ff', '#82c4ff', '#f29fbf', '#a8de83'];
const layerAliases = {
  lip: 'Labio', cheek: 'Mejilla', thumb: 'Pulgar', index: 'Índice', middle: 'Dedo medio',
  ring: 'Anular', pinky: 'Meñique', palm: 'Palma', arm: 'Brazo', leg: 'Pierna', eyelid: 'Párpado',
};
const feminineLayers = new Set(['cheek', 'palm', 'leg']);
const DEFAULTS = new Set([
  'pose', 'body', 'left_hand', 'right_hand', 'hand_left', 'hand_right', 'mouth', 'lips',
  'left_eye', 'right_eye', 'eye_left', 'eye_right', 'left_brow', 'right_brow', 'brow_left', 'brow_right',
]);

export function labelFor(key) {
  if (typeof key !== 'string') return '';
  if (key in fixedNames) return fixedNames[key];
  const [signal, group] = key.split('.');
  if (group) return `${labelFor(signal)} · ${labelFor(group)}`;
  const series = key.match(/^(structure|movement|deformation)_(.+)$/);
  if (series) return `${labelFor(series[1])} · ${labelFor(series[2])}`;
  const [region, ...partsByRegion] = key.split('_');
  if (layerAliases[region]) {
    const descriptors = partsByRegion.map(part => {
      if (part === 'left') return feminineLayers.has(region) ? 'izquierda' : 'izquierdo';
      if (part === 'right') return feminineLayers.has(region) ? 'derecha' : 'derecho';
      return words[part] ?? part;
    });
    return [layerAliases[region], ...descriptors].join(' ');
  }
  const parts = key.replaceAll('.', ': ').replaceAll('/', ' / ').split(/[_ -]+/);
  const text = parts.map(part => words[part] ?? part).join(' ');
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function timeLabel(timeUs) {
  const ms = Math.max(0, Math.round((timeUs ?? 0) / 1000));
  const two = value => String(value).padStart(2, '0');
  const hours = Math.floor(ms / 3600000);
  const minutes = two(Math.floor(ms / 60000) % 60);
  const seconds = two(Math.floor(ms / 1000) % 60);
  const fraction = String(ms % 1000).padStart(3, '0');
  return `${hours ? `${two(hours)}:` : ''}${minutes}:${seconds}.${fraction}`;
}

export function presentationBounds(points, fallback = [0, 0, 1, 1]) {
  if (!points.length) return fallback;
  const xs = points.map(([x]) => x);
  const ys = points.map(([, y]) => y);
  const xMid = (Math.min(...xs) + Math.max(...xs)) / 2;
  const yMid = (Math.min(...ys) + Math.max(...ys)) / 2;
  const w = Math.max(0.14, (Math.max(...xs) - Math.min(...xs)) * 1.5);
  const h = Math.max(0.14, (Math.max(...ys) - Math.min(...ys)) * 1.5);
  const left = Math.max(0, xMid - w / 2);
  const top = Math.max(0, yMid - h / 2);
  const right = Math.min(1, xMid + w / 2);
  const bottom = Math.min(1, yMid + h / 2);
  return right > left && bottom > top ? [left, top, right, bottom] : fallback;
}

function xyAt(frame, slot) {
  const value = frame.xy?.[slot];
  const valid = frame.native_valid;
  if (frame.usable && !frame.usable[slot] || valid && !(valid[slot]?.[0] && valid[slot]?.[1])) return null;
  return Number.isFinite(value?.[0]) && Number.isFinite(value?.[1]) ? value : null;
}

function canvasContext(canvas) {
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (!(width && height)) return null;
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  const scaledWidth = Math.round(width * dpr);
  const scaledHeight = Math.round(height * dpr);
  if (canvas.width !== scaledWidth || canvas.height !== scaledHeight) {
    canvas.width = scaledWidth;
    canvas.height = scaledHeight;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

function normalizeTopology(value) {
  return Object.entries(value?.regions ?? {}).map(([id, region], index) => ({
    id,
    label: region.label ?? labelFor(id),
    indices: Array.isArray(region) ? region : region.indices ?? [],
    edges: region.edges ?? value.edges?.[id] ?? [],
    color: region.color ?? tones[index % tones.length],
  }));
}

async function fetchImage(url, index, signal) {
  const response = await fetch(url, { cache: 'no-store', signal });
  if (!response.ok) throw new Error('La imagen del cuadro no está disponible.');
  const reported = response.headers.get('X-Frame-Index');
  if (reported !== null && Number(reported) !== index) throw new Error('El cuadro de imagen ya avanzó.');
  return createImageBitmap(await response.blob());
}

export class Picture {
  constructor() {
    this.canvas = byId('picture');
    this.layers = [];
    this.enabled = new Set();
    this.frame = null;
    this.image = null;
    this.selected = null;
    this.displayed = new Map();
    this.draw = this.draw.bind(this);
    this.inspect = this.inspect.bind(this);
    new ResizeObserver(this.draw).observe(byId('stage'));
    ['zoom', 'opacity', 'mirror', 'video-layer', 'relations', 'roi-layer'].forEach(id => byId(id).addEventListener('input', this.draw));
    this.canvas.addEventListener('click', event => this.pick(event));
    byId('point-form').addEventListener('submit', event => {
      event.preventDefault();
      this.selectPoint(Number(byId('point-id').value));
      this.canvas.dispatchEvent(new CustomEvent('avatar-point',{detail:this.selected}));
    });
  }

  setTopology(value) {
    this.layers = normalizeTopology(value);
    const defaults = this.layers.filter(layer => DEFAULTS.has(layer.id));
    this.enabled = new Set((defaults.length ? defaults : this.layers.slice(0, 8)).map(layer => layer.id));
    for (const layer of this.layers) {
      const label = document.createElement('label');
      const checkbox = document.createElement('input');
      const mark = document.createElement('span');
      label.className = 'layer-item';
      label.style.setProperty('--point-color', layer.color);
      mark.setAttribute('aria-hidden', 'true');
      checkbox.type = 'checkbox';
      checkbox.checked = this.enabled.has(layer.id);
      checkbox.addEventListener('change', () => {
        if (checkbox.checked) this.enabled.add(layer.id);
        else this.enabled.delete(layer.id);
        this.draw();
      });
      label.append(checkbox, mark, document.createTextNode(layer.label));
      byId('layers').append(label);
      byId('zoom').append(new Option(layer.label, layer.id));
    }
    this.draw();
  }

  cancelPending() {
    this.imageRequest?.abort();
    this.imageRequest = null;
  }

  async setFrame(frame, imageUrl = null, present = () => {}) {
    this.cancelPending();
    let image = null;
    let warning = '';
    if (frame && imageUrl) {
      const request = new AbortController();
      this.imageRequest = request;
      try {
        image = await fetchImage(imageUrl, frame.index, request.signal);
      } catch (error) {
        if (!request.signal.aborted) warning = 'Imagen no disponible para este cuadro. Se muestran los puntos guardados.';
      }
      if (request.signal.aborted) {
        image?.close();
        return false;
      }
      this.imageRequest = null;
    }
    // Commit pixels, observations and their clock in one browser paint.
    this.image?.close();
    this.image = image;
    this.frame = frame;
    this.canvas.hidden = !frame;
    this.canvas.title = warning;
    byId('stage-message').hidden = Boolean(frame);
    this.inspect();
    this.draw();
    present();
    return true;
  }

  pick(event) {
    const rect = this.canvas.getBoundingClientRect();
    let nearest = null;
    let distance = 12 ** 2;
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    for (const [index, [px, py]] of this.displayed) {
      const candidate = (px - x) ** 2 + (py - y) ** 2;
      if (candidate < distance) {
        nearest = index;
        distance = candidate;
      }
    }
    if (nearest === null) return;
    this.selectPoint(nearest);
    this.canvas.dispatchEvent(new CustomEvent('avatar-point',{detail:nearest}));
  }

  selectPoint(slot) {
    this.selected=slot;
    byId('point-id').value=slot===null?'':String(slot);
    this.inspect();
    this.draw();
  }

  inspect() {
    const panel = byId('point-data');
    const message = byId('point-message');
    panel.replaceChildren();
    panel.hidden = !this.frame || this.selected === null;
    message.hidden = !panel.hidden;
    if (panel.hidden) return;
    const index = this.selected;
    const xy = xyAt(this.frame, index);
    const native = this.frame.native_xyz?.[index];
    const origin = index < 33 ? ['Cuerpo', 0] : index < 511 ? ['Cara', 33]
      : index < 532 ? ['Mano izquierda', 511] : ['Mano derecha', 532];
    const parts = this.layers.filter(layer => layer.indices.includes(index)).map(layer => layer.label);
    const mask = this.frame.native_valid?.[index];
    const score = this.frame.scores?.[index];
    const status = xy ? 'Observado' : Number.isFinite(native?.[0]) && Number.isFinite(native?.[1])
      ? 'Enmascarado' : 'Sin observación';
    const values = [
      ['Punto', `${index} · ${origin[0]} ${index - origin[1]}`],
      ['Estado', status],
      ['Capa', parts.join(', ') || '—'],
      ['XY de imagen', xy ? [number(xy[0]), number(xy[1])].join(' / ') : '—'],
      ['Z relativa', mask && !mask[2] ? '—' : number(native?.[2])],
      ['Puntuación', typeof score === 'object' && score !== null
        ? Object.entries(score).filter(([, value]) => Number.isFinite(value)).map(([key, value]) => `${labelFor(key)} ${number(value)}`).join(' · ') || '—'
        : number(score)],
      ['Reloj', timeLabel(this.frame.timestamp_us)],
    ];
    const relations = (this.frame.relations ?? []).filter(edge => edge.source === index || edge.target === index);
    if (relations.length) values.push(['Relaciones', relations.slice(0, 4).map(edge => `${labelFor(edge.type)} ${number(edge.value)}`).join(' · ')]);
    for (const [key, value] of values) {
      const term = document.createElement('dt');
      const description = document.createElement('dd');
      term.textContent = key;
      description.textContent = value;
      panel.append(term, description);
    }
  }

  draw() {
    this.displayed.clear();
    if (!this.frame || this.canvas.hidden) return;
    const surface = canvasContext(this.canvas);
    if (!surface) return;
    const { ctx, width, height } = surface;
    const frame = this.frame;
    const frameWidth = frame.width ?? this.image?.width ?? 1;
    const frameHeight = frame.height ?? this.image?.height ?? 1;
    const cropRegion = this.layers.find(layer => layer.id === byId('zoom').value);
    const crop = presentationBounds(cropRegion?.indices.map(slot => xyAt(frame, slot)).filter(Boolean) ?? []);
    const [left, top, right, bottom] = crop;
    const cropWidth = (right - left) * frameWidth;
    const cropHeight = (bottom - top) * frameHeight;
    const scale = Math.min(width / cropWidth, height / cropHeight);
    const rect = {
      x: (width - cropWidth * scale) / 2,
      y: (height - cropHeight * scale) / 2,
      w: cropWidth * scale,
      h: cropHeight * scale,
    };
    const mirror = byId('mirror').checked;
    const toScreen = ([x, y]) => [
      rect.x + ((mirror ? right - x : x - left) * frameWidth * scale),
      rect.y + (y - top) * frameHeight * scale,
    ];
    ctx.save();
    ctx.beginPath();
    ctx.rect(rect.x, rect.y, rect.w, rect.h);
    ctx.clip();
    if (this.image && byId('video-layer').checked) {
      ctx.save();
      const [x, y] = toScreen([0, 0]);
      ctx.translate(x, y);
      if (mirror) ctx.scale(-1, 1);
      ctx.drawImage(this.image, 0, 0, frameWidth * scale, frameHeight * scale);
      ctx.restore();
      this.canvas.title = '';
    }
    ctx.globalAlpha = Number(byId('opacity').value) / 100;
    ctx.lineWidth = 1.15;
    ctx.lineCap = 'round';

    if (byId('roi-layer').checked && frame.roi?.length === 4) {
      const [x0, y0, x1, y1] = frame.roi;
      const [startX, startY] = toScreen([x0 / frameWidth, y0 / frameHeight]);
      const [endX, endY] = toScreen([x1 / frameWidth, y1 / frameHeight]);
      ctx.setLineDash([4, 4]);
      ctx.strokeStyle = '#fff';
      ctx.strokeRect(startX, startY, endX - startX, endY - startY);
      ctx.setLineDash([]);
    }

    const drawEdges = (edges, color) => {
      ctx.beginPath();
      for (const [from, to] of edges) {
        const a = xyAt(frame, from);
        const b = xyAt(frame, to);
        if (!a || !b) continue;
        ctx.moveTo(...toScreen(a));
        ctx.lineTo(...toScreen(b));
      }
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    if (byId('relations').checked) {
      ctx.setLineDash([5, 4]);
      const relations = (frame.relations ?? []).filter(edge => this.selected === null
        || edge.source === this.selected || edge.target === this.selected);
      drawEdges(relations.map(({ source, target }) => [source, target]), '#ffdd90');
      ctx.setLineDash([]);
      ctx.fillStyle = '#ffdd90';
      for (const { source, target } of relations) {
        const a = xyAt(frame, source);
        const b = xyAt(frame, target);
        if (!a || !b) continue;
        const [x0, y0] = toScreen(a);
        const [x1, y1] = toScreen(b);
        if (Math.hypot(x1 - x0, y1 - y0) < 9) continue;
        const angle = Math.atan2(y1 - y0, x1 - x0);
        ctx.beginPath();
        ctx.moveTo(x1, y1);
        ctx.lineTo(x1 - 6 * Math.cos(angle - .45), y1 - 6 * Math.sin(angle - .45));
        ctx.lineTo(x1 - 6 * Math.cos(angle + .45), y1 - 6 * Math.sin(angle + .45));
        ctx.closePath();
        ctx.fill();
      }
    }
    for (const layer of this.layers.filter(layer => this.enabled.has(layer.id))) {
      drawEdges(layer.edges, layer.color);
      ctx.fillStyle = layer.color;
      for (const index of layer.indices) {
        const position = xyAt(frame, index);
        if (!position) continue;
        const [x, y] = toScreen(position);
        if (x < rect.x || y < rect.y || x > rect.x + rect.w || y > rect.y + rect.h) continue;
        const radius = layer.indices.length > 200 ? 1.35 : 2.55;
        ctx.beginPath();
        ctx.arc(x, y, radius, 0, Math.PI * 2);
        ctx.fill();
        this.displayed.set(index, [x, y]);
      }
    }
    const selected = this.selected === null ? null : xyAt(frame, this.selected);
    if (selected) {
      const [x, y] = toScreen(selected);
      ctx.globalAlpha = 1;
      ctx.lineWidth = 2.5;
      ctx.strokeStyle = '#111';
      ctx.beginPath();
      ctx.arc(x, y, 6.5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.strokeStyle = '#fff';
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.arc(x, y, 6, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.restore();
  }
}

function seriesAt(curves, key, frame, windowIndex, seriesIndex) {
  const row = curves?.[key]?.[frame]?.[windowIndex];
  return Number.isFinite(row?.[seriesIndex]) ? row[seriesIndex] : null;
}

function nearestIndex(sorted, value) {
  let low = 0;
  let high = sorted.length - 1;
  while (high - low > 1) {
    const middle = Math.floor((low + high) / 2);
    if (sorted[middle] <= value) low = middle;
    else high = middle;
  }
  return value - sorted[low] <= sorted[high] - value ? low : high;
}

export class Chart {
  constructor(seek) {
    this.canvas = byId('chart');
    this.curves = null;
    this.frameIndex = 0;
    const draw = () => this.draw();
    new ResizeObserver(draw).observe(byId('chart-wrap'));
    byId('series').addEventListener('change', draw);
    byId('window').addEventListener('change', draw);
    this.canvas.addEventListener('click', event => {
      const times = this.curves?.timestamps_us;
      if (!times?.length) return;
      const rect = this.canvas.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(1, (event.clientX - rect.left - 8) / Math.max(1, rect.width - 16)));
      const time = times[0] + (times.at(-1) - times[0]) * fraction;
      const sample = nearestIndex(times, time);
      seek(this.curves.indices?.[sample] ?? sample);
    });
  }

  setCurves(curves, message) {
    this.curves = curves;
    const hasData = Boolean(curves?.energy?.length && curves?.series?.length && curves?.windows_ms?.length);
    byId('curve-controls').hidden = !hasData;
    byId('chart-wrap').hidden = !hasData;
    byId('energy-message').hidden = hasData;
    if (message) byId('energy-message').textContent = message;
    if (hasData) {
      byId('series').replaceChildren(...curves.series.map((entry, i) => new Option(entry.label ?? labelFor(entry.id ?? entry), String(i))));
      byId('window').replaceChildren(...curves.windows_ms.map((ms, i) => new Option(`${ms} ms`, String(i))));
      this.draw();
    }
  }

  setFrame(index, frame) {
    this.frameIndex = index;
    this.frame = frame;
    this.draw();
  }

  draw() {
    if (!this.curves || byId('chart-wrap').hidden) return;
    const surface = canvasContext(this.canvas);
    if (!surface) return;
    const { ctx, width, height } = surface;
    const { curves } = this;
    const times = curves.timestamps_us ?? [];
    if (!times.length) return;
    const series = Number(byId('series').value);
    const windowIndex = Number(byId('window').value);
    const values = times.map((_, index) => seriesAt(curves, 'energy', index, windowIndex, series));
    const supportKey = curves.energy_coverage ? 'energy_coverage' : 'coverage';
    const coverages = times.map((_, index) => seriesAt(curves, supportKey, index, windowIndex, series));
    let peak = 1e-12;
    for (const value of values) if (value !== null) peak = Math.max(peak, value);
    const x = index => 8 + (times[index] - times[0]) / Math.max(1, times.at(-1) - times[0]) * (width - 16);
    const y = ratio => height - 9 - Math.max(0, Math.min(1, ratio)) * (height - 18);
    ctx.strokeStyle = '#323c45';
    ctx.beginPath();
    for (const ratio of [0, .25, .5, .75, 1]) {
      ctx.moveTo(8, y(ratio));
      ctx.lineTo(width - 8, y(ratio));
    }
    ctx.stroke();

    const stroke = (samples, divisor, color) => {
      let connected = false;
      ctx.lineWidth = 1.7;
      ctx.beginPath();
      samples.forEach((value, index) => {
        if (value === null) {
          connected = false;
          return;
        }
        const point = [x(index), y(value / divisor)];
        if (connected) ctx.lineTo(...point);
        else {
          ctx.moveTo(...point);
          ctx.lineTo(point[0] + .45, point[1]);
        }
        connected = true;
      });
      ctx.strokeStyle = color;
      ctx.stroke();
    };
    ctx.setLineDash([5, 3]);
    stroke(coverages, 1, '#efc888');
    ctx.setLineDash([]);
    stroke(values, peak, '#6ce5cd');
    const index = this.frame?.timestamp_us == null
      ? Math.min(times.length - 1, this.frameIndex)
      : nearestIndex(times, this.frame.timestamp_us);
    const cursorTime = this.frame?.timestamp_us ?? times[index];
    const cursorPosition = 8 + (cursorTime - times[0]) / Math.max(1, times.at(-1) - times[0]) * (width - 16);
    ctx.lineWidth = 1;
    ctx.strokeStyle = '#f4f5f7';
    ctx.beginPath();
    ctx.moveTo(cursorPosition, 4);
    ctx.lineTo(cursorPosition, height - 4);
    ctx.stroke();
    const coverage = this.frame?.energy_coverage?.[windowIndex]?.[series] ?? coverages[index];
    const value = this.frame?.energy?.[windowIndex] ? this.frame.energy[windowIndex][series] : values[index];
    const status = coverage === null ? '—' : `${number(coverage * 100, 1)} %`;
    byId('chart-value').textContent = `${timeLabel(cursorTime)} · Energía ${number(value, 5)} · Cobertura ${status}`;
  }
}
