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
  #ifndef USE_MAP
  vec3 p = vLsaSurface * 6.4;
  float mottle = lsaNoise(p * 2.1) * 0.75 + lsaNoise(p * 5.7) * 0.25;
  vec3 porePoint = p * 73.0;
  float poreFootprint = max(length(dFdx(porePoint)), length(dFdy(porePoint)));
  float pores = 0.0;
  if (poreFootprint < 1.85) {
    pores = smoothstep(0.52, 0.91, lsaNoise(porePoint)) * (1.0 - smoothstep(0.6, 1.85, poreFootprint));
  }
  float tint = (mottle - 0.48) * 0.13 - pores * 0.032;
  diffuseColor.rgb *= vec3(1.0 + tint * 0.54, 1.0 + tint, 1.0 + tint * 1.31);
  diffuseColor.rgb += vec3(0.020, 0.004, 0.001) * smoothstep(0.43, 0.72, mottle);
  #endif
`;
const CLOTH_FUNCTIONS = `
  varying vec3 vLsaClothNormal;
  uniform sampler2D lsaKnitMap;
  uniform float lsaKnitReady;
  uniform vec3 lsaKnitChannel;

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
    vec3 side = texture2D(lsaKnitMap, p.zy + vec2(0.37, 0.0)).rgb;
    vec3 top = texture2D(lsaKnitMap, p.xz + vec2(0.17, 0.29)).rgb;
    vec3 front = texture2D(lsaKnitMap, p.xy).rgb;
    return mix(0.5, dot(weights.x * side + weights.y * top + weights.z * front, lsaKnitChannel),
      clamp(weights.x + weights.y + weights.z, 0.0, 1.0));
  }

  vec3 lsaClothMicroNormal(vec3 base, float height, float facing) {
    vec3 tangentX = dFdx(-vViewPosition);
    vec3 tangentY = dFdy(-vViewPosition);
    vec3 basisX = cross(tangentY, base);
    vec3 basisY = cross(base, tangentX);
    float determinant = dot(tangentX, basisX) * facing;
    vec2 slope = vec2(dFdx(height), dFdy(height)) * 0.00062;
    float valid = step(1e-10, abs(determinant));
    vec3 gradient = (basisX * slope.x + basisY * slope.y) * (valid * sign(determinant) / max(abs(determinant), 1e-10));
    gradient *= min(1.0, 0.21 / max(length(gradient), 0.0001));
    return normalize(base - gradient);
  }
`;
const CLOTH_DETAIL = `
  float lsaClothHeight = lsaWovenHeight();
  float drape = lsaNoise(vLsaSurface * 14.0) - 0.5;
  diffuseColor.rgb *= 1.0 + (lsaClothHeight - 0.5) * 0.25 + drape * 0.09;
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
  knitUniforms = {lsaKnitMap: {value: neutral}, lsaKnitReady: {value: 0}, lsaKnitChannel: {value: new THREE.Vector3(1,0,0)}};
  if (typeof document === 'undefined') return knitUniforms;
  const url = new URL('./assets/knit-blender.png', import.meta.url).href;
  const image = new THREE.TextureLoader().load(url, texture => {
    knitUniforms.lsaKnitMap.value = texture;
    knitUniforms.lsaKnitReady.value = 1;
    neutral.dispose();
    window.dispatchEvent(new Event('lsa-avatar-knit-loaded'));
  }, undefined, () => image.dispose());
  image.name = 'Relieve textil RGB horneado en Blender';
  image.colorSpace = THREE.NoColorSpace;
  image.wrapS = image.wrapT = THREE.RepeatWrapping;
  image.magFilter = THREE.LinearFilter;
  image.minFilter = THREE.LinearMipmapLinearFilter;
  image.anisotropy = 4;
  return knitUniforms;
}

export function avatarKnitTexture() {
  const {lsaKnitReady, lsaKnitMap} = clothTexture();
  return lsaKnitReady.value ? lsaKnitMap.value : null;
}

function shadeDetail(material, name, expression) {
  const cloth = name === 'cloth';
  const textureUniforms = cloth ? clothTexture() : null;
  material.customProgramCacheKey = () => `lsa-avatar-detail-3:${name}`;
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
      material.customProgramCacheKey = () => 'lsa-knit-mobile-rgb';
      material.onBeforeCompile = shader => {
        Object.assign(shader.uniforms, clothTexture());
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nvarying vec2 lsaFabricUV;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nlsaFabricUV = vec2(position.x + .48 * position.z, position.y) * 14.;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\nvarying vec2 lsaFabricUV; uniform sampler2D lsaKnitMap; uniform float lsaKnitReady; uniform vec3 lsaKnitChannel;')
          .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= 1. + lsaKnitReady * .22 * (dot(texture2D(lsaKnitMap, lsaFabricUV).rgb, lsaKnitChannel) - .5);');
      };
    }
    return surface==='skin' ? registerSkinMaterial(material) : material;
  }
  const material = new THREE.MeshPhysicalMaterial({color, ...BASIC_PROPERTIES[surface], ...options});
  if (PATTERNS[surface]) shadeDetail(material, surface, PATTERNS[surface]);
  return surface==='skin' ? registerSkinMaterial(material) : material;
}

export function eyeMaterial(side) {
  const material = avatarMaterial('eyes', 0xffffff, {
    name: 'Superficie ocular', side: THREE.DoubleSide, ior: 1.376, roughness: .33,
    specularIntensity: .58, clearcoat: .24, clearcoatRoughness: .24,
  });
  const gaze = {value: new THREE.Vector3(0, 0, 0)};
  const pigment = {value: null};
  const hasPigment = {value: 0};
  const medialSign = {value: side === 0 ? -1 : side === 1 ? 1 : 0};
  const lidLight = {value: 1};
  material.userData.avatarGaze = gaze.value;
  material.userData.avatarEyeMedial = medialSign.value;
  material.userData.avatarLidLight = lidLight;
  material.customProgramCacheKey = () => 'lsa-optical-iris';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {lsaGaze: gaze, lsaPigment: pigment, lsaHasPigment: hasPigment,
      lsaEyeMedial: medialSign, lsaLidLight: lidLight});
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vLsaEye;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLsaEye = uv;');
    shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
      varying vec2 vLsaEye;
      uniform vec3 lsaGaze;
      uniform sampler2D lsaPigment;
      uniform float lsaHasPigment;
      uniform float lsaEyeMedial;
      uniform float lsaLidLight;
    `).replace('#include <color_fragment>', `#include <color_fragment>
      float medial = smoothstep(-0.1, 0.7, vLsaEye.x * 2.0 * lsaEyeMedial);
      float corner = smoothstep(0.32, 0.52, abs(vLsaEye.x)) * mix(0.23, 0.59, medial);
      float lidShade = 1.0 - 0.13 * smoothstep(0.032, 0.135, abs(vLsaEye.y));
      vec3 sclera = mix(vec3(0.59, 0.57, 0.53), vec3(0.37, 0.22, 0.199), corner) * lidShade;
      vec2 delta = (vLsaEye - lsaGaze.xy) / max(0.001, lsaGaze.z);
      float radius = length(delta);
      float angle = radius < 0.0001 ? 0.0 : atan(delta.y, delta.x) / 6.2831853;
      float edge = clamp(fwidth(radius), 0.015, 0.13);
      float coverage = (1.0 - smoothstep(1.0 - edge, 1.0 + edge, radius)) * step(0.001, lsaGaze.z);
      float fibre = 1.0 + 0.12 * sin(169.646 * angle + 9.0 * radius);
      vec3 radial = texture2D(lsaPigment, vec2(fract(angle + 1.0), (0.5 + 17.0 * min(radius, 1.0)) / 18.0)).rgb;
      float grain = mix(fibre, 0.68 + 2.20 * dot(radial, vec3(0.2126, 0.7152, 0.0722)), lsaHasPigment);
      grain = mix(grain, 1.0, smoothstep(0.038, 0.11, edge));
      float collarette = 1.0 - smoothstep(0.018, 0.135, abs(radius - 0.52));
      vec3 iris = mix(vec3(0.121, 0.079, 0.046), vec3(0.166, 0.106, 0.053), 0.46 * collarette) * grain;
      iris = mix(iris, vec3(0.023, 0.018, 0.015), smoothstep(0.81, 1.0, radius) * 0.94);
      iris = mix(vec3(0.008, 0.006, 0.005), iris, smoothstep(0.36 - edge, 0.36 + edge, radius));
      diffuseColor.rgb *= mix(sclera, iris, coverage) * lsaLidLight;
    `).replace('#include <lights_fragment_end>', `#include <lights_fragment_end>
      // A broad lamp reflection sits on the curved surface, upstream of tone mapping.
      #if NUM_DIR_LIGHTS > 0
        vec3 lsaDPdx = dFdx(geometryPosition), lsaDPdy = dFdy(geometryPosition);
        vec2 lsaUVdx = dFdx(vLsaEye), lsaUVdy = dFdy(vLsaEye);
        float lsaOrientation = sign(lsaUVdx.x * lsaUVdy.y - lsaUVdx.y * lsaUVdy.x);
        vec3 lsaTangent = lsaDPdx * lsaUVdy.y - lsaDPdy * lsaUVdx.y;
        vec3 lsaBitangent = lsaDPdy * lsaUVdx.x - lsaDPdx * lsaUVdy.x;
        lsaTangent *= lsaOrientation / max(1e-8, length(lsaTangent));
        lsaBitangent *= lsaOrientation / max(1e-8, length(lsaBitangent));
        float lsaDome = 0.43 * step(0.001, lsaGaze.z) * (1.0 - smoothstep(0.75, 1.22, radius));
        vec3 lsaCornea = normalize(normal + lsaDome * (delta.x * lsaTangent + delta.y * lsaBitangent));
        vec3 lsaReflected = reflect(-geometryViewDir, lsaCornea);
        float lsaFacing, lsaAim, lsaHighlight;
        #pragma unroll_loop_start
        for (int i = 0; i < NUM_DIR_LIGHTS; i++) {
          lsaFacing = step(0.0, dot(lsaCornea, directionalLights[i].direction));
          lsaAim = dot(lsaReflected, directionalLights[i].direction);
          lsaHighlight = 0.098 * smoothstep(0.980, 0.999, lsaAim) + 0.019 * smoothstep(0.94, 0.995, lsaAim);
          reflectedLight.directSpecular += directionalLights[i].color * lsaHighlight * lsaFacing * lsaLidLight;
        }
        #pragma unroll_loop_end
      #endif
    `);
  };
  return {material, gaze: gaze.value, setAperture(relativeOpening) {
    lidLight.value = .61 + .39 * THREE.MathUtils.smoothstep(relativeOpening, .012, .14);
  }, setPigment(texture) {
    pigment.value = texture;
    hasPigment.value = Number(Boolean(texture));
    material.userData.avatarIris = texture;
  }};
}

const STUDIO_LIGHTS = {
  studio: {keyPosition:[-3.2,3.0,4.5],keyColor:0xffecda,key:2.10,fill:1.05,ambient:1.23,edge:1.38,
    ground:0x968078,follow:.67,canvas:{ambient:.495,key:.43,fill:.19,edge:.19,color:[1,.995,.99]}},
  soft: {keyPosition:[-3.2,3.0,4.5],keyColor:0xffefdf,key:1.89,fill:1.20,ambient:1.31,edge:1.23,
    ground:0x998b84,follow:.76,canvas:{ambient:.50,key:.34,fill:.23,edge:.17,color:[1,.997,.992]}},
  raking: {keyPosition:[-5.8,1.45,.95],keyColor:0xffe2c5,key:2.85,fill:.44,ambient:.91,edge:1.05,
    ground:0x8a5947,follow:.18,canvas:{ambient:.36,key:.61,fill:.13,edge:.25,color:[1,.965,.923]}},
};

export function installStudioLighting(scene, renderer) {
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.04;
  const surround = new THREE.HemisphereLight(0xe4eff3);
  const main = new THREE.DirectionalLight();
  const fill = new THREE.DirectionalLight(0xd9e6f0);
  const edge = new THREE.DirectionalLight(0xb0d9e4);
  const fillHome=new THREE.Vector3(4,.65,3.6).normalize(), up=new THREE.Vector3(0,1,0);
  const direction=new THREE.Vector3(), lastView=new THREE.Vector3(), frontFill=new THREE.Vector3();
  let active, canvas;
  edge.position.set(1.2, 3.4, -2.5);
  scene.add(surround, main, fill, edge);

  function setPreset(preset) {
    active=Object.hasOwn(STUDIO_LIGHTS,preset) ? STUDIO_LIGHTS[preset] : STUDIO_LIGHTS.studio;
    main.position.fromArray(active.keyPosition);
    main.color.setHex(active.keyColor);
    surround.groundColor.setHex(active.ground);
    main.intensity=active.key;
    fill.intensity=active.fill;
    surround.intensity=active.ambient;
    edge.intensity=active.edge;
    fill.position.copy(fillHome);
    lastView.set(0,0,0);
    canvas={...active.canvas,dir:main.position.toArray(),fillDir:fillHome.toArray(),edgeDir:edge.position.toArray()};
  }

  function forView(camera) {
    direction.setFromMatrixColumn(camera.matrixWorld,2);
    if (!lastView.equals(direction)) {
      lastView.copy(direction);
      // Keep the shadows from the fixed key and lift the side currently facing the viewer.
      const weight=active.follow*(1-THREE.MathUtils.smoothstep(direction.z,.25,.97));
      frontFill.copy(direction).addScaledVector(up,.22).normalize();
      fill.position.copy(fillHome).lerp(frontFill,weight).normalize();
      fill.position.toArray(canvas.fillDir);
    }
    return canvas;
  }

  setPreset('studio');
  return {setPreset,forView};
}

export const AVATAR_BACKGROUNDS = [
  ['studio', 'Estudio'], ['dark', 'Gris oscuro'], ['light', 'Claro neutro'], ['chroma', 'Verde croma'],
  ['color', 'Color personalizado'], ['image', 'Imagen propia'],
];

const SOLID_COLORS = {dark:'#151e26',light:'#e2e3e2',chroma:'#00b140'};
const STORAGE_KEY = 'lsa-avatar-background';
const DEFAULT_COLOR = '#243b45';
const isColor = value => typeof value === 'string' && /^#[0-9a-f]{6}$/i.test(value);
const isPreset = value => AVATAR_BACKGROUNDS.some(([preset])=>preset===value);
const IMAGE_LIMIT = 1536;

function preference() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEY));
    if (saved && saved.mode !== 'image' && isPreset(saved.mode) && isColor(saved.color)) return saved;
  } catch { /* The viewer also works with storage blocked. */ }
  return {mode:'studio',color:DEFAULT_COLOR};
}

function paintStudio(context) {
  const base = context.createLinearGradient(0,0,0,384);
  base.addColorStop(0,'#253642');
  base.addColorStop(.55,'#19262f');
  base.addColorStop(1,'#10171e');
  context.fillStyle = base;
  context.fillRect(0,0,512,384);
  const spotlight = context.createRadialGradient(243,143,5,243,143,250);
  spotlight.addColorStop(0,'rgba(109,150,155,.29)');
  spotlight.addColorStop(.62,'rgba(57,99,111,.13)');
  spotlight.addColorStop(1,'rgba(18,33,41,0)');
  context.fillStyle = spotlight;
  context.fillRect(0,0,512,384);
}

export async function decodeAvatarBackground(file) {
  if (file.size > 20 * 1024 * 1024) throw Error('Elegí una imagen de hasta 20 MB.');
  const url = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = url;
    await image.decode();
    if (!image.naturalWidth || !image.naturalHeight) throw Error('Imagen vacía.');
    const scale = Math.min(1,IMAGE_LIMIT/Math.max(image.naturalWidth,image.naturalHeight));
    const bitmap = document.createElement('canvas');
    bitmap.width = Math.max(1,Math.round(image.naturalWidth*scale));
    bitmap.height = Math.max(1,Math.round(image.naturalHeight*scale));
    bitmap.getContext('2d').drawImage(image,0,0,bitmap.width,bitmap.height);
    return bitmap;
  } catch {
    throw Error('No se pudo abrir la imagen. Probá con JPG, PNG, WebP o AVIF.');
  } finally {
    URL.revokeObjectURL(url);
  }
}

export function createAvatarBackground(webgl) {
  let {mode,color} = preference();
  let image, viewportWidth = 512, viewportHeight = 384;
  const canvas = document.createElement('canvas');
  const context = canvas.getContext('2d',{alpha:false});
  let texture = null;

  function apply() {
    const withImage = mode === 'image';
    const limit = Math.min(1,IMAGE_LIMIT/Math.max(viewportWidth,viewportHeight));
    const width = withImage ? Math.max(1,Math.round(viewportWidth*limit)) : mode==='studio' ? 512 : 1;
    const height = withImage ? Math.max(1,Math.round(viewportHeight*limit)) : mode==='studio' ? 384 : 1;
    const resized = canvas.width!==width || canvas.height!==height;
    if (resized) {
      canvas.width=width;
      canvas.height=height;
    }
    if (mode==='studio') paintStudio(context);
    else {
      context.fillStyle = withImage ? SOLID_COLORS.dark : mode==='color' ? color : SOLID_COLORS[mode];
      context.fillRect(0,0,width,height);
      if (withImage) {
        const scale=Math.max(width/image.width,height/image.height);
        const w=image.width*scale,h=image.height*scale;
        context.drawImage(image,(width-w)/2,(height-h)/2,w,h);
      }
    }
    if (webgl && (!texture || resized)) {
      texture?.dispose();
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
    } else if (texture) texture.needsUpdate=true;
  }

  function save() {
    if (mode==='image') return;
    try { localStorage.setItem(STORAGE_KEY,JSON.stringify({mode,color})); }
    catch { /* Keep the current setting when persistence is unavailable. */ }
  }

  apply();
  return {
    canvas,
    get texture(){return texture;},
    get mode(){return mode;},
    get color(){return color;},
    get hasImage(){return Boolean(image);},
    select(next){
      if (!isPreset(next) || next==='image' && !image) return false;
      mode=next;
      apply();
      save();
      return true;
    },
    setColor(next){
      if (!isColor(next)) return;
      color=next;
      if (mode==='color') apply();
      save();
    },
    setImage(bitmap){image=bitmap;},
    resize(width,height){
      if (viewportWidth===width && viewportHeight===height) return;
      viewportWidth=width;
      viewportHeight=height;
      if (mode==='image') apply();
    },
    dispose(){
      texture?.dispose();
      canvas.remove();
      image=null;
    },
  };
}
