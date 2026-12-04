import { byId, labelFor, number, timeLabel } from './viewer.js';

const GROUP_NAMES = {
  points: 'Puntos originales', capture: 'Captura', clock: 'Reloj', timing: 'Reloj',
  anatomy: 'Anatomía', regions: 'Regiones', region: 'Regiones',
  geometry: 'Geometría', coordinates: 'Coordenadas', motion: 'Movimiento',
  kinematics: 'Cinemática', energy: 'Energía', relations: 'Relaciones',
  relation: 'Relaciones', frames: 'Marcos', descriptors: 'Descriptores',
  masks: 'Máscaras', metadata: 'Metadatos', transforms: 'Transformaciones',
  topology: 'Topología', derived: 'Derivados',
};
const MISSING = [56, 66, 76];
const ZERO = [28, 40, 51];
const NEGATIVE = [104, 208, 248];
const POSITIVE = [255, 173, 121];
const HIGH = [112, 235, 204];
const UNITS = {
  display_width: 'Anchos de pantalla', source_raster_pixel: 'Píxeles del cuadro original',
  detector_native_depth: 'Profundidad relativa del detector', shoulder_width: 'Anchos de hombros',
};

function plainAxes(value) {
  return Array.isArray(value) ? value.map(axis => typeof axis === 'string' ? axis : axis?.name ?? '') : [];
}

function axesFor(meta) {
  const axes = plainAxes(meta.axis_labels ?? meta.axes);
  return meta.temporal && axes.length + 1 === meta.shape.length ? ['T', ...axes] : axes;
}

function labelOf(axis) {
  if (axis === 'T' || axis === 'time') return 'Tiempo';
  if (axis === 'point') return 'Punto';
  if (axis === 'xyz') return 'Coordenada';
  if (axis === 'channel') return 'Canal';
  return labelFor(axis);
}

function fmtAxis(axis, value) {
  return axis ? `${labelOf(axis)} ${value}` : String(value);
}

function literal(value) {
  if (value === true) return 'Verdadero · 1';
  if (value === false) return 'Falso · 0';
  if (!Number.isFinite(value)) return '—';
  const modulus = Math.abs(value);
  return modulus && (modulus < 1e-5 || modulus >= 1e9)
    ? value.toExponential(6).replace('.', ',')
    : number(value, 9);
}

function unitLabel(value) {
  if (Array.isArray(value)) return [...new Set(value.filter(Boolean).map(unitLabel))].join(' / ');
  return UNITS[value] ?? value ?? '';
}

export function outerIndex(indices, dimensions) {
  return indices.reduce((flat, index, i) => flat * dimensions[i] + index, 0);
}

function planeDimensions(shape) {
  if (shape.length < 2) return [1, shape[0] ?? 1];
  return shape.slice(-2);
}

function observed(values, valid, index) {
  if (valid && !valid[index]) return null;
  const value = values[index];
  return typeof value === 'boolean' ? Number(value) : Number.isFinite(value) ? value : null;
}

export function valueRange(values, valid, forceSigned = false) {
  let min = 0;
  let max = 0;
  let count = 0;
  for (let i = 0; i < values.length; i += 1) {
    const value = observed(values, valid, i);
    if (value === null) continue;
    min = Math.min(min, value);
    max = Math.max(max, value);
    count += 1;
  }
  if (min < 0 || forceSigned) {
    const limit = Math.max(-min, max);
    return { min: -limit, max: limit, count, signed: true };
  }
  return { min, max, count, signed: false };
}

function swatch(a) { return `rgb(${a.join(',')})`; }

function mix(from, to, fraction) {
  return from.map((component, i) => Math.round(component + (to[i] - component) * fraction));
}

function heat(value, range) {
  if (value === null) return MISSING;
  if (!range.max) return ZERO;
  const fraction = Math.min(1, Math.abs(value) / range.max);
  return mix(ZERO, range.signed ? value < 0 ? NEGATIVE : POSITIVE : HIGH, fraction);
}

function ticks(count, limit) {
  if (count <= limit) return Array.from({ length: count }, (_, i) => i);
  return Array.from({ length: limit }, (_, i) => Math.round(i * (count - 1) / (limit - 1)));
}

function convertFlat(value) {
  return Array.isArray(value?.[0]) ? value.flat(Infinity) : value ?? [];
}

function selectOptions(element, options, chosen) {
  element.replaceChildren(...options.map(([id, label]) => new Option(label, id)));
  if (options.some(([id]) => id === chosen)) element.value = chosen;
}

function shortLabel(value, limit) {
  return value.length > limit ? value.slice(0, limit - 1) + '…' : value;
}

class HeatMap {
  constructor() {
    this.canvas = byId('tensor-canvas');
    this.cursor = null;
    this.pinned = null;
    new ResizeObserver(() => this.draw()).observe(this.canvas);
    this.canvas.addEventListener('pointermove', event => {
      this.cursor = this.pointerCell(event);
      this.draw();
    });
    this.canvas.addEventListener('pointerleave', () => {
      this.cursor = null;
      this.draw();
    });
    this.canvas.addEventListener('click', event => {
      this.cursor = this.pointerCell(event);
      this.pin();
    });
    this.canvas.addEventListener('keydown', event => this.keyboard(event));
    byId('tensor-cell-form').addEventListener('submit', event => {
      event.preventDefault();
      this.cursor = [Number(byId('tensor-row').value), Number(byId('tensor-column').value)];
      this.pinned = [...this.cursor];
      this.draw();
    });
  }

  setPlane(plane, { keepSelection = false } = {}) {
    this.data = plane;
    if (!keepSelection) {
      this.cursor = null;
      this.pinned = null;
    }
    if (!plane) return;
    const source = document.createElement('canvas');
    const [rows, columns] = planeDimensions(plane.slice_shape);
    const values = convertFlat(plane.values);
    const valid = plane.valid == null ? null : convertFlat(plane.valid);
    const range = valueRange(values, valid, plane.forceSigned);
    this.rows = rows;
    this.columns = columns;
    this.values = values;
    this.valid = valid;
    this.range = range;
    this.texture = source;
    byId('tensor-row').max = String(rows - 1);
    byId('tensor-column').max = String(columns - 1);
    if (!keepSelection) {
      byId('tensor-row').value = '0';
      byId('tensor-column').value = '0';
    }
    source.width = columns;
    source.height = rows;
    const context = source.getContext('2d');
    const pixels = context.createImageData(columns, rows);
    for (let i = 0; i < rows * columns; i += 1) {
      const tint = heat(observed(values, valid, i), range);
      pixels.data.set(tint, i * 4);
      pixels.data[i * 4 + 3] = 255;
    }
    context.putImageData(pixels, 0, 0);
    byId('tensor-plane').textContent = `Plano ${rows} × ${columns}`;
    byId('tensor-validity').textContent = `${number(range.count, 0)} de ${number(rows * columns, 0)} celdas válidas`;
    byId('tensor-scale-ramp').style.background = range.signed
      ? `linear-gradient(90deg, ${swatch(NEGATIVE)}, ${swatch(ZERO)}, ${swatch(POSITIVE)})`
      : `linear-gradient(90deg, ${swatch(ZERO)}, ${swatch(range.max ? HIGH : ZERO)})`;
    byId('tensor-scale-min').textContent = literal(range.min);
    byId('tensor-scale-middle').textContent = range.signed ? '0' : '';
    byId('tensor-scale-max').textContent = literal(range.max);
    this.draw();
  }

  pointerCell(event) {
    if (!this.bounds || !this.data) return null;
    const rect = this.canvas.getBoundingClientRect();
    const [x, y, width, height] = this.bounds;
    const column = Math.floor((event.clientX - rect.left - x) * this.columns / width);
    const row = Math.floor((event.clientY - rect.top - y) * this.rows / height);
    return row >= 0 && row < this.rows && column >= 0 && column < this.columns ? [row, column] : null;
  }

  pin() {
    if (!this.cursor) return;
    byId('tensor-row').value = String(this.cursor[0]);
    byId('tensor-column').value = String(this.cursor[1]);
    this.pinned = this.cursor.every((value, index) => value === this.pinned?.[index]) ? null : [...this.cursor];
    this.draw();
  }

  keyboard(event) {
    if (!this.data) return;
    const delta = { ArrowDown: [1, 0], ArrowUp: [-1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] }[event.key];
    if (delta) {
      event.preventDefault();
      const current = this.cursor ?? this.pinned ?? [0, 0];
      this.cursor = [Math.max(0, Math.min(this.rows - 1, current[0] + delta[0])),
        Math.max(0, Math.min(this.columns - 1, current[1] + delta[1]))];
      this.draw();
    } else if (event.key === 'Enter') {
      event.preventDefault();
      this.cursor ??= [0, 0];
      this.pin();
    } else if (event.key === 'Escape') {
      this.pinned = null;
      this.draw();
    }
  }

  caption([row, column]) {
    const position = row * this.columns + column;
    const value = observed(this.values, this.valid, position);
    const shape = this.data.slice_shape;
    const axes = plainAxes(this.data.axes);
    const featureIndices = shape.length > 1 ? [row, column] : shape.length ? [column] : [];
    const featureLabels = featureIndices.map((index, i) => {
      const axis = axes.at(i - featureIndices.length);
      const labels = featureIndices.length === 1 || i === 1 ? this.data.column_labels : this.data.row_labels;
      return labels?.[index] == null ? fmtAxis(axis, index) : `${fmtAxis(axis, index)} (${labels[index]})`;
    });
    const indices = [...(this.data.fixedIndices ?? []), ...featureIndices];
    const display = indices.length ? `[${indices.join(', ')}]` : 'Escalar';
    const valueLabel = value === null ? 'Enmascarado' : literal(this.values[position]);
    return [display, ...featureLabels, valueLabel].join(' · ');
  }

  draw() {
    if (!this.data) return;
    const width = this.canvas.clientWidth;
    const height = this.canvas.clientHeight;
    if (!width || !height) return;
    const ctx = this.canvas.getContext('2d');
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = Math.round(width * dpr);
    const h = Math.round(height * dpr);
    if (this.canvas.width !== w || this.canvas.height !== h) {
      this.canvas.width = w;
      this.canvas.height = h;
    }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    const paddingLeft = width > 385 ? 66 : 46;
    this.bounds = [paddingLeft, 9, Math.max(1, width - paddingLeft - 16), Math.max(1, height - 33)];
    const [x, y, plotWidth, plotHeight] = this.bounds;
    const cellWidth = plotWidth / this.columns;
    const cellHeight = plotHeight / this.rows;
    ctx.imageSmoothingEnabled = false;
    ctx.drawImage(this.texture, x, y, plotWidth, plotHeight);
    if (cellWidth >= 6 && cellHeight >= 6) {
      ctx.strokeStyle = '#81909b';
      ctx.lineWidth = .6;
      ctx.beginPath();
      for (let row = 0; row < this.rows; row += 1) {
        for (let column = 0; column < this.columns; column += 1) {
          if (observed(this.values, this.valid, row * this.columns + column) !== null) continue;
          const left = x + column * cellWidth;
          const top = y + row * cellHeight;
          const offset = Math.min(cellWidth, cellHeight) * .76;
          ctx.moveTo(left + (cellWidth - offset) / 2, top + (cellHeight + offset) / 2);
          ctx.lineTo(left + (cellWidth + offset) / 2, top + (cellHeight - offset) / 2);
        }
      }
      ctx.stroke();
    }
    ctx.strokeStyle = '#697783';
    ctx.lineWidth = 1;
    ctx.strokeRect(x, y, plotWidth, plotHeight);
    ctx.font = '10px Consolas, monospace';
    ctx.fillStyle = '#b0bec9';
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';
    for (const row of ticks(this.rows, 6)) {
      const label = String(this.data.row_labels?.[row] ?? row);
      ctx.fillText(shortLabel(label, width > 385 ? 9 : 6), x - 5, y + (row + .5) * cellHeight);
    }
    ctx.textAlign = 'center';
    ctx.textBaseline = 'top';
    for (const column of ticks(this.columns, width > 385 ? 7 : 4)) {
      const label = String(this.data.column_labels?.[column] ?? column);
      ctx.fillText(shortLabel(label, 7), x + (column + .5) * cellWidth, y + plotHeight + 6);
    }
    for (const [cell, color] of [[this.pinned, '#fff6ab'], [this.cursor, '#f4f5f7']]) {
      if (!cell || cell[0] >= this.rows || cell[1] >= this.columns) continue;
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.6;
      ctx.strokeRect(x + cell[1] * cellWidth, y + cell[0] * cellHeight, Math.max(1.5, cellWidth), Math.max(1.5, cellHeight));
    }
    byId('tensor-cell').textContent = this.cursor ? this.caption(this.cursor) : 'Seleccioná una celda para inspeccionarla.';
    const pin = byId('tensor-pin');
    pin.hidden = !this.pinned;
    const pinText = this.pinned ? `Celda fijada · ${this.caption(this.pinned)}` : '';
    if (pin.textContent !== pinText) pin.textContent = pinText;
  }
}

export class TensorView {
  constructor(request) {
    this.request = request;
    this.mode = 'array';
    this.slot = 0;
    this.outer = [];
    this.active = false;
    this.map = new HeatMap();
    byId('tensor-inspect').addEventListener('click', () => this.setMode('array'));
    byId('tensor-compare').addEventListener('click', () => this.setMode('matrix'));
    for (const id of ['matrix-source', 'matrix-target', 'matrix-channel']) {
      byId(id).addEventListener('change', () => this.loadPlane());
    }
    byId('tensor-search').addEventListener('input', () => this.filterArrays());
    byId('tensor-group').addEventListener('change', () => this.filterArrays());
    byId('tensor-name').addEventListener('change', () => this.selectArray());
  }

  open(active) {
    this.active = active;
    if (active) {
      this.checkIndex();
      this.map.draw();
    } else {
      this.planeRequest?.abort();
      this.pendingPlaneKey = null;
    }
  }

  context(item, slot, frame) {
    const key = item ? `${item.id}|${Boolean(item.has_tensors)}` : '';
    if (this.packageKey !== key) {
      this.packageKey = key;
      this.package = item;
      this.descriptors = null;
      this.selected = null;
      this.readyPlaneKey = null;
      this.planeRequest?.abort();
      this.pendingPlaneKey = null;
      this.indexRequest?.abort();
      this.indexRequest = null;
      this.map.setPlane(null);
      byId('tensor-controls').hidden = true;
      byId('tensor-meta').hidden = true;
    }
    this.slot = slot;
    this.frame = frame;
    if (this.active) this.checkIndex();
  }

  message(text = '', { busy = false } = {}) {
    const keepMap = busy && Boolean(this.map.data);
    byId('tensor-result').dataset.loading = String(keepMap);
    byId('tensor-map').inert = keepMap;
    byId('tensor-message').hidden = !text;
    byId('tensor-message').textContent = text;
    byId('tensor-map').hidden = Boolean(text) && !keepMap;
  }

  async checkIndex() {
    if (!this.package) {
      this.message('Abrí un paquete guardado para inspeccionar sus arrays.');
      return;
    }
    if (this.descriptors) {
      this.loadPlane();
      return;
    }
    if (this.indexRequest) return;
    this.message('Cargando el inventario tensorial…');
    const request = new AbortController();
    this.indexRequest = request;
    try {
      const data = await this.request('tensor-index', { params: { id: this.package.id }, signal: request.signal });
      if (request.signal.aborted) return;
      this.descriptors = Array.isArray(data.arrays) ? data.arrays : [];
      const groups = [...new Set(this.descriptors.map(entry => entry.group ?? 'metadata'))];
      selectOptions(byId('tensor-group'), [['', 'Todos los grupos'], ...groups.map(key => [key, GROUP_NAMES[key] ?? labelFor(key)])], '');
      const regions = Object.keys(data.regions ?? {});
      const options = regions.map(name => [name, labelFor(name)]);
      selectOptions(byId('matrix-source'), options, 'hand_left');
      selectOptions(byId('matrix-target'), options, 'hand_right');
      byId('tensor-compare').disabled = !regions.length || !this.package.has_tensors;
      byId('tensor-compare').title = this.package.has_tensors ? '' : 'Regenerá los tensores del paquete para habilitar las matrices.';
      if (byId('tensor-compare').disabled) this.mode = 'array';
      byId('tensor-search').value = '';
      byId('tensor-controls').hidden = false;
      this.setMode(this.mode);
    } catch (error) {
      if (!request.signal.aborted) this.message(error.message);
    } finally {
      if (this.indexRequest === request) this.indexRequest = null;
    }
  }

  setMode(mode) {
    this.mode = mode;
    this.readyPlaneKey = null;
    const inventory = mode === 'array';
    byId('tensor-inspect').setAttribute('aria-pressed', String(inventory));
    byId('tensor-compare').setAttribute('aria-pressed', String(!inventory));
    byId('tensor-inventory').hidden = !inventory;
    byId('tensor-relations').hidden = inventory;
    if (!this.descriptors) return;
    if (inventory) this.filterArrays();
    else {
      byId('tensor-meta').hidden = true;
      this.loadPlane();
    }
  }

  filterArrays() {
    const group = byId('tensor-group').value;
    const query = byId('tensor-search').value.toLowerCase().trim();
    const filtered = this.descriptors.filter(entry => (!group || group === entry.group)
      && (!query || `${entry.name} ${entry.description ?? ''}`.toLowerCase().includes(query)));
    const previous = this.selected?.name ?? 'points:native_xyz';
    selectOptions(byId('tensor-name'), filtered.map(entry => [entry.name, entry.name]), previous);
    this.selectArray();
  }

  selectArray() {
    const name = byId('tensor-name').value;
    const previous = this.selected;
    this.selected = this.descriptors.find(entry => entry.name === name);
    if (!this.selected) {
      this.planeRequest?.abort();
      this.pendingPlaneKey = null;
      this.readyPlaneKey = null;
      this.map.setPlane(null);
      byId('tensor-meta').hidden = true;
      this.message('Ningún array coincide con la búsqueda.');
      return;
    }
    const dimensions = this.selected.shape.slice(this.selected.temporal ? 1 : 0);
    const outerDimensions = dimensions.slice(0, Math.max(0, dimensions.length - 2));
    if (previous?.name !== this.selected.name || outerDimensions.length !== this.outer.length) {
      this.outer = outerDimensions.map(() => 0);
      const axes = axesFor(this.selected).slice(this.selected.temporal ? 1 : 0);
      byId('tensor-outer').replaceChildren(...outerDimensions.map((length, index) => {
        const label = document.createElement('label');
        label.textContent = `${labelOf(axes[index]) || `Eje ${index + 1}`} · 0–${length - 1}`;
        const input = document.createElement('input');
        input.type = 'number';
        input.min = '0';
        input.max = String(length - 1);
        input.value = '0';
        input.required = true;
        input.addEventListener('change', () => {
          if (!input.checkValidity()) input.reportValidity();
        });
        input.addEventListener('input', () => {
          if (!input.checkValidity()) return;
          this.outer[index] = Number(input.value);
          this.loadPlane();
        });
        label.append(input);
        return label;
      }));
    }
    this.showMetadata(this.selected);
    this.loadPlane();
  }

  showMetadata(meta) {
    byId('tensor-meta').hidden = false;
    byId('tensor-shape').textContent = meta.shape.length ? meta.shape.join(' × ') : 'Escalar';
    byId('tensor-dtype').textContent = meta.dtype || '—';
    const axes = axesFor(meta);
    byId('tensor-axes').textContent = axes.length ? axes.map(labelOf).join(' · ') : '—';
    const unit = unitLabel(meta.unit);
    byId('tensor-unit-row').hidden = !unit;
    byId('tensor-unit').textContent = unit;
    byId('tensor-description').hidden = !meta.description;
    byId('tensor-description').textContent = meta.description ?? '';
    byId('tensor-outer').hidden = this.mode === 'matrix';
  }

  async loadPlane() {
    if (!this.active || !this.package || !this.descriptors) return;
    const entry = this.selected;
    const matrix = this.mode === 'matrix';
    if (!entry && !matrix) return;
    const dims = entry ? entry.shape.slice(entry.temporal ? 1 : 0, -2) : [];
    const outer = entry && this.outer.length ? outerIndex(this.outer, dims) : 0;
    const params = matrix
      ? { id: this.package.id, index: this.slot, source: byId('matrix-source').value,
        target: byId('matrix-target').value, channel: byId('matrix-channel').value }
      : { id: this.package.id, index: entry.temporal ? this.slot : 0, name: entry.name, outer };
    const key = JSON.stringify(params);
    if (this.readyPlaneKey === key) return;
    if (this.pendingPlaneKey === key) return;
    this.planeRequest?.abort();
    const request = new AbortController();
    this.planeRequest = request;
    this.pendingPlaneKey = key;
    const displayTime = this.frame?.timestamp_us;
    this.message(matrix || entry.temporal
      ? `Cargando el plano del cuadro ${this.slot}${displayTime == null ? '' : ` · ${timeLabel(displayTime)}`}…`
      : 'Cargando el plano…', { busy: true });
    try {
      const plane = await this.request(matrix ? 'matrix' : 'tensor', { params, signal: request.signal });
      if (request.signal.aborted) return;
      const fixedIndices = entry && !matrix ? [
        ...(entry.temporal ? [params.index] : []), ...this.outer,
      ] : [];
      const selectionKey = JSON.stringify(matrix ? [params.source, params.target, params.channel] : [entry.name, outer]);
      this.readyPlaneKey = key;
      this.message();
      if (matrix) {
        this.showMetadata({ ...plane, dtype: plane.dtype ?? 'float32', description: plane.description
          ?? 'Cada fila corresponde a un punto de origen y cada columna a un punto de destino.' });
      } else if (!plainAxes(entry.axis_labels ?? entry.axes).length && plainAxes(plane.axes).length) {
        const axes = entry.temporal ? ['T', ...plane.axes] : plane.axes;
        if (axes.length === entry.shape.length) this.showMetadata({ ...entry, axis_labels: axes });
      }
      this.map.setPlane({ ...plane, fixedIndices, forceSigned: matrix && ['dx', 'dy'].includes(params.channel) },
        { keepSelection: selectionKey === this.selectionKey });
      this.selectionKey = selectionKey;
    } catch (error) {
      if (!request.signal.aborted) this.message(error.message);
    } finally {
      if (this.planeRequest === request) this.pendingPlaneKey = null;
    }
  }
}
