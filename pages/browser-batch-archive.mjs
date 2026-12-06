import {BROWSER_FILE_SCHEMA, MAX_BROWSER_FRAMES, MAX_CAPTURE_BYTES} from './browser-capture.mjs';
import {crc32, directory, sha256} from './tensor-archive.mjs';

export const MAX_BATCH_FILES = 12;
export const MAX_BATCH_BYTES = 128 * 1024 ** 2;
const SCHEMA = 'lsa-browser-batch/1';
const MANIFEST = 'manifest.json';
const MAX_MANIFEST_BYTES = 16 * 1024;
const MAX_HEADER_BYTES = 4096;
const UTF8 = new TextEncoder();

function require(condition, message) {
  if (!condition) throw Error(message);
}

const capturePath = index => `capture-${String(index + 1).padStart(2, '0')}.json`;
const isHash = value => typeof value === 'string' && /^[0-9a-f]{64}$/u.test(value);

function checkManifestRows(rows) {
  require(Array.isArray(rows) && rows.length >= 1 && rows.length <= MAX_BATCH_FILES,
    'El lote debe contener entre 1 y 12 capturas.');
  const sources = new Set();
  for (const [index, row] of rows.entries()) {
    require(row?.file === capturePath(index) && typeof row.name === 'string' && row.name.length <= 128
      && row.name.trim() && !/[\uD800-\uDFFF]/u.test(row.name) && Number.isSafeInteger(row.bytes) && row.bytes > 0
      && row.bytes <= MAX_CAPTURE_BYTES + MAX_HEADER_BYTES && isHash(row.source_sha256)
      && Number.isSafeInteger(row.frame_count) && row.frame_count >= 2 && row.frame_count <= MAX_BROWSER_FRAMES,
    'Datos de captura inválidos en el manifiesto del lote.');
    require(!sources.has(row.source_sha256), 'El lote contiene más de una captura del mismo video original.');
    sources.add(row.source_sha256);
  }
}

function decodeJson(text, message) {
  try {
    return JSON.parse(text);
  } catch {
    throw Error(message);
  }
}

function checkCaptureHeader(bytes, row) {
  // Native browser captures put their small metadata object before the frame array.
  const prefix = new TextDecoder().decode(bytes.subarray(0, MAX_HEADER_BYTES));
  const start = /,\s*"frames"\s*:\s*\[/u.exec(prefix)?.index;
  const message = `La cabecera H553 de ${row.file} no coincide con el manifiesto.`;
  require(start !== undefined, message);
  const header = decodeJson(prefix.slice(0, start) + '}', message);
  require(header.schema === BROWSER_FILE_SCHEMA && header.mode === 'video' && header.name === row.name
    && header.source?.sha256 === row.source_sha256 && header.source.frame_count === row.frame_count, message);
}

// Write single-disk ZIP headers with method 0 (stored). Only the small headers
// are allocated here. The original capture Blobs remain the file data parts.
function storedZip(parts) {
  const locals = [], central = [];
  let offset = 0, directoryLength = 0;
  for (const {file, blob, crc} of parts) {
    const name = UTF8.encode(file);
    const local = new DataView(new ArrayBuffer(30 + name.length));
    local.setUint32(0, 0x04034b50, true);
    local.setUint16(4, 20, true);
    local.setUint16(12, 0x21, true); // 1980-01-01 in DOS date format.
    local.setUint32(14, crc, true);
    local.setUint32(18, blob.size, true);
    local.setUint32(22, blob.size, true);
    local.setUint16(26, name.length, true);
    new Uint8Array(local.buffer, 30).set(name);
    const record = new DataView(new ArrayBuffer(46 + name.length));
    record.setUint32(0, 0x02014b50, true);
    record.setUint16(4, 20, true);
    record.setUint16(6, 20, true);
    record.setUint16(14, 0x21, true);
    record.setUint32(16, crc, true);
    record.setUint32(20, blob.size, true);
    record.setUint32(24, blob.size, true);
    record.setUint16(28, name.length, true);
    record.setUint32(42, offset, true);
    new Uint8Array(record.buffer, 46).set(name);
    locals.push(local.buffer, blob);
    central.push(record.buffer);
    offset += local.byteLength + blob.size;
    directoryLength += record.byteLength;
  }
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, parts.length, true);
  end.setUint16(10, parts.length, true);
  end.setUint32(12, directoryLength, true);
  end.setUint32(16, offset, true);
  require(offset + directoryLength + end.byteLength <= MAX_BATCH_BYTES, 'El lote ZIP supera 128 MiB.');
  return new Blob([...locals, ...central, end.buffer], {type: 'application/zip'});
}

async function captureIntegrity(blob, row, signal) {
  signal?.throwIfAborted();
  const bytes = new Uint8Array(await blob.arrayBuffer());
  signal?.throwIfAborted();
  checkCaptureHeader(bytes, row);
  const crc = crc32(bytes);
  const digest = await sha256(bytes);
  signal?.throwIfAborted();
  return {crc, digest};
}

export async function writeBrowserBatch(entries, {signal} = {}) {
  signal?.throwIfAborted();
  require(Array.isArray(entries) && entries.length >= 1 && entries.length <= MAX_BATCH_FILES,
    'El lote debe contener entre 1 y 12 capturas.');
  const rows = entries.map(({name, blob, frameCount, sourceSha256}, index) => {
    require(blob instanceof Blob, 'La captura del lote debe ser un archivo JSON.');
    return {file: capturePath(index), name, bytes: blob.size, sha256: '',
      source_sha256: sourceSha256, frame_count: frameCount};
  });
  checkManifestRows(rows);
  require(rows.reduce((total, row) => total + row.bytes, 0) < MAX_BATCH_BYTES, 'El lote ZIP supera 128 MiB.');

  const files = [];
  for (const [index, row] of rows.entries()) {
    const {blob} = entries[index];
    const {crc, digest} = await captureIntegrity(blob, row, signal);
    row.sha256 = digest;
    files.push({file: row.file, blob, crc});
  }
  const manifest = UTF8.encode(JSON.stringify({schema: SCHEMA, captures: rows}));
  require(manifest.byteLength <= MAX_MANIFEST_BYTES, 'El manifiesto del lote supera el tamaño permitido.');
  return storedZip([{file: MANIFEST, blob: new Blob([manifest]), crc: crc32(manifest)}, ...files]);
}

export async function readBrowserBatch(blob, {signal} = {}) {
  signal?.throwIfAborted();
  require(blob instanceof Blob && blob.size <= MAX_BATCH_BYTES, 'Elegí un lote ZIP de hasta 128 MiB.');
  const files = await directory(blob, 0, MAX_BATCH_FILES + 1,
    path => path === MANIFEST || /^capture-\d{2}\.json$/u.test(path), signal);
  const manifest = files.get(MANIFEST);
  require(manifest && manifest.size <= MAX_MANIFEST_BYTES, 'Falta un manifiesto válido del lote.');
  const bytes = new Uint8Array(await manifest.data.arrayBuffer());
  signal?.throwIfAborted();
  require(crc32(bytes) === manifest.crc, 'CRC inválido en el manifiesto del lote.');
  const wrapper = decodeJson(new TextDecoder().decode(bytes), 'El manifiesto del lote debe ser JSON.');
  require(wrapper?.schema === SCHEMA, 'Versión de lote H553 no admitida.');
  checkManifestRows(wrapper.captures);
  require(files.size === wrapper.captures.length + 1, 'El ZIP tiene archivos ajenos al manifiesto del lote.');

  const entries = [];
  for (const row of wrapper.captures) {
    const file = files.get(row.file);
    require(file?.size === row.bytes && isHash(row.sha256), `Falta la captura ${row.file} o cambió su tamaño.`);
    const capture = file.data.slice(0, file.size, 'application/json');
    const {crc, digest} = await captureIntegrity(capture, row, signal);
    require(crc === file.crc && digest === row.sha256, `Cambió la huella de la captura ${row.file}.`);
    entries.push({name: row.name, blob: capture, frameCount: row.frame_count, sourceSha256: row.source_sha256});
  }
  return entries;
}
