import {BufferAttribute, BufferGeometry, DataTexture, DynamicDrawUsage, Group, InstancedMesh, LinearFilter, LinearMipmapLinearFilter, MathUtils, Matrix4, Mesh, RepeatWrapping, Texture, Vector3}
  from './vendor/three/three.module.min.js';
import {GLTFLoader} from './vendor/three/GLTFLoader.js';
import {avatarMaterial, registerSkinMaterial, updateSmoothNormals} from './avatar-materials.js';
import {digitIndices, handSkinShader, nailFinish, nailGeometry, palmFairing, palmOccluders, patchNormals, setNailProfile} from './hand-surface.js';
export {updateHandPresentation} from './hand-surface.js';

export const DIGIT_PARTS = ['Thumb', 'Index', 'Middle', 'Ring', 'Pinky'];
const DIGIT_WIDTH = [.129, .100, .104, .094, .082];
const NAMES = ['Hair', 'Ear', 'Iris', 'Brow', 'Nail', 'Torso', 'Neck', 'Arm', 'Sleeve', 'Palm', ...DIGIT_PARTS];
const ASSET = new URL('./assets/avatar-blender.glb', import.meta.url);
let pending;
const handSurfaces = new WeakMap();
const fallbackLayers = new WeakMap();

export async function readBlenderDetails(bytes, resourcePath = '', names = NAMES) {
  const {scene, parser} = await new GLTFLoader().parseAsync(bytes, resourcePath);
  scene.updateMatrixWorld(true);
  const parts = new Map();
  for (const name of names) {
    const part = scene.getObjectByName(name);
    if (!part) continue;
    let count = 0;
    part.traverse(object => {
      if (object.isMesh) count += object.geometry?.getAttribute('position')?.count || 0;
    });
    if (count) parts.set(name, part);
  }
  const atlas = parser.json.asset.extras?.handSurfaceTexture;
  if (Number.isInteger(atlas) && typeof document !== 'undefined') {
    const image = parser.json.images[parser.json.textures[atlas].source];
    const buffer = await parser.getDependency('bufferView', image.bufferView);
    // The studio allows embedded images under img-src. Reading a blob URL
    // through fetch would instead require connect-src permission on mobile.
    const url = URL.createObjectURL(new Blob([buffer], {type: image.mimeType}));
    try {
      const bitmap = new Image();
      const loaded = await new Promise(resolve => {
        bitmap.onload = () => resolve(true);
        bitmap.onerror = () => resolve(false);
        bitmap.src = url;
      });
      if (!loaded) return parts;
      const texture = new Texture(bitmap);
      texture.flipY = false;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
      for (const name of ['Palm', ...DIGIT_PARTS]) {
        if (parts.has(name)) handSurfaces.set(parts.get(name), texture);
      }
    } finally {
      URL.revokeObjectURL(url);
    }
  }
  return parts;
}

export function loadBlenderDetails() {
  pending ??= fetch(ASSET).then(async response => {
    if (!response.ok) return new Map();
    return readBlenderDetails(await response.arrayBuffer(), new URL('.', ASSET).href);
  }).catch(() => new Map());
  return pending;
}

// Convert the Blender iris's radial vertex pigment into a small linear-color lookup.
export function irisPigment(part) {
  let geometry;
  part?.traverse(node => { if (node.isMesh && !geometry) geometry = node.geometry; });
  const points = geometry?.getAttribute('position');
  const colors = geometry?.getAttribute('color');
  if (!points || !colors) return null;
  const angles = 96;
  const rings = 18;
  const pixels = new Uint8Array(angles * rings * 4);
  const occupied = new Set();
  for (let i = 0; i < points.count; i += 1) {
    const x = points.getX(i), y = points.getY(i);
    const phase = Math.atan2(y, x) / (2 * Math.PI);
    const ray = (Math.round(phase * angles) + angles) % angles;
    const ring = Math.min(rings - 1, Math.round(Math.hypot(x, y) * (rings - 1)));
    const pixel = ring * angles + ray;
    occupied.add(pixel);
    const channel = value => Math.round(Math.min(1, Math.max(0, value)) * 255);
    pixels.set([channel(colors.getX(i)), channel(colors.getY(i)), channel(colors.getZ(i)), 255], pixel * 4);
  }
  if (occupied.size !== angles * rings) return null;
  const texture = new DataTexture(pixels, angles, rings);
  texture.wrapS = RepeatWrapping;
  texture.magFilter = texture.minFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

function compactDisplay() {
  return typeof window !== 'undefined' && window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
}

function skinMaterial(source) {
  return compactDisplay() ? avatarMaterial('skin', source.color, {
    vertexColors: source.vertexColors, roughness: source.roughness, metalness: source.metalness, side: source.side,
  }) : registerSkinMaterial(source.clone());
}

// Precompute rest-space projections once. The dorsal and palmar UVs share
// a vertical coordinate, so turning a finger never slides the texture.
function handSkinDetail(geometry, material, template, part, contact) {
  const texture = handSurfaces.get(part);
  if (!texture) return;
  const digit = DIGIT_PARTS.indexOf(part.name);
  const radius = part.userData.handFit?.rootRadius ?? DIGIT_WIDTH[digit];
  const coordinates = new Uint16Array(template.count * 4);
  const socket = geometry.getAttribute('uv');
  const host = new Uint8Array(template.count * 2);
  const clamp = t => Math.min(1, Math.max(0, t));
  const smooth = t => { const s = clamp(t); return s*s*(3-2*s); };
  for (let i = 0; i < template.count; i++) {
    const x = template.getX(i), y = template.getY(i), z = template.getZ(i);
    const u = radius ? .5 + .29*Math.atan2(x, Math.abs(z) + .12*radius) : (x+.57)/1.26;
    const v = radius ? (y+.375)/3.375 : y;
    const dorsal = smooth(.5 + z/(1.5*(radius || .14)));
    const influence = radius ? 1 : socket?.getY(i) || 0;
    const branch = radius ? digit : Math.round((socket?.getX(i) || 0)*4);
    host[2*i] = Math.round(255*branch/4);
    host[2*i+1] = Math.round(255*influence);
    const strength = radius ? smooth((y - (part.userData.handFit?.socketLevel ?? (digit === 0 ? .5 : .125)))/.29) : smooth((y-.025)/.20)*(1-smooth(influence));
    const offset = 4*i;
    coordinates[offset] = Math.round(65535 * .5*(.018+.964*clamp(u)));
    coordinates[offset+1] = Math.round(65535 * ((radius ? .5 : 0) + .5*(.985-.97*clamp(v))));
    coordinates[offset+2] = Math.round(65535 * dorsal);
    coordinates[offset+3] = Math.round(65535 * strength);
  }
  geometry.setAttribute('lsaHandSkin', new BufferAttribute(coordinates, 4, true));
  geometry.setAttribute('lsaHostFinger', new BufferAttribute(host, 2, true));
  handSkinShader(material, texture, contact, digit);
}
function fibreField(count, seed) {
  const fibres = new Float32Array(count * 3);
  for (let offset = 0; offset < fibres.length; offset += 3) {
    for (let channel = 0; channel < 3; channel++) {
      seed ^= seed << 13;
      seed ^= seed >>> 17;
      seed ^= seed << 5;
      fibres[offset + channel] = (seed >>> 0) / 0x100000000;
    }
  }
  return fibres;
}

// A fibre retains its pigment and width from root to tip. The two scales
// represent groups of hair and fine strands within those groups.
function sampleFibre(at, fibres, width) {
  const count = fibres.length / 3;
  const position = (at - Math.floor(at)) * count;
  const index = Math.floor(position), offset = index * 3;
  const centre = .34 + .32 * fibres[offset];
  const distance = Math.abs(position - index - centre);
  return (1 - MathUtils.smoothstep(distance, .025, width * (.72 + .48 * fibres[offset + 1])))
    * (.42 + .58 * fibres[offset + 2]);
}

function hairPigment() {
  const w = 512, h = 128, tau = 2 * Math.PI;
  const padding = .067, span = 1 - 2 * padding;
  const locks = fibreField(37, 3809), strands = fibreField(183, 10637);
  const pixels = new Uint8Array(w * h * 4);
  for (let y = 0; y < h; y++) {
    const t = MathUtils.clamp(((y + .5) / h - padding) / span, 0, 1);
    const rootShade = .955 + .045 * MathUtils.smoothstep(t, .009, .21);
    const glide = Math.sin(Math.PI * t);
    for (let x = 0; x < w; x++) {
      const u = (x + .5) / w, azimuth = tau * u;
      const flow = u + glide * (.012 * Math.sin(3*azimuth + 2*t) + .004 * Math.sin(7*azimuth - 3*t));
      const lock = sampleFibre(flow, locks, .48);
      const strand = sampleFibre(flow + .0012 * glide * Math.sin(13*azimuth + 6*t), strands, .37);
      const highlight = strand * (.58 + .42 * lock);
      const reflectance = 255 * rootShade * (.838 + .083*lock + .095*strand + .016*Math.cos(5*azimuth-t));
      const at = (y * w + x) * 4;
      pixels[at] = Math.min(255, Math.round(reflectance + 5 * highlight));
      pixels[at + 1] = Math.min(255, Math.round(reflectance + highlight));
      pixels[at + 2] = Math.round(reflectance - 4 * highlight);
      // glTF V=0 lies on the bevel. The monotone coverage joins the fine
      // ends to the opaque root instead of leaving isolated opaque pixels.
      const edge = .005 + .004 * Math.sin(9*azimuth + .4) + .002 * (1 - lock);
      const body = MathUtils.smoothstep(t, edge, edge + .021);
      const fringe = .32 * strand * MathUtils.smoothstep(t, .001, edge + .014);
      pixels[at + 3] = Math.round(255 * (body + (1 - body) * fringe));
    }
  }
  const map = new DataTexture(pixels, w, h);
  map.name = 'Fibras del cabello';
  map.wrapS = RepeatWrapping;
  // The CPU sampler repeats both axes. Reserve a complete guard band on
  // either side so the crown and feathered hairline never sample each other.
  map.offset.y = padding;
  map.repeat.y = span;
  map.anisotropy = 4;
  map.magFilter = LinearFilter;
  map.minFilter = LinearMipmapLinearFilter;
  map.generateMipmaps = true;
  map.needsUpdate = true;
  return map;
}

function mountHairFringe(scalp) {
  const {position, uv, color} = scalp.geometry.attributes;
  if (!color) return;
  const outer = [], bevel = [];
  for (let i = 0; i < position.count; i++) {
    const v = uv.getY(i);
    const row = Math.abs(v - .020) < .0001 ? outer : Math.abs(v - .006) < .0001 ? bevel : null;
    if (row) row.push({
      u: uv.getX(i),
      point: new Vector3().fromBufferAttribute(position, i),
      pigment: new Vector3(color.getX(i), color.getY(i), color.getZ(i)),
    });
  }
  if (outer.length < 2 || bevel.length < 2) return;
  for (const row of [outer, bevel]) row.sort((a,b) => a.u - b.u);
  function sample(row, u) {
    const i = row.findIndex(point => point.u >= u);
    const a = row[i - 1], b = row[i];
    if (!a || !b || a.u === b.u) return;
    const t = (u - a.u) / (b.u - a.u);
    return {point: a.point.clone().lerp(b.point, t), pigment: a.pigment.clone().lerp(b.pigment, t)};
  }
  const p = [], c = [], st = [], indices = [];
  const samples = fibreField(220, 73013);
  for (let i = 0; i < samples.length; i += 3) {
    const u = (i + 3*samples[i]) / samples.length;
    const first = sample(outer, u), edge = sample(bevel, u);
    if (!first || !edge || edge.point.z < .31 || edge.point.y < .25) continue;
    const normal = edge.point.clone().normalize();
    const tangent = edge.point.clone().sub(first.point);
    const across = tangent.clone().cross(normal).normalize();
    const start = edge.point.clone().lerp(first.point, .45).addScaledVector(normal, .0017);
    const travel = tangent.multiplyScalar(.85 + .80*samples[i+1]);
    const width = .0015 + .0012*samples[i+2];
    const base = p.length / 3;
    for (let section = 0; section < 4; section++) {
      const t = section / 3;
      const point = start.clone().addScaledVector(travel, t)
        .addScaledVector(across, t*t*.007*(2*samples[i] - 1))
        .addScaledVector(normal, -.002*t*t);
      for (const side of [-1, 1]) {
        p.push(...point.clone().addScaledVector(across, side*width*(1-.90*t)).toArray());
        c.push(...edge.pigment.toArray());
        st.push(u, .032 - .030*t);
      }
      if (section < 3) {
        const a = base + 2*section;
        indices.push(a, a+1, a+2, a+1, a+3, a+2);
      }
    }
  }
  if (!indices.length) return;
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(p), 3));
  geometry.setAttribute('color', new BufferAttribute(Float32Array.from(c), 3));
  geometry.setAttribute('uv', new BufferAttribute(Float32Array.from(st), 2));
  geometry.setIndex(indices);
  geometry.computeVertexNormals();
  const fringe = new Mesh(geometry, scalp.material);
  fringe.name = 'Fibras finas del nacimiento';
  scalp.add(fringe);
  return fringe;
}

export function mountBlenderDetails(parts, placements, {instanceNails = true, fineHair = true} = {}) {
  const geometries = new Map();
  const materials = new Map();
  const mounted = [];
  const attachedParts = new Set();
  const nailGroups = new Map();
  const hairFringes = [];
  const ears = [];
  const matrix = new Matrix4();
  let hairMap;

  function ownedCopy(source, copies) {
    if (!copies.has(source)) copies.set(source, source.clone());
    return copies.get(source);
  }

  for (const {part, anchor, mirror = false, replace = []} of placements) {
    const source = parts.get(part);
    if (!source || !anchor.parent) continue;
    if (instanceNails && part === 'Nail' && source.isMesh && !mirror && !replace.length) {
      if (!nailGroups.has(anchor.parent)) nailGroups.set(anchor.parent, {source, anchors: []});
      nailGroups.get(anchor.parent).anchors.push(anchor);
      anchor.layers.disableAll();
      attachedParts.add(part);
      continue;
    }
    const detail = source.clone(true);
    let scalp;
    detail.traverse(object => {
      if (!object.isMesh) return;
      object.geometry = ownedCopy(object.geometry, geometries);
      if (part === 'Ear' && !Array.isArray(object.material)) {
        if (!materials.has(object.material)) materials.set(object.material, skinMaterial(object.material));
        object.material = materials.get(object.material);
        ears.push(object);
      } else {
        object.material = Array.isArray(object.material)
          ? object.material.map(material => ownedCopy(material, materials))
          : ownedCopy(object.material, materials);
      }
      if (part === 'Hair' && object.geometry.hasAttribute('uv') && !object.material.map && !Array.isArray(object.material)) {
        object.material.map = hairMap ??= hairPigment();
        object.material.alphaTest = .11;
        object.material.alphaToCoverage = true;
        if (fineHair && !compactDisplay() && object.material.isMeshPhysicalMaterial) {
          object.material.bumpMap = hairMap;
          object.material.bumpScale = .00039;
          object.material.anisotropy = .21;
          object.material.anisotropyRotation = Math.PI / 2;
          object.material.specularIntensity = .43;
          scalp = object;
        }
        object.material.needsUpdate = true;
      }
    });
    if (scalp && fineHair) {
      const fringe = mountHairFringe(scalp);
      if (fringe) hairFringes.push(fringe);
    }
    const carrier = new Group();
    carrier.name = `Blender ${part}`;
    carrier.add(detail);
    anchor.parent.add(carrier);
    anchor.layers.disableAll();
    for (const object of replace) object.layers.disableAll();
    mounted.push({anchor, carrier, mirror});
    attachedParts.add(part);
  }

  // Each visible tier takes one draw per hand. Instance profiles follow the
  // observed digit even if an earlier finger in the same batch disappears.
  for (const [parent, group] of nailGroups) {
    const {source, anchors} = group;
    const material = nailFinish(ownedCopy(source.material, materials));
    group.tiers = [false, true].map(reduced => {
      const mesh = new InstancedMesh(nailGeometry(source.geometry, anchors.length, reduced), material, anchors.length);
      mesh.instanceMatrix.setUsage(DynamicDrawUsage);
      mesh.frustumCulled = false;
      mesh.name = reduced ? 'Blender Nail LOD' : 'Blender Nail';
      mesh.count = 0;
      parent.add(mesh);
      return mesh;
    });
  }
  return {
    names: [...attachedParts],
    ears,
    dispose() {
      hairMap?.dispose();
      for (const hair of hairFringes) hair.geometry.dispose();
      for (const {tiers} of nailGroups.values()) for (const mesh of tiers) mesh.dispose();
    },
    sync() {
      for (const {tiers, source, anchors} of nailGroups.values()) {
        for (const mesh of tiers) mesh.count = 0;
        for (const [digit, anchor] of anchors.entries()) {
          if (!anchor.visible) continue;
          const mesh = tiers[Number(Boolean(anchor.userData.lowNail))];
          setNailProfile(mesh.geometry, mesh.count, digit, source.userData.nailProfiles, anchor.userData.nailQuality ?? 1);
          matrix.compose(anchor.position, anchor.quaternion, anchor.scale).multiply(source.matrixWorld);
          mesh.setMatrixAt(mesh.count++, matrix);
        }
        for (const mesh of tiers) {
          mesh.visible = mesh.count > 0;
          if (!mesh.count) continue;
          mesh.instanceMatrix.needsUpdate = true;
          mesh.geometry.attributes.lsaPlateShape.needsUpdate = true;
          mesh.geometry.attributes.lsaPlateFinish.needsUpdate = true;
        }
      }
      for (const {anchor, carrier, mirror} of mounted) {
        carrier.visible = anchor.visible;
        carrier.position.copy(anchor.position);
        carrier.quaternion.copy(anchor.quaternion);
        carrier.scale.copy(anchor.scale);
        if (mirror) carrier.scale.x *= -1;
      }
    },
  };
}


export function mountBlenderDeformer(part, fallback, limits, flipWinding = false, shirt = null, handContact = null) {
  if (!part || !fallback?.parent) return null;
  const sources = [];
  part.traverse(node => { if (node.isMesh) sources.push(node); });
  if (sources.length !== 1 || Array.isArray(sources[0].material)) return null;
  const source = sources[0];
  const geometry = source.geometry.clone().applyMatrix4(source.matrixWorld);
  const template = geometry.getAttribute('position');
  if (!template || template.itemSize !== 3) {
    geometry.dispose();
    return null;
  }
  const rest = new Float32Array(template.count * 2);
  const points = new Float32Array(template.count * 3);
  const normals = new Float32Array(points.length);
  const rings = new Map();
  const [minimum, maximum] = limits;
  for (let vertex = 0; vertex < template.count; vertex++) {
    const x = template.getX(vertex);
    const y = template.getY(vertex);
    const z = template.getZ(vertex);
    if (!Number.isFinite(x + y + z) || y < minimum - 0.0001 || y > maximum + 0.0001) {
      geometry.dispose();
      return null;
    }
    const at = Math.min(maximum, Math.max(minimum, Math.round(y * 10000) / 10000));
    if (!rings.has(at)) rings.set(at, []);
    rings.get(at).push(vertex);
    rest[vertex * 2] = x;
    rest[vertex * 2 + 1] = z;
    points[vertex * 3] = x;
    points[vertex * 3 + 1] = y;
    points[vertex * 3 + 2] = z;
  }
  const levels = [...rings.keys()].sort((a, b) => a - b);
  if (levels.length < 2 || levels[0] > minimum + 0.01 || levels.at(-1) < maximum - 0.01) {
    geometry.dispose();
    return null;
  }
  const original = geometry.index?.array.slice() || Uint32Array.from({length: template.count}, (_, i) => i);
  if (original.length % 3 !== 0) {
    geometry.dispose();
    return null;
  }
  if (flipWinding) {
    for (let i = 0; i < original.length; i += 3) {
      const middle = original[i + 1];
      original[i + 1] = original[i + 2];
      original[i + 2] = middle;
    }
  }
  const index = new BufferAttribute(original.slice(), 1).setUsage(DynamicDrawUsage);
  const fairPalm = part.name==='Palm' && palmFairing(template,geometry.getAttribute('uv'),original);
  const textile = /^(Torso|Sleeve)/.test(part.name);
  const fabricNormal = textile ? geometry.getAttribute('normal') : null;
  const displayed = fairPalm ? points.slice() : points;
  const positions = new BufferAttribute(displayed, 3).setUsage(DynamicDrawUsage);
  const normal = new BufferAttribute(normals, 3).setUsage(DynamicDrawUsage);
  geometry.setIndex(index);
  geometry.setAttribute('position', positions);
  geometry.setAttribute('normal', normal);
  geometry.setDrawRange(0, original.length);
  const material = textile ? avatarMaterial('cloth', source.material.color, {
    side: source.material.side,
    vertexColors: Boolean(geometry.getAttribute('color')),
  }) : part.name === 'Brow' ? source.material.clone() : skinMaterial(source.material);
  if (handSurfaces.has(part)) {
    handSkinDetail(geometry, material, template, part, handContact || {
      width: {value: 1}, pads: {value: new Float32Array(60)}, closeup: {value: 1},
    });
  }
  if (textile && shirt) {
    // The torso and the sleeves share the same rounded shoulder normal across the armhole.
    const compile = material.onBeforeCompile.bind(material);
    const program = material.customProgramCacheKey();
    material.customProgramCacheKey = () => program + ':shoulder';
    material.onBeforeCompile = (shader, renderer) => {
      compile(shader, renderer);
      Object.assign(shader.uniforms, shirt);
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', `#include <common>
          uniform vec4 lsaShoulders;
          uniform vec3 lsaSocketLeft;
          uniform vec3 lsaSocketRight;
          uniform mat3 lsaChestBasis;`)
        .replace('#include <defaultnormal_vertex>', `
          if (lsaShoulders.w > 0.0) {
            vec3 local = (position - lsaShoulders.xyz) * lsaChestBasis / lsaShoulders.w;
            float sideSign = sign(local.x);
            vec3 socket = local.x < 0.0 ? lsaSocketRight : lsaSocketLeft;
            vec3 joint = (socket - lsaShoulders.xyz) * lsaChestBasis / lsaShoulders.w;
            vec3 d = vec3(abs(local.x) - abs(joint.x), local.yz - joint.yz);
            vec3 border = smoothstep(vec3(0.075, 0.065, 0.13), vec3(0.27, 0.25, 0.31), abs(d));
            float weight = 0.94 * (1.0 - max(border.x, max(border.y, border.z)));
            vec3 rounded = lsaChestBasis * vec3(sideSign * (d.x + 0.095) * 1.8, d.y * 3.9, d.z * 6.3);
            if (weight > 0.0 && dot(rounded, rounded) > 0.0001) {
              objectNormal = normalize(mix(objectNormal, normalize(rounded), weight));
            }
          }
          #include <defaultnormal_vertex>`);
    };
  }
  const body = new Mesh(geometry, material);
  body.name = `Blender ${part.name}`;
  body.frustumCulled = false;
  body.visible = false;
  fallback.parent.add(body);
  if (!fallbackLayers.has(fallback)) fallbackLayers.set(fallback, fallback.layers.mask);
  const baselineLayer = fallbackLayers.get(fallback);
  const verticesByRing = levels.map(level => rings.get(level));
  const ringOf = new Uint32Array(template.count);
  verticesByRing.forEach((vertices, ring) => {
    for (const vertex of vertices) ringOf[vertex] = ring;
  });
  const active = new Uint8Array(levels.length).fill(1);
  const digit = DIGIT_PARTS.includes(part.name);
  const palm = part.name==='Palm';
  const attachment = palm && geometry.getAttribute('uv');
  const socketCaps = attachment ? new Uint8Array(original.length/3) : null;
  if (socketCaps) {
    for (let j=0;j<original.length;j+=3) {
      const a=original[j], b=original[j+1], c=original[j+2];
      const branch=attachment.getX(a);
      if (attachment.getY(a)>.9999 && attachment.getY(b)>.9999 && attachment.getY(c)>.9999 &&
          attachment.getX(b)===branch && attachment.getX(c)===branch) socketCaps[j/3]=1<<Math.round(branch*4);
    }
  }
  const handSurface = digit || palm;
  const tiers = digit ? digitIndices(levels, verticesByRing, original, flipWinding,part.userData.handFit?.socketLevel) : [original];
  const tierRings = tiers.map(indices => {
    const used = new Uint8Array(levels.length);
    for (const v of indices) used[ringOf[v]]=1;
    return used;
  });
  const moved = handSurface && new Uint8Array(template.count);
  const frames = handSurface && new Float64Array(levels.length*10).fill(NaN);
  // Smoothing palm sockets writes displayed normals. Keep the underlying
  // area-weighted normals intact for the next local edit or cuff change.
  const rawNormals = palm || (digit && handContact) ? new Float32Array(normals.length) : normals;
  const samplePalm = palm && palmOccluders(template,displayed);
  const missing = new Uint16Array(levels.length+1);
  let tier=0, drawnTier=0, ready=false, neighbors=null, hadSeams=false;
  let lastSamples=null,lastScale=0;
  let wasOpen = false;
  let wasCut = false;
  const forearmCaps = new Map();
  let openSockets = 0;
  let wristRadii = null;
  if (part.name === 'Arm' || part.name === 'Palm') {
    const rim = part.name === 'Arm' ? verticesByRing.at(-1) : verticesByRing[0];
    wristRadii = [0, 0];
    for (const i of rim) {
      wristRadii[0] = Math.max(wristRadii[0], Math.abs(rest[2*i]));
      wristRadii[1] = Math.max(wristRadii[1], Math.abs(rest[2*i+1]));
    }
  }
  // The five tubes meet the palm on coincident vertices in separate draw
  // calls. A shared boundary normal keeps grazing light continuous as either
  // side flexes. Use the unmodified area-weighted normals on both sides.
  if (palm && handContact && attachment) {
    const rims=Array.from({length:5},()=>[]);
    for(let i=0;i<template.count;i++) {
      if(attachment.getY(i)>.9999) rims[Math.round(4*attachment.getX(i))].push(i);
    }
    handContact.palmBoundary={rims,positions:displayed,raw:rawNormals,normal,body};
  }
  const digitIndex=DIGIT_PARTS.indexOf(part.name);
  const rootRing=digit && verticesByRing[levels.indexOf(part.userData.handFit?.socketLevel)] || [];
  let rimPairs;
  function blendRim() {
    const shell=handContact?.palmBoundary;
    if(!rootRing.length || !shell?.body.visible || !shell.rims[digitIndex]?.length ||
        !active[ringOf[rootRing[0]]] || active[0]) return;
    if(!rimPairs) {
      rimPairs=rootRing.map(v=>{
        let best=Infinity,match;
        for(const p of shell.rims[digitIndex]) {
          const distance=(points[3*v]-shell.positions[3*p])**2+(points[3*v+1]-shell.positions[3*p+1])**2+
            (points[3*v+2]-shell.positions[3*p+2])**2;
          if(distance<best) {best=distance;match=p;}
        }
        return [3*v,3*match];
      });
    }
    let movedPalm=false,movedDigit=false;
    for(const [d,p] of rimPairs) {
      const x=rawNormals[d]+shell.raw[p],y=rawNormals[d+1]+shell.raw[p+1],z=rawNormals[d+2]+shell.raw[p+2];
      const length=Math.hypot(x,y,z);
      if(length<1e-5) continue;
      const nx=Math.fround(x/length),ny=Math.fround(y/length),nz=Math.fround(z/length);
      movedPalm ||= shell.normal.array[p]!==nx || shell.normal.array[p+1]!==ny || shell.normal.array[p+2]!==nz;
      movedDigit ||= normals[d]!==nx || normals[d+1]!==ny || normals[d+2]!==nz;
      normals[d]=shell.normal.array[p]=nx;
      normals[d+1]=shell.normal.array[p+1]=ny;
      normals[d+2]=shell.normal.array[p+2]=nz;
    }
    if(movedPalm) shell.normal.needsUpdate=true;
    if(movedDigit) normal.needsUpdate=true;
  }

  return {
    object:body, levels, template, fabricNormal, wristRadii, uv: geometry.getAttribute('uv'),
    occluders: palm ? (visible,width)=>samplePalm(visible && body.visible,width) : null,
    setDetail(pixels, quality=1) {
      if (tiers.length<3) return;
      const near=29+6*(1-quality), far=11+2*(1-quality);
      const next=pixels>near+(tier===0?-2:2) ? 0 : pixels<far+(tier===2?1:-1) ? 2 : 1;
      if (next===tier) return;
      tier=next;
      if (lastSamples) this.sync(lastSamples,lastScale,wasOpen);
    },
    sync(samples, scale, openStart = false, smoothSeams = null, joinedSockets = 0, capProximal = false) {
      if (digit) {lastSamples=samples; lastScale=scale;}
      if (handSurface) moved.fill(0);
      let topologyChanged = openStart !== wasOpen || tier!==drawnTier || openSockets!==joinedSockets || capProximal!==wasCut;
      const indices=tiers[tier];
      let available = 0, changed=0;
      for (let ring = 0; ring < levels.length; ring++) {
        const pose = scale > 0.00001 && samples[ring];
        const present = Number(Boolean(pose));
        if (present !== active[ring]) {
          active[ring] = present;
          topologyChanged = true;
        }
        missing[ring+1]=missing[ring]+1-present;
        if (!pose) continue;
        available++;
        if (!tierRings[tier][ring]) continue;
        const {center, across, axis, warp} = pose;
        if (handSurface) {
          const at=10*ring;
          if (!warp && frames[at+9]===scale &&
              frames[at]===center.x && frames[at+1]===center.y && frames[at+2]===center.z &&
              frames[at+3]===across.x && frames[at+4]===across.y && frames[at+5]===across.z &&
              frames[at+6]===axis.x && frames[at+7]===axis.y && frames[at+8]===axis.z) continue;
          center.toArray(frames,at); across.toArray(frames,at+3); axis.toArray(frames,at+6);
          frames[at+9]=warp?NaN:scale;
        }
        for (const vertex of verticesByRing[ring]) {
          const restX = digit && flipWinding ? -rest[vertex*2] : rest[vertex*2];
          const restZ = rest[vertex*2+1];
          const x = restX * scale, z = restZ * scale;
          const correction = warp?.(restX, restZ, vertex);
          const at = vertex * 3;
          const px=Math.fround(center.x + across.x * x + axis.x * z + (correction?.x ?? 0));
          const py=Math.fround(center.y + across.y * x + axis.y * z + (correction?.y ?? 0));
          const pz=Math.fround(center.z + across.z * x + axis.z * z + (correction?.z ?? 0));
          if(handSurface && points[at]===px && points[at+1]===py && points[at+2]===pz) continue;
          points[at]=px; points[at+1]=py; points[at+2]=pz;
          if(handSurface) {moved[vertex]=1; changed++;}
        }
      }
      if (topologyChanged) {
        let count = 0;
        if (available === levels.length && !openStart && !joinedSockets) {
          index.array.set(indices);
          count = indices.length;
        } else if (available) {
          for (let i = 0; i < indices.length; i += 3) {
            const a = indices[i], b = indices[i + 1], c = indices[i + 2];
            const ra = ringOf[a], rb = ringOf[b], rc = ringOf[c];
            if (!active[ra] || !active[rb] || !active[rc]) continue;
            if(tier && missing[Math.max(ra,rb,rc)+1]!==missing[Math.min(ra,rb,rc)]) continue;
            if (openStart && ra === 0 && rb === 0 && rc === 0) continue;
            if (socketCaps && (socketCaps[i/3] & joinedSockets)) continue;
            index.array[count++] = a;
            index.array[count++] = b;
            index.array[count++] = c;
          }
          if(capProximal && part.name==='Arm') {
            const first=active.indexOf(1);
            if(first>0 && active[first+1]) {
              if(!forearmCaps.has(first)) {
                const ring=verticesByRing[first].slice().sort((a,b)=>
                  Math.atan2(rest[2*a],rest[2*a+1])-Math.atan2(rest[2*b],rest[2*b+1]));
                forearmCaps.set(first,ring.slice(1,-1).flatMap((v,j)=>[ring[0],ring[j+2],v]));
              }
              const cap=forearmCaps.get(first);
              index.array.set(cap,count);
              count+=cap.length;
            }
          }
        }
        geometry.setDrawRange(0, count);
        if (count) {
          index.clearUpdateRanges();
          index.addUpdateRange(0, count);
          index.needsUpdate = true;
        }
        wasOpen = openStart;
        wasCut = capProximal;
        openSockets = joinedSockets;
        drawnTier=tier;
        neighbors=null;
      }
      body.visible = geometry.drawRange.count > 0;
      fallback.layers.mask = body.visible ? 0 : baselineLayer;
      if (!body.visible) return false;
      const geometryChanged=!handSurface || !ready || changed>0 || topologyChanged;
      if(!geometryChanged && !smoothSeams && !hadSeams) {if(digit && handContact) blendRim(); return true;}
      if (geometryChanged) {
        if (fairPalm && joinedSockets) {
          const closeup=handContact?.closeup?.value ?? 1;
          const quality=handContact?.quality?.value ?? 1;
          fairPalm(points,displayed,closeup>.6 && quality>.55 ? 8 : closeup>.2 ? 4 : 2);
        }
        else if (fairPalm) displayed.set(points);
        if(handSurface && !fairPalm && ready && !topologyChanged && changed<template.count/4) {
          neighbors=patchNormals(points,rawNormals,index.array,geometry.drawRange.count,moved,neighbors);
        } else {
          updateSmoothNormals(displayed, rawNormals, index.array, geometry.drawRange.count);
        }
        positions.needsUpdate = true;
      }
      if (palm || (digit && handContact && geometryChanged)) normals.set(rawNormals);
      smoothSeams?.(normals);
      if(digit && handContact) blendRim();
      hadSeams=Boolean(smoothSeams);
      normal.needsUpdate = true;
      ready=true;
      return true;
    },
  };
}
