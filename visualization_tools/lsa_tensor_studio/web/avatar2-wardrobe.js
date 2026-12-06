import * as THREE from './vendor/three/three.module.min.js';
import {createCollarFit} from './avatar-collar.js';

export const AVATAR_WARDROBE = Object.freeze([
  Object.freeze({id: 'original', label: 'Original'}),
  Object.freeze({id: 'camisa', label: 'Camisa MANUS', color: '#b9b5a4', tile: 'camisa.png'}),
  Object.freeze({id: 'remera', label: 'Remera MANUS', color: '#477c8c', tile: 'remera.png'}),
  Object.freeze({id: 'buzo', label: 'Buzo de cuello redondo', torso:'TorsoBuzo', sleeve:'SleeveBuzo', end:1.83}),
  Object.freeze({id: 'campera', label: 'Campera con cierre', torso:'TorsoCampera', sleeve:'SleeveCampera', end:1.86}),
  Object.freeze({id: 'chaleco', label: 'Chaleco acolchado con remera', torso:'TorsoChaleco', sleeve:'SleeveChaleco', end:.63}),
]);

const wardrobeById = new Map(AVATAR_WARDROBE.map(preset => [preset.id, preset]));
const tileRoot = new URL('./assets/avatar2-wardrobe/', import.meta.url);
const white = new THREE.Color(0xffffff);
const garmentAsset = new URL('./assets/avatar-wardrobe.glb', import.meta.url);
const garmentFinish = {
  original: {scale:.78, grain:1, roughness:1, sheen:1, channel:0},
  buzo: {scale:.63, grain:1.50, roughness:1.03, sheen:1.19, channel:1},
  campera: {scale:.90, grain:.95, roughness:.83, sheen:.39, channel:2},
  chaleco: {scale:1.08, grain:.78, roughness:.91, sheen:.65, channel:2},
};
let pendingGarments;

export function loadAvatarGarments(readBlenderDetails) {
  const names = AVATAR_WARDROBE.filter(style => style.torso).flatMap(({torso,sleeve}) => [torso,sleeve]);
  pendingGarments ??= fetch(garmentAsset).then(async response => {
    if (!response.ok) throw new Error(`Vestuario HTTP ${response.status}`);
    const parts = await readBlenderDetails(await response.arrayBuffer(), new URL('.',garmentAsset).href, names);
    if (parts.size !== names.length) throw new Error('El archivo de vestuario está incompleto.');
    return parts;
  }).catch(error => {
    pendingGarments = null;
    throw error;
  });
  return pendingGarments;
}

function fabricShader(shader, uniforms) {
  Object.assign(shader.uniforms, uniforms);
  shader.vertexShader = shader.vertexShader.replace('#include <common>', `#include <common>
    attribute vec3 aAvatarFabric, aAvatarFabricNormal;
    uniform float lsaKnitScale;
    varying vec3 vAvatarFabric;`).replace('#include <begin_vertex>', `#include <begin_vertex>
    vAvatarFabric = aAvatarFabric;`)
    .replace('vLsaSurface = position;', 'vLsaSurface = aAvatarFabric * lsaKnitScale;')
    .replace('vLsaClothNormal = normal;', 'vLsaClothNormal = aAvatarFabricNormal;')
    .replace('vec2(position.x + .48 * position.z, position.y) * 14.', 'vec2(aAvatarFabric.x + .48 * aAvatarFabric.z, aAvatarFabric.y) * (14. * lsaKnitScale)');
  shader.fragmentShader = shader.fragmentShader.replace('#include <common>', `#include <common>
    uniform sampler2D lsaWardrobeTile;
    uniform float lsaWardrobeActive;
    uniform float lsaWardrobeFitted;
    uniform float lsaWardrobeDetail;
    varying vec3 vAvatarFabric;

    vec4 lsaWardrobeSwatch() {
      vec3 p = vAvatarFabric * vec3(5.0, 4.0, 5.0);
      vec2 w = abs(vAvatarFabric.xz);
      w *= w;
      float front = w.y / max(1e-5, w.x + w.y);
      return mix(texture2D(lsaWardrobeTile, p.zy), texture2D(lsaWardrobeTile, p.xy), front);
    }`)
    .replace('#include <color_fragment>', `#include <color_fragment>
      vec4 lsaWardrobeSample = vec4(1.0, 1.0, 1.0, 0.5);
      if (lsaWardrobeActive > 0.5) {
        lsaWardrobeSample = lsaWardrobeSwatch();
        diffuseColor.rgb *= lsaWardrobeSample.rgb *
          (1.0 + (lsaWardrobeSample.a - 0.5) * 0.13 * lsaWardrobeDetail);
      }`)
    // Reuse the physical material's installed cloth bump on desktop. The
    // compact material keeps its diffuse weave and avoids an extra normal pass.
    .replace('float lsaClothHeight = lsaWovenHeight();', `float lsaClothHeight = lsaWardrobeActive > 0.5
      ? mix(0.5, lsaWardrobeSample.a, lsaWardrobeDetail)
      : mix(0.5, lsaWovenHeight(), lsaWardrobeDetail);`)
    .replace('roughnessFactor = clamp(roughnessFactor + (lsaClothHeight - 0.5) * 0.07, 0.81, 1.0);',
      'roughnessFactor = clamp(roughnessFactor + (lsaClothHeight - 0.5) * 0.07, max(lsaWardrobeActive, lsaWardrobeFitted) > 0.5 ? 0.25 : 0.81, 1.0);')
    .replace('lsaKnitReady * .22', '(1.0 - lsaWardrobeActive) * lsaKnitReady * .22 * lsaWardrobeDetail');
}

function attachMaterial(material, canTexture, uniforms) {
  const base = {
    color: material.color.clone(), roughness: material.roughness, sheen: material.sheen, vertexColors: material.vertexColors,
    compile: material.onBeforeCompile, program: material.customProgramCacheKey,
  };
  if (canTexture) {
    const program = base.program.call(material);
    material.customProgramCacheKey = () => `${program}:avatar2-wardrobe`;
    material.onBeforeCompile = (shader, renderer) => {
      base.compile.call(material, shader, renderer);
      fabricShader(shader, uniforms);
    };
    material.needsUpdate = true;
  }
  return {material, canTexture, base};
}

function detachMaterial({material, base}) {
  material.color.copy(base.color);
  material.roughness = base.roughness;
  if (base.sheen != null) material.sheen = base.sheen;
  material.vertexColors = base.vertexColors;
  material.onBeforeCompile = base.compile;
  material.customProgramCacheKey = base.program;
  delete material.userData.avatarFabric;
  material.needsUpdate = true;
}

// The animation writes to its own position attribute; the textile samples the
// immutable template supplied by mountBlenderDeformer.
export function createAvatarWardrobe({onChange = () => {}, onError = () => {}} = {}) {
  const loader = new THREE.TextureLoader();
  const neutral = new THREE.DataTexture(new Uint8Array([255, 255, 255, 128]), 1, 1);
  neutral.needsUpdate = true;
  const uniforms = {
    lsaWardrobeTile: {value: neutral}, lsaWardrobeActive: {value: 0},
    lsaWardrobeFitted: {value:0}, lsaWardrobeDetail: {value: 1}, lsaKnitScale: {value:1},
    lsaKnitChannel: {value: new THREE.Vector3(1,0,0)},
  };
  const textures = new Map();
  const pending = new Map();
  const failures = new Set();
  const mutable = new Map();
  const geometries = new Set();
  const state = {preset: 'original', tint: null, roughness: 0.75, detail: 1};
  let disposed = false;

  function detach() {
    mutable.forEach(detachMaterial);
    mutable.clear();
    geometries.forEach(geometry => {
      geometry.deleteAttribute('aAvatarFabric');
      geometry.deleteAttribute('aAvatarFabricNormal');
    });
    geometries.clear();
  }

  function apply() {
    const preset = wardrobeById.get(state.preset);
    const texture = textures.get(preset.id);
    const finish = garmentFinish[preset.id] ?? garmentFinish.original;
    const tint = state.tint ? new THREE.Color(state.tint) : white;
    const styleColor = preset.color ? new THREE.Color(preset.color) : null;
    uniforms.lsaWardrobeTile.value = texture ?? neutral;
    uniforms.lsaWardrobeActive.value = texture ? 1 : 0;
    uniforms.lsaWardrobeFitted.value = preset.torso ? 1 : 0;
    const grain = state.detail * finish.grain;
    uniforms.lsaWardrobeDetail.value = grain;
    uniforms.lsaKnitScale.value = finish.scale;
    uniforms.lsaKnitChannel.value.set(0,0,0).setComponent(finish.channel,1);
    for (const {material, base, canTexture} of mutable.values()) {
      const useStyle = Boolean(styleColor && (texture || !canTexture));
      material.color.copy(useStyle ? styleColor : base.color).multiply(tint);
      material.roughness = useStyle ? state.roughness : Math.min(1, base.roughness * finish.roughness * state.roughness / 0.75);
      if (base.sheen != null) material.sheen = base.sheen * finish.sheen;
      material.userData.avatarFabric = canTexture ? {texture, detail:grain, scale:finish.scale, channel:finish.channel} : null;
      const vertexColors = useStyle && canTexture ? false : base.vertexColors;
      if (material.vertexColors !== vertexColors) {
        material.vertexColors = vertexColors;
        material.needsUpdate = true;
      }
    }
    onChange({...state, ready: !preset.tile || Boolean(texture), failed: failures.has(preset.id)});
  }

  function loadPreset() {
    const {id, tile} = wardrobeById.get(state.preset);
    if (!tile || textures.has(id) || pending.has(id) || failures.has(id)) return;
    const loading = loader.loadAsync(new URL(tile, tileRoot).href).then(texture => {
      if (disposed) {
        texture.dispose();
        return;
      }
      texture.name = `Tejido MANUS · ${id}`;
      texture.colorSpace = THREE.NoColorSpace;
      texture.wrapS = texture.wrapT = THREE.RepeatWrapping;
      texture.anisotropy = 4;
      texture.needsUpdate = true;
      textures.set(id, texture);
      if (state.preset === id) apply();
    }).catch(error => {
      failures.add(id);
      if (disposed || state.preset !== id) return;
      onError(error);
      apply();
    }).finally(() => pending.delete(id));
    pending.set(id, loading);
  }

  return {
    attach(parts, preset = state.preset) {
      if (disposed) return;
      detach();
      state.preset = preset;
      for (const part of parts) {
        const mesh = part?.object ?? part;
        if (!mesh?.isMesh) continue;
        const {geometry} = mesh;
        const {template, fabricNormal} = part;
        const canTexture = template?.itemSize === 3 && template.count === geometry.getAttribute('position').count;
        if (canTexture && !geometries.has(geometry)) {
          geometry.setAttribute('aAvatarFabric', template);
          geometry.setAttribute('aAvatarFabricNormal', fabricNormal ?? geometry.getAttribute('normal'));
          geometries.add(geometry);
        }
        for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
          if (!material.color || mutable.has(material)) continue;
          mutable.set(material, attachMaterial(material, canTexture, uniforms));
        }
      }
      loadPreset();
      apply();
    },
    update(changes = {}) {
      if (disposed) return;
      if (wardrobeById.has(changes.preset)) state.preset = changes.preset;
      if (changes.tint === null || /^#(?:[0-9a-f]{3}|[0-9a-f]{6})$/i.test(changes.tint ?? '')) state.tint = changes.tint;
      if (Number.isFinite(changes.roughness)) state.roughness = THREE.MathUtils.clamp(changes.roughness, 0.25, 1);
      if (Number.isFinite(changes.detail)) state.detail = THREE.MathUtils.clamp(changes.detail, 0, 1.7);
      loadPreset();
      apply();
    },
    dispose() {
      if (disposed) return;
      disposed = true;
      detach();
      textures.forEach(texture => texture.dispose());
      textures.clear();
      neutral.dispose();
    },
  };
}

export function mountGarment(rig, parts, style, mountBlenderDeformer) {
  const {shirt,neck,arms,torso:originalTorso}=rig.blenderAnatomy;
  if (!originalTorso || !neck || arms.some(arm=>arm && !arm.baseSleeve)) return null;
  const torso=mountBlenderDeformer(parts.get(style.torso),rig.torso.surface,[0,1],true,shirt);
  const sleeves=arms.map((arm,side)=>arm && mountBlenderDeformer(
    parts.get(style.sleeve),rig.limbs[side].sleeve.surface,[0,style.end],false,shirt));
  const fitCollar=createCollarFit(torso,neck);
  if (fitCollar && arms.every((arm,side)=>!arm || sleeves[side])) return {torso,sleeves,fitCollar};
  for (const part of [torso,...sleeves]) {
    if (!part) continue;
    part.object.removeFromParent();
    part.object.geometry.dispose();
    part.object.material.dispose();
  }
  return null;
}

export function bindAvatarWardrobe(rig,root,appearance,{signal,blenderDetails,render,draw}) {
  const listeners={signal};
  let garmentRequest=0, garmentLoading=false, garmentError='', activeGarment, originalGarment;
  let applyingGarment=false;
  const fittedGarments=new Map();
  function showWardrobeStatus(message) {
    appearance.status.textContent=message;
    appearance.status.hidden=!message;
  }
  const wardrobe = createAvatarWardrobe({onChange({preset,ready,failed}) {
    root.dataset.wardrobe = preset;
    root.dataset.wardrobeReady = String(ready && !garmentLoading);
    showWardrobeStatus(garmentLoading ? 'Cargando la prenda…' : garmentError || (failed
      ? 'No se pudo cargar la textura de la prenda.' : ready ? '' : 'Cargando la textura de la prenda…'));
    if (!applyingGarment) render();
  }});
  appearance.fabric.addEventListener('change',async()=>{
    const style=wardrobeById.get(appearance.fabric.value);
    if (!style) return;
    const request=++garmentRequest;
    const obsolete=()=>signal.aborted || request!==garmentRequest;
    garmentLoading=Boolean(style.torso && !fittedGarments.has(style.id));
    garmentError='';
    let next=style.torso ? fittedGarments.get(style.id) : originalGarment;
    if (garmentLoading) {
      root.dataset.wardrobeReady='false';
      showWardrobeStatus('Cargando la prenda…');
      try {
        const api=await blenderDetails();
        if (obsolete()) return;
        if (!api) throw new Error('El avatar necesita las mallas de Blender para este vestuario.');
        const parts=await loadAvatarGarments(api.readBlenderDetails);
        if (obsolete()) return;
        next=mountGarment(rig,parts,style,api.mountBlenderDeformer);
        if (!next) throw new Error('No se pudo ajustar la prenda al avatar.');
        fittedGarments.set(style.id,next);
      } catch (error) {
        if (obsolete()) return;
        console.warn('Vestuario de Blender',error);
        appearance.fabric.value=root.dataset.wardrobe || 'original';
        garmentLoading=false;
        garmentError='No se pudo cargar esta prenda.';
        wardrobe.update();
        return;
      }
      garmentLoading=false;
    }
    if (next && next!==activeGarment) {
      const anatomy=rig.blenderAnatomy;
      for (const part of [activeGarment.torso,...activeGarment.sleeves]) if (part) part.object.visible=false;
      anatomy.torso=next.torso;
      anatomy.fitCollar=next.fitCollar;
      anatomy.arms.forEach((arm,side)=>{if(arm)arm.sleeve=next.sleeves[side];});
      activeGarment=next;
      applyingGarment=true;
      wardrobe.attach([next.torso,...next.sleeves],style.id);
      applyingGarment=false;
      draw();
    } else wardrobe.update({preset:style.id});
  },listeners);
  appearance.roughness.addEventListener('input',()=>wardrobe.update({roughness:appearance.roughness.valueAsNumber}),listeners);
  appearance.detail.addEventListener('input',()=>wardrobe.update({detail:appearance.detail.valueAsNumber}),listeners);
  appearance.tint.addEventListener('input',()=>{
    wardrobe.update({tint:appearance.tint.value});
    appearance.resetTint.hidden = false;
  },listeners);
  appearance.resetTint.addEventListener('click',()=>{
    wardrobe.update({tint:null});
    appearance.tint.value = '#ffffff';
    appearance.tint.focus();
    appearance.resetTint.hidden = true;
  },listeners);

  function attachParts(garment) {
    wardrobe.attach([garment?.torso || rig.torso.surface,
      ...rig.limbs.map(({sleeve},index)=>garment?.sleeves[index] || sleeve?.surface)]);
  }

  return {
    attachFallback() { attachParts(); },
    attachAuthored() {
      const {torso,arms,fitCollar}=rig.blenderAnatomy;
      originalGarment=activeGarment={torso,sleeves:arms.map(arm=>arm?.sleeve),fitCollar};
      attachParts(originalGarment);
    },
    dispose:wardrobe.dispose,
  };
}
