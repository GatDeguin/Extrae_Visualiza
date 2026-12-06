import {localDigest} from './local-digest.mjs';

const WIDTHS = {'|b1': 1, '|u1': 1, '<f4': 4, '<f8': 8, '<i4': 4, '<i8': 8};
const MAX_HEADER_BYTES = 1024;
const UTF8 = new TextDecoder('utf-8', {fatal: true});
const littleEndian = new Uint8Array(new Uint16Array([1]).buffer)[0] === 1;

function require(condition, message) {
  if (!condition) throw Error(message);
}

async function view(blob, start, end, signal) {
  signal?.throwIfAborted();
  const bytes = await blob.slice(start, end).arrayBuffer();
  signal?.throwIfAborted();
  return new DataView(bytes);
}

function text(view, start, length) {
  return UTF8.decode(new Uint8Array(view.buffer, view.byteOffset + start, length));
}

// Both layers use ordinary single-disk ZIP directories. NumPy may include
// 64-bit sizes in its local headers even when the directory uses 32-bit sizes.
export async function directory(blob, method, maxEntries, nameAllowed, signal) {
  require(blob.size >= 22, 'Archivo ZIP de movimiento incompleto.');
  const tail = await view(blob, blob.size - 22, blob.size, signal);
  const count = tail.getUint16(10, true);
  const length = tail.getUint32(12, true);
  const offset = tail.getUint32(16, true);
  require(tail.getUint32(0, true) === 0x06054b50 && tail.getUint16(4, true) === 0
    && tail.getUint16(6, true) === 0 && tail.getUint16(8, true) === count && tail.getUint16(20, true) === 0
    && count > 0 && count <= maxEntries && length >= count * 46 && length <= count * 110
    && offset + length === blob.size - 22, 'Directorio ZIP de movimiento inválido.');
  const central = await view(blob, offset, offset + length, signal);
  const entries = new Map();
  let cursor = 0;
  for (let i = 0; i < count; i++) {
    require(cursor + 46 <= length && central.getUint32(cursor, true) === 0x02014b50,
      'Entrada de directorio ZIP inválida.');
    const nameLength = central.getUint16(cursor + 28, true);
    require(nameLength > 0 && nameLength <= 64 && cursor + 46 + nameLength <= length
      && central.getUint16(cursor + 30, true) === 0 && central.getUint16(cursor + 32, true) === 0
      && central.getUint16(cursor + 34, true) === 0 && central.getUint16(cursor + 8, true) === 0
      && central.getUint16(cursor + 10, true) === method, 'Formato ZIP no compatible con el diagnóstico.');
    const name = text(central, cursor + 46, nameLength);
    require(nameAllowed(name) && !entries.has(name), 'Nombre o ruta de entrada ZIP inválidos.');
    entries.set(name, {nameLength, crc: central.getUint32(cursor + 16, true),
      compressed: central.getUint32(cursor + 20, true), size: central.getUint32(cursor + 24, true),
      offset: central.getUint32(cursor + 42, true)});
    cursor += 46 + nameLength;
  }
  require(cursor === length, 'El directorio ZIP contiene bytes sin declarar.');

  let end = 0;
  const ordered = [...entries].sort(([, left], [, right]) => left.offset - right.offset);
  for (const [name, entry] of ordered) {
    require(entry.offset === end && entry.offset + 30 + entry.nameLength <= offset
      && entry.compressed > 0 && entry.size > 0 && (method !== 0 || entry.compressed === entry.size),
      'Los bloques ZIP se superponen o exceden el archivo.');
    const header = await view(blob, entry.offset, entry.offset + 30, signal);
    const extraLength = header.getUint16(28, true);
    const dataStart = entry.offset + 30 + entry.nameLength + extraLength;
    end = dataStart + entry.compressed;
    const compressed = header.getUint32(18, true);
    const size = header.getUint32(22, true);
    require(header.getUint32(0, true) === 0x04034b50 && header.getUint16(6, true) === 0
      && header.getUint16(8, true) === method && header.getUint32(14, true) === entry.crc
      && header.getUint16(26, true) === entry.nameLength && end <= offset
      && (extraLength === 0 || (method === 8 && extraLength === 20)), 'Cabecera local ZIP incompatible.');
    const fields = await view(blob, entry.offset + 30, dataStart, signal);
    require(text(fields, 0, entry.nameLength) === name, 'El nombre ZIP difiere de su cabecera local.');
    if (extraLength) {
      const at = entry.nameLength;
      require(fields.getUint16(at, true) === 1 && fields.getUint16(at + 2, true) === 16
        && fields.getBigUint64(at + 4, true) === BigInt(entry.size)
        && fields.getBigUint64(at + 12, true) === BigInt(entry.compressed)
        && (compressed === 0xffffffff || compressed === entry.compressed)
        && (size === 0xffffffff || size === entry.size), 'Tamaños ZIP64 locales incompatibles.');
    } else require(compressed === entry.compressed && size === entry.size, 'Tamaños ZIP incompatibles.');
    entry.data = blob.slice(dataStart, end);
  }
  require(end === offset, 'Hay datos ZIP fuera de los bloques declarados.');
  return entries;
}

const crcTable = Uint32Array.from({length: 256}, (_, index) => {
  let value = index;
  for (let bit = 0; bit < 8; bit++) value = (value >>> 1) ^ (value & 1 ? 0xedb88320 : 0);
  return value;
});

export function crc32(bytes) {
  let crc = 0xffffffff;
  for (let i = 0; i < bytes.length; i++) crc = (crc >>> 8) ^ crcTable[(crc ^ bytes[i]) & 255];
  return (crc ^ 0xffffffff) >>> 0;
}

export function checkCrc(bytes, entry) {
  require(crc32(bytes) === entry.crc, 'CRC inválido en un bloque de movimiento.');
}

export async function sha256(bytes) {
  if (!globalThis.crypto?.subtle) return localDigest(bytes, 'SHA-256');
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), value => value.toString(16).padStart(2, '0')).join('');
}

async function inflate(entry, dataBytes, signal) {
  signal?.throwIfAborted();
  require(entry.size > dataBytes && entry.size <= dataBytes + MAX_HEADER_BYTES
    && entry.compressed <= entry.size + MAX_HEADER_BYTES, 'Tamaño NPY fuera del contrato.');
  const bytes = new Uint8Array(entry.size);
  const reader = entry.data.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
  const cancel = () => { void reader.cancel(signal.reason).catch(() => {}); };
  signal?.addEventListener('abort', cancel, {once: true});
  let used = 0;
  try {
    for (;;) {
      const {value, done} = await reader.read();
      signal?.throwIfAborted();
      if (done) break;
      require(used + value.byteLength <= bytes.length, 'El bloque NPY excede su tamaño declarado.');
      bytes.set(value, used);
      used += value.byteLength;
    }
  } catch (error) {
    await reader.cancel().catch(() => {});
    signal?.throwIfAborted();
    throw error;
  } finally {
    signal?.removeEventListener('abort', cancel);
    reader.releaseLock();
  }
  require(used === bytes.length, 'Bloque NPY incompleto.');
  checkCrc(bytes, entry);
  return bytes;
}

export async function npy(entry, dtype, dimensions, signal) {
  const count = dimensions.reduce((left, right) => left * right, 1);
  const width = WIDTHS[dtype];
  const bytes = await inflate(entry, count * width, signal);
  signal?.throwIfAborted();
  const header = new DataView(bytes.buffer);
  const version = header.getUint8(6);
  require(header.getUint8(0) === 0x93 && text(header, 1, 5) === 'NUMPY'
    && [1, 2, 3].includes(version) && header.getUint8(7) === 0, 'Formato NPY desconocido.');
  const start = version === 1 ? 10 : 12;
  const length = version === 1 ? header.getUint16(8, true) : header.getUint32(8, true);
  const offset = start + length;
  require(length > 0 && offset <= MAX_HEADER_BYTES && offset + count * width === bytes.length,
    'El encabezado NPY no coincide con su contenido.');
  const shape = dimensions.join(', ') + (dimensions.length === 1 ? ',' : '');
  const descriptor = `{'descr': '${dtype}', 'fortran_order': False, 'shape': (${shape}), }`;
  const actual = text(header, start, length);
  require(actual.startsWith(descriptor) && /^ *\n$/u.test(actual.slice(descriptor.length)),
    'Tipo, forma u orden NPY incompatible.');
  if (dtype === '|b1' || dtype === '|u1') return bytes.subarray(offset);
  const data = new DataView(bytes.buffer, offset);
  if (dtype === '<f4' && littleEndian && offset % width === 0) return new Float32Array(bytes.buffer, offset, count);
  if (dtype === '<f4') return Float32Array.from({length: count}, (_, i) => data.getFloat32(i * width, true));
  if (littleEndian && offset % width === 0) {
    const ArrayType = {'<f8': Float64Array, '<i4': Int32Array, '<i8': BigInt64Array}[dtype];
    return new ArrayType(bytes.buffer, offset, count);
  }
  if (dtype === '<f8') return Float64Array.from({length: count}, (_, i) => data.getFloat64(i * width, true));
  if (dtype === '<i4') return Int32Array.from({length: count}, (_, i) => data.getInt32(i * width, true));
  return BigInt64Array.from({length: count}, (_, i) => data.getBigInt64(i * width, true));
}

export function nativeInteger(value) {
  if (Number.isSafeInteger(value)) return BigInt(value);
  require(typeof value === 'string' && value.length <= 20 && value === value.trim()
    && /^(?:0|-?[1-9]\d{0,18})$/u.test(value),
    'Reloj PTS no válido en la secuencia.');
  return BigInt(value);
}
