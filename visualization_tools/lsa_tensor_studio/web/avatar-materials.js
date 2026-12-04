import * as THREE from './vendor/three/three.module.min.js';

// Match Three's area-weighted smooth normals in face order, using only the drawn
// triangles. The unused tail of the index buffer can belong to an earlier pose.
export function updateSmoothNormals(points, normals, indices, count) {
  normals.fill(0);
  for (let i = 0; i < count; i += 3) {
    const a = 3 * indices[i], b = 3 * indices[i + 1], c = 3 * indices[i + 2];
    const cbx = points[c] - points[b], abx = points[a] - points[b];
    const cby = points[c + 1] - points[b + 1], aby = points[a + 1] - points[b + 1];
    const cbz = points[c + 2] - points[b + 2], abz = points[a + 2] - points[b + 2];
    const x = cby * abz - cbz * aby;
    const y = cbz * abx - cbx * abz;
    const z = cbx * aby - cby * abx;
    normals[a] += x;
    normals[a + 1] += y;
    normals[a + 2] += z;
    normals[b] += x;
    normals[b + 1] += y;
    normals[b + 2] += z;
    normals[c] += x;
    normals[c + 1] += y;
    normals[c + 2] += z;
  }
  for (let i = 0; i < normals.length; i += 3) {
    const x = normals[i], y = normals[i + 1], z = normals[i + 2];
    const inverse = 1 / (Math.sqrt(x * x + y * y + z * z) || 1);
    normals[i] = x * inverse;
    normals[i + 1] = y * inverse;
    normals[i + 2] = z * inverse;
  }
}

const SKIN_DETAIL = `
  vec3 p = vLsaSurface * 6.4;
  float mottle = lsaNoise(p * 2.1) * 0.75 + lsaNoise(p * 5.7) * 0.25;
  float pores = smoothstep(0.52, 0.91, lsaNoise(p * 73.0));
  float tint = (mottle - 0.48) * 0.13 - pores * 0.032;
  diffuseColor.rgb *= vec3(1.0 + tint * 0.54, 1.0 + tint, 1.0 + tint * 1.31);
  diffuseColor.rgb += vec3(0.020, 0.004, 0.001) * smoothstep(0.43, 0.72, mottle);
`;
const CLOTH_FUNCTIONS = `
  varying vec3 vLsaClothNormal;
  uniform sampler2D lsaKnitMap;
  uniform float lsaKnitReady;

  float lsaProceduralKnit(vec3 point) {
    vec2 thread = vec2(point.x + 0.42 * point.z, point.y - 0.23 * point.z) * vec2(649.0, 690.0);
    float rows = cos(thread.y + 0.48 * cos(thread.x));
    float fibers = 0.72 + 0.28 * cos(thread.x + 0.26 * thread.y);
    float footprint = max(fwidth(thread.x), fwidth(thread.y));
    return 0.5 + 0.26 * rows * fibers * (1.0 - smoothstep(0.82, 2.5, footprint));
  }

  float lsaWovenHeight() {
    if (lsaKnitReady < 0.5) return lsaProceduralKnit(vLsaSurface);
    vec3 weights = pow(abs(vLsaClothNormal), vec3(4.0));
    weights /= max(weights.x + weights.y + weights.z, 0.0001);
    vec3 p = vLsaSurface * 14.0;
    // Leave UVs unwrapped so mipmapping sees continuous surface derivatives.
    float side = texture2D(lsaKnitMap, p.zy + vec2(0.37, 0.0)).r;
    float top = texture2D(lsaKnitMap, p.xz + vec2(0.17, 0.29)).r;
    float front = texture2D(lsaKnitMap, p.xy).r;
    return mix(0.5, dot(weights, vec3(side, top, front)), clamp(weights.x + weights.y + weights.z, 0.0, 1.0));
  }

  vec3 lsaClothMicroNormal(vec3 base, float height, float facing) {
    vec3 tangentX = dFdx(-vViewPosition);
    vec3 tangentY = dFdy(-vViewPosition);
    vec3 basisX = cross(tangentY, base);
    vec3 basisY = cross(base, tangentX);
    float determinant = dot(tangentX, basisX) * facing;
    vec2 slope = vec2(dFdx(height), dFdy(height)) * 0.00048;
    float valid = step(1e-10, abs(determinant));
    vec3 gradient = (basisX * slope.x + basisY * slope.y) * (valid * sign(determinant) / max(abs(determinant), 1e-10));
    gradient *= min(1.0, 0.21 / max(length(gradient), 0.0001));
    return normalize(base - gradient);
  }
`;
const CLOTH_DETAIL = `
  float lsaClothHeight = lsaWovenHeight();
  float drape = lsaNoise(vLsaSurface * 14.0) - 0.5;
  diffuseColor.rgb *= 1.0 + (lsaClothHeight - 0.5) * 0.19 + drape * 0.09;
`;
const HAIR_DETAIL = `
  vec3 p = normalize(vLsaSurface + vec3(0.0, 0.035, 0.0));
  float azimuth = atan(p.z, p.x);
  float bow = p.y * 0.72 + pow(abs(p.y), 2.0) * (0.19 + 0.12 * p.x);
  float strand = 0.5 + 0.5 * sin((azimuth + bow) * 174.0 + 2.0 * lsaNoise(p * 15.0));
  float groups = lsaNoise(p * 12.0) * 0.65 + lsaNoise(p * 31.0) * 0.35;
  diffuseColor.rgb *= 0.78 + strand * 0.10 + groups * 0.24;
  diffuseColor.rgb += vec3(0.042, 0.023, 0.012) * pow(groups, 2.0);
`;

const BASIC_PROPERTIES = {
  skin: {roughness: 0.59, clearcoat: 0.085, clearcoatRoughness: 0.6, specularIntensity: 0.65},
  cloth: {roughness: 0.96, sheen: 0.52, sheenRoughness: 1, sheenColor: 0xa5b2b1, specularIntensity: 0.26},
  hair: {roughness: 0.55, clearcoat: 0.09, clearcoatRoughness: 0.58, specularIntensity: 0.85},
  nail: {roughness: 0.43, clearcoat: 0.23, clearcoatRoughness: 0.43, specularIntensity: 0.66},
  eyes: {roughness: 0.37, clearcoat: 0.3, clearcoatRoughness: 0.33},
  mouth: {roughness: 0.71, specularIntensity: 0.38},
};

const PATTERNS = {skin: SKIN_DETAIL, cloth: CLOTH_DETAIL, hair: HAIR_DETAIL};
// Median linear albedo of the dark MANUS atlas on the proximal wrist (876
// vertices, 13–40 mm from the base), and the exact Blender forearm rim color.
const wristLight=new THREE.Color().setRGB(168/255,92/255,67/255);
const wristDark=new THREE.Color().setRGB(.162029,.074214,.049707);
const toneWeights=[0,.30,.65,1];
const skinColors=new WeakMap();
export function atlasToneWeight(index) {
  return toneWeights[THREE.MathUtils.clamp(Math.round(Number(index)||0),0,3)];
}
export function wristAlbedo(index,target) {
  return target.copy(wristLight).lerp(wristDark,atlasToneWeight(index));
}
export function registerSkinMaterial(material) {
  if(!skinColors.has(material))skinColors.set(material,material.color.clone());
  return material;
}
export function applyAvatarSkinTone(scene,index) {
  const wrist=wristAlbedo(index,new THREE.Color()),seen=new Set();
  const ratio=new THREE.Color().setRGB(wrist.r/wristLight.r,wrist.g/wristLight.g,wrist.b/wristLight.b);
  scene.traverse(mesh=>{
    if(!mesh.isMesh)return;
    for(const material of Array.isArray(mesh.material)?mesh.material:[mesh.material]) {
      const base=skinColors.get(material);
      if(!base || seen.has(material))continue;
      material.color.copy(base).multiply(ratio);
      seen.add(material);
    }
  });
}

let knitUniforms;

function clothTexture() {
  if (knitUniforms) return knitUniforms;
  const neutral = new THREE.DataTexture(new Uint8Array([128, 128, 128, 255]), 1, 1);
  neutral.needsUpdate = true;
  knitUniforms = {lsaKnitMap: {value: neutral}, lsaKnitReady: {value: 0}};
  if (typeof document === 'undefined') return knitUniforms;
  const url = new URL('./assets/knit-blender.png', import.meta.url).href;
  const image = new THREE.TextureLoader().load(url, texture => {
    knitUniforms.lsaKnitMap.value = texture;
    knitUniforms.lsaKnitReady.value = 1;
    neutral.dispose();
    window.dispatchEvent(new Event('lsa-avatar-knit-loaded'));
  }, undefined, () => image.dispose());
  image.name = 'Trama horneada en Blender';
  image.colorSpace = THREE.NoColorSpace;
  image.wrapS = image.wrapT = THREE.RepeatWrapping;
  image.magFilter = THREE.LinearFilter;
  image.minFilter = THREE.LinearMipmapLinearFilter;
  image.anisotropy = 4;
  return knitUniforms;
}

function shadeDetail(material, name, expression) {
  const cloth = name === 'cloth';
  const textureUniforms = cloth ? clothTexture() : null;
  material.customProgramCacheKey = () => `lsa-avatar-detail-2:${name}`;
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\nvarying vec3 vLsaSurface;${cloth ? '\nvarying vec3 vLsaClothNormal;' : ''}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>\nvLsaSurface = position;${cloth ? '\nvLsaClothNormal = normal;' : ''}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        varying vec3 vLsaSurface;
        float lsaHash(vec3 p) {
          p = fract(p * 0.3183099 + vec3(0.11, 0.19, 0.33));
          p *= 17.0;
          return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
        }
        float lsaNoise(vec3 point) {
          vec3 i = floor(point);
          vec3 v = fract(point);
          vec3 f = v * v * (3.0 - 2.0 * v);
          return mix(
            mix(mix(lsaHash(i), lsaHash(i + vec3(1, 0, 0)), f.x),
                mix(lsaHash(i + vec3(0, 1, 0)), lsaHash(i + vec3(1, 1, 0)), f.x), f.y),
            mix(mix(lsaHash(i + vec3(0, 0, 1)), lsaHash(i + vec3(1, 0, 1)), f.x),
                mix(lsaHash(i + vec3(0, 1, 1)), lsaHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
        }
        ${cloth ? CLOTH_FUNCTIONS : ''}
      `)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${cloth ? expression : `{${expression}}`}`);
    if (cloth) {
      Object.assign(shader.uniforms, textureUniforms);
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
          roughnessFactor = clamp(roughnessFactor + (lsaClothHeight - 0.5) * 0.07, 0.81, 1.0);`)
        .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
          normal = lsaClothMicroNormal(normal, lsaClothHeight, faceDirection);`);
    }
  };
}

export function avatarMaterial(surface, color, options = {}) {
  const compact = typeof window !== 'undefined' && window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
  if (compact && ['skin', 'cloth', 'hair'].includes(surface)) {
    const material = new THREE.MeshStandardMaterial({color, roughness: BASIC_PROPERTIES[surface].roughness, ...options});
    if (surface === 'cloth') {
      material.customProgramCacheKey = () => 'lsa-knit-mobile';
      material.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, clothTexture());
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec2 lsaFabricUV;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nlsaFabricUV = vec2(position.x + .48 * position.z, position.y) * 14.;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec2 lsaFabricUV; uniform sampler2D lsaKnitMap; uniform float lsaKnitReady;')
          .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1. + lsaKnitReady * .16 * (texture2D(lsaKnitMap, lsaFabricUV).r - .5);');
      };
    }
    return surface==='skin' ? registerSkinMaterial(material) : material;
  }
  const material = new THREE.MeshPhysicalMaterial({color, ...BASIC_PROPERTIES[surface], ...options});
  if (PATTERNS[surface]) shadeDetail(material, surface, PATTERNS[surface]);
  return surface==='skin' ? registerSkinMaterial(material) : material;
}

export function eyeMaterial() {
  const material = avatarMaterial('eyes', 0xffffff, {side: THREE.DoubleSide, roughness: .45, clearcoat: .12});
  const gaze = {value: new THREE.Vector3(0, 0, 0)};
  const pigment = {value: null};
  const hasPigment = {value: 0};
  material.customProgramCacheKey = () => 'lsa-iris-in-aperture';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {lsaGaze: gaze, lsaPigment: pigment, lsaHasPigment: hasPigment});
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLsaEye;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLsaEye = uv;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vLsaEye;
      uniform vec3 lsaGaze;
      uniform sampler2D lsaPigment;
      uniform float lsaHasPigment;
    `).replace('#include <color_fragment>', `#include <color_fragment>
      float canthus = smoothstep(0.32, 0.53, abs(vLsaEye.x));
      vec3 sclera = mix(vec3(0.67, 0.62, 0.55), vec3(0.45, 0.238, 0.205), canthus * 0.64);
      vec2 delta = (vLsaEye - lsaGaze.xy) / max(0.001, lsaGaze.z);
      float radius = length(delta);
      float angle = atan(delta.y, delta.x) / 6.2831853;
      float edge = clamp(fwidth(radius), 0.015, 0.13);
      float coverage = (1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius)) * step(0.001, lsaGaze.z);
      vec3 fallbackIris = mix(vec3(0.24, 0.16, 0.085), vec3(0.036, 0.045, 0.022),
        smoothstep(0.63, 1.0, radius));
      vec3 iris = mix(fallbackIris, texture2D(lsaPigment, vec2(fract(angle + 1.0), (0.5 + 17.0 * radius) / 18.0)).rgb,
        lsaHasPigment);
      iris = mix(vec3(0.012, 0.009, 0.009), iris, smoothstep(0.39 - edge, 0.39 + edge, radius));
      float glint = 1.0 - smoothstep(0.07, 0.17, length(delta - vec2(-0.23, 0.27)));
      iris = mix(iris, vec3(0.88, 0.90, 0.88), glint * 0.74);
      diffuseColor.rgb *= mix(sclera, iris, coverage);
    `);
  };
  return {material, gaze: gaze.value, setPigment(texture) {
    pigment.value = texture;
    hasPigment.value = Number(Boolean(texture));
  }};
}

function backdropTexture() {
  const canvas = document.createElement('canvas');
  canvas.width = 512;
  canvas.height = 384;
  const context = canvas.getContext('2d', {alpha: false});
  if (!context) return new THREE.Color(0x15202a);
  const base = context.createLinearGradient(0, 0, 0, canvas.height);
  base.addColorStop(0, '#253642');
  base.addColorStop(.55, '#19262f');
  base.addColorStop(1, '#10171e');
  context.fillStyle = base;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const spotlight = context.createRadialGradient(243, 143, 5, 243, 143, 250);
  spotlight.addColorStop(0, 'rgba(109,150,155,.29)');
  spotlight.addColorStop(.62, 'rgba(57,99,111,.13)');
  spotlight.addColorStop(1, 'rgba(18,33,41,0)');
  context.fillStyle = spotlight;
  context.fillRect(0, 0, canvas.width, canvas.height);
  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

export function installStudioLighting(scene, renderer) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  scene.background = backdropTexture();
  const surround = new THREE.HemisphereLight(0xe4eff3, 0x8a5947, 1.26);
  const main = new THREE.DirectionalLight(0xffe2c5, 2.22);
  main.position.set(-3.1, 3.1, 4.2);
  const fill = new THREE.DirectionalLight(0xc7ddec, 0.94);
  fill.position.set(4, 0.4, 3.2);
  const edge = new THREE.DirectionalLight(0xb0d9e4, 1.44);
  edge.position.set(1.2, 3.4, -2.5);
  scene.add(surround, main, fill, edge);
  return {
    setPreset(preset) {
      const raking = preset === 'raking';
      main.position.set(...(raking ? [-5.8, 1.45, .95] : [-3.1, 3.1, 4.2]));
      main.intensity = raking ? 2.85 : 2.22;
      fill.intensity = raking ? .44 : .94;
      surround.intensity = raking ? .91 : 1.26;
      edge.intensity = raking ? 1.05 : 1.44;
    },
  };
}
