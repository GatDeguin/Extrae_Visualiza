import * as THREE from './vendor/three/three.module.min.js';
import {AVATAR_BACKGROUNDS, avatarMaterial, avatarKnitTexture, createAvatarBackground, decodeAvatarBackground, eyeMaterial,
  installStudioLighting, applyAvatarSkinTone} from './avatar-materials.js';
import {applyHandMotion, palmAxes, wristNormals} from './hand-kinematics.js';
import {createPoseDerivatives, projectFrame} from './pose-derivatives.js';
import {LANDMARK_COUNT as COUNT, FACE_START as FACE, HAND_STARTS as HAND_OFFSETS} from './manus-estudio/h553-observations.js';
import {digitTissue, palmPoseFeatures} from './hand-tissue.js';
import {AXIS_Y, AXIS_Z, RING_STEPS, axisFrame, bodyProportions, fitBlenderArm, handClosure, midpoint,
  poseBody, profileAt, setSurface} from './body-anatomy.js';
import {createFaceClearance, createFaceContinuity, createNeutralFace, dentalArc, eyeSample, facialTissue, globeDepth, headEnvelope} from './face-anatomy.js';
import {createManusLOD} from './manus-lod.js';
import {createAvatar2Anatomy} from './avatar2-tissue.js';
import {AVATAR_WARDROBE, bindAvatarWardrobe} from './avatar2-wardrobe.js';
import {createCollarFit} from './avatar-collar.js';
import {createHandContinuity} from './hand-continuity.js';
import {createSigningContact} from './manus-estudio/signing-contact.js';
import {createBrowGrain, createFaceRefinement, createSkinContinuation, installBlenderHeadSkin,
  installBrowGrain, installCraniumSkin, installFacePhoto, loadFacePhoto}
  from './manus-estudio/face-photo.js';

export {projectFrame};
export {elbowCurve, fitBlenderArm, poseBody} from './body-anatomy.js';
export {palmAxes} from './hand-kinematics.js';
export {mountGarment} from './avatar2-wardrobe.js';

export function createAvatarSigningContact() {
  return createSigningContact(createFaceClearance(FACE_TRIANGLES));
}
const ANATOMY = {
  body: 0xc6cfdd, garment: 0x648fa1, trousers: 0x486776, skin: 0xd4a28c,
  darkSkin: 0xb28373, brow: 0x66483f, nail: 0xe3b3a4,
  hair: 0x493632, trim: 0x435e68, stitching: 0x73909b,
  facePoint: 0xf7b9a0, bodyPoint: 0xa0cad5, leftPoint: 0x80e5ca,
  rightPoint: 0xf3b9da, eyePoint: 0xf4de99, connection: 0xf4ddab,
};
const LAYERS = [
  ['body', 'Cuerpo', true], ['face', 'Rostro', true], ['left', 'Mano izquierda', true],
  ['right', 'Mano derecha', true], ['fingers', 'Dedos', true], ['iris', 'Iris', true],
  ['mesh', 'Malla', false], ['points', 'Puntos', false], ['links', 'Relaciones', false],
  ['bones', 'Huesos', false], ['muscles', 'Músculos', false], ['tendons', 'Tendones', false],
  ['inspectAnatomy', 'Identificar anatomía', false],
  ['dynamicTissue', 'Tejido dinámico', true], ['tiedHair', 'Pelo recogido', false],
];
const EYELIDS = [
  [362, 398, 384, 385, 386, 387, 388, 466, 263, 249, 390, 373, 374, 380, 381, 382],
  [33, 246, 161, 160, 159, 158, 157, 173, 133, 155, 154, 153, 145, 144, 163, 7],
];
const INNER_LIP = [78, 191, 80, 81, 82, 13, 312, 311, 310, 415, 308, 324, 318, 402, 317, 14, 87, 178, 88, 95];
const OUTER_LIP = [61, 185, 40, 39, 37, 0, 267, 269, 270, 409, 291, 375, 321, 405, 314, 17, 84, 181, 91, 146];
const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378,
  400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const BROWS = [
  [[300, 293, 334, 296, 336], [276, 283, 282, 295, 285]],
  [[70, 63, 105, 66, 107], [46, 53, 52, 65, 55]],
];
const FINGER_CHAINS = [[1, 2, 3, 4], [5, 6, 7, 8], [9, 10, 11, 12], [13, 14, 15, 16], [17, 18, 19, 20]];
const PALM_TRIANGLES = [[0, 1, 5], [1, 2, 5], [0, 5, 9], [0, 9, 13], [0, 13, 17]];
const LIMB_STEPS = 24;
const LIMB_SIDES = 18;
const DIGIT_STEPS = 19;
const DIGIT_SIDES = 12;
const EXPRESSION_COLUMNS = 25;
const EYE_ROWS = 7;
const MOUTH_ROWS = 5;
const LID_ROWS = 3;
const MIN_RELATIVE_OPENING = 0.0001;
const TOOTH_BOUNDARIES = [.09,.205,.345,.5,.655,.795,.91];
const TOOTH_COLUMNS = 5;

export function playbackDelayRatio(wallMs, poseIntervalMs, presentationHz) {
  // An interpolated update can land within one display period of a source PTS.
  // Both draws still use separate opportunities on the active display grid.
  return Math.min(wallMs / Math.max(poseIntervalMs, 1000 / presentationHz), 3);
}

function node(tag, className = '', text = '') {
  const element = document.createElement(tag);
  element.className = className;
  element.textContent = text;
  return element;
}

function action(text, label = text) {
  const button = node('button', 'model3d-button', text);
  button.type = 'button';
  button.setAttribute('aria-label', label);
  return button;
}

function createControls(container) {
  const root = node('section', 'model3d-tool');
  root.setAttribute('aria-label', 'Avatar articulado en 3D');
  const toolbar = node('div', 'model3d-toolbar');
  const viewLabel = node('label', 'model3d-select model3d-framing', 'Vista');
  const mode = node('select');
  for (const [value, title] of [
    ['avatar', 'Avatar completo'], ['face', 'Rostro · primer plano'], ['pose', 'Cuerpo · espacio local'],
    ['left', 'Mano izquierda · primer plano'], ['right', 'Mano derecha · primer plano'],
  ]) {
    const option = node('option', '', title);
    option.value = value;
    mode.append(option);
  }
  viewLabel.append(mode);
  const reset = action('Frente', 'Restablecer vista frontal');
  const threeQuarter = action('¾', 'Girar a la vista de tres cuartos');
  const profile = action('Perfil', 'Girar a la vista de perfil');
  const fitTake = action('Encuadrar toma');
  fitTake.removeAttribute('aria-label');
  fitTake.disabled = true;
  const options = node('details', 'model3d-layers');
  const summary = node('summary', '', 'Capas');
  const optionsPanel = node('div', 'model3d-layers-panel');
  const layers = {};
  const inputs = {};
  for (const [key, title, enabled] of LAYERS) {
    const label = node('label', 'model3d-check');
    const input = node('input');
    input.type = 'checkbox';
    input.checked = enabled;
    label.append(input, node('span', '', title));
    optionsPanel.append(label);
    layers[key] = enabled;
    inputs[key] = input;
  }
  const benchmark = action('Medir reproducción', 'Medir los intervalos de reproducción en este dispositivo');
  optionsPanel.append(benchmark);
  options.append(summary, optionsPanel);
  toolbar.append(viewLabel, reset, threeQuarter, profile, fitTake, options);
  const compare = action('Referencia de mano', 'Abrir la referencia fotorealista de la mano');
  compare.setAttribute('aria-expanded','false');
  toolbar.append(compare);

  const stage = node('div', 'model3d-stage');
  const notice = node('div', 'model3d-empty', 'Abrí un cuadro con puntos para animar el avatar.');
  notice.setAttribute('role', 'status');
  const fitNotice = node('span', 'model3d-fit-notice', 'Encuadrando la seña…');
  fitNotice.hidden = true;
  fitNotice.setAttribute('role', 'status');
  const faceNotice = node('span', 'model3d-face-notice', 'Rostro sin seguimiento · pose retenida');
  faceNotice.hidden = true;
  const selection = node('div', 'model3d-selection');
  selection.hidden = true;
  selection.setAttribute('role', 'status');
  stage.append(notice, selection, fitNotice, faceNotice);
  const foot = node('div', 'model3d-foot');
  const evidence = node('span', 'model3d-evidence', 'Profundidad relativa por región');
  foot.append(evidence, node('span', 'model3d-hint', 'Arrastrá para girar · Mayús para mover · rueda para zoom'));
  const takeStatus = node('span', 'model3d-evidence');
  takeStatus.setAttribute('role', 'status');
  takeStatus.hidden = true;
  foot.append(takeStatus);
  const performanceReport = node('output','model3d-perf');
  performanceReport.hidden = true;
  foot.append(performanceReport);
  const workspace = node('div','model3d-workspace');
  const reference = node('aside','model3d-reference');
  reference.hidden = true;
  const referenceLabel = node('label','model3d-select','Referencia sintética');
  const referenceAngle = node('select');
  const views = [['palma','Palma abierta'],['dorso','Dorso'],['canto','Borde del meñique'],['pinza','Pinza en tres cuartos']];
  for (const [key,title] of views) referenceAngle.append(new Option(title,key));
  referenceLabel.append(referenceAngle);
  const photo = node('img');
  photo.decoding = 'async';
  const referenceSide = node('span','model3d-hint');
  const orientReference = () => {
    const mirrored = mode.value === 'left';
    photo.classList.toggle('model3d-ref-mirror',mirrored);
    referenceSide.textContent = mirrored ? 'Mano derecha reflejada para la vista izquierda' : 'Mano derecha';
  };
  mode.addEventListener('change',orientReference);
  const showReference = () => {
    const [key,title] = views[referenceAngle.selectedIndex];
    photo.alt = 'Referencia fotorealista sintética de mano derecha. '+title;
    photo.src = new URL('./assets/referencias-mano/'+key+'.png', import.meta.url).href;
    orientReference();
  };
  referenceAngle.addEventListener('change',showReference);
  compare.addEventListener('click',() => {
    reference.hidden = !reference.hidden;
    compare.setAttribute('aria-expanded',String(!reference.hidden));
    workspace.classList.toggle('is-comparing',!reference.hidden);
    if (!reference.hidden) showReference();
  });
  reference.append(referenceLabel, photo, referenceSide);
  workspace.append(stage,reference);
  root.append(toolbar, workspace, foot);
  container.replaceChildren(root);
  return {root, toolbar, stage, notice, fitNotice, faceNotice, selection, evidence, mode, reset, threeQuarter, profile,
    fitTake, takeStatus, layers, inputs, benchmark, performanceReport};
}

function createAppearance(toolbar) {
  const menu = node('details', 'model3d-layers model3d-appearance');
  const panel = node('div', 'model3d-layers-panel');
  menu.append(node('summary', '', 'Apariencia'), panel);
  toolbar.append(menu);
  const field = (name, control) => {
    const label = node('label', 'model3d-select', name);
    label.append(control);
    panel.append(label);
    return control;
  };
  const select = (name, choices) => {
    const control = field(name, node('select'));
    for (const [value, label] of choices) control.add(new Option(label,value));
    return control;
  };
  const slider = (name, min, max, value) => {
    const input = field(name, node('input'));
    Object.assign(input, {type:'range', min, max, value, step:.05});
    return input;
  };
  const fabric = select('Vestuario', AVATAR_WARDROBE.map(({id,label}) => [id,label]));
  fabric.setAttribute('aria-label','Vestuario');
  fabric.parentElement.dataset.appearancePrimary = 'wardrobe';
  const tint = field('Color de prenda', node('input'));
  Object.assign(tint,{type:'color',value:'#ffffff'});
  const resetTint = action('Restablecer color');
  resetTint.hidden = true;
  panel.append(resetTint);
  const roughness = slider('Rugosidad de tela',.25,1,.75);
  const detail = slider('Detalle de tela',0,1.7,1);
  const light = select('Iluminación', [['studio','Estudio'],['soft','Estudio suave'],['raking','Lateral']]);
  light.parentElement.dataset.appearancePrimary = 'light';
  const quality = select('Calidad', [['adaptive','Adaptativa'],['detail','Detalle alto']]);
  quality.parentElement.dataset.appearancePrimary = 'quality';
  const hands = select('Manos', [['manus','Piel detallada'],['sculpt','Escultura anatómica']]);
  const skin = select('Tono de piel', ['Original','Intermedio claro','Intermedio oscuro','Oscuro']
    .map((label,index)=>[String(index),label]));
  const backdrop = select('Fondo', AVATAR_BACKGROUNDS);
  backdrop.setAttribute('aria-label','Fondo');
  backdrop.parentElement.dataset.appearancePrimary = 'background';
  const backdropColor = field('Color del fondo', node('input'));
  backdropColor.type = 'color';
  const backdropImage = field('Imagen de fondo', node('input'));
  backdropImage.type = 'file';
  backdropImage.accept = 'image/jpeg,image/png,image/webp,image/avif';
  backdropImage.parentElement.classList.add('model3d-background-file');
  const backdropStatus = node('output','model3d-appearance-status');
  backdropStatus.setAttribute('role','status');
  backdropStatus.hidden = true;
  panel.append(backdropStatus);
  const status = node('output', 'model3d-appearance-status');
  status.setAttribute('role','status');
  status.hidden = true;
  panel.append(status);
  return {fabric,tint,resetTint,roughness,detail,light,quality,hands,skin,status,backdrop,backdropColor,backdropImage,backdropStatus};
}

function mean(points) {
  if (!points.length || points.some(point => !point)) return null;
  return points.reduce((sum, point) => sum.add(point), new THREE.Vector3()).divideScalar(points.length);
}

function solid(color, roughness = 0.73, surface = 'skin') {
  return avatarMaterial(surface, color, {roughness, side: THREE.DoubleSide});
}

function mesh(group, geometry, material) {
  const object = new THREE.Mesh(geometry, material);
  object.visible = false;
  group.add(object);
  return object;
}

function ellipsoid(object, center, x, y, z, rotation = null) {
  object.visible = Boolean(center && Math.min(x, y, z) > 0);
  if (!object.visible) return;
  object.position.copy(center);
  object.scale.set(x, y, z);
  object.quaternion.copy(rotation || IDENTITY_ROTATION);
}

function surfaceGeometry(maxVertices, maxTriangles) {
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(maxVertices * 3), 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(new Float32Array(maxVertices * 3), 3).setUsage(THREE.DynamicDrawUsage));
  geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(maxTriangles * 3), 1));
  geometry.attributes.position.setUsage(THREE.DynamicDrawUsage);
  geometry.index.setUsage(THREE.DynamicDrawUsage);
  return geometry;
}

function makeScalp() {
  const sides = 60;
  const rows = 29;
  const coordinates = [];
  for (let row = 0; row < rows; row++) {
    const progress = row / (rows - 1);
    for (let column = 0; column < sides; column++) {
      const angle = column * Math.PI * 2 / sides;
      const front = (1 + Math.cos(angle)) / 2;
      const recession = 0.085 * Math.sin(angle * 2 + 0.5) * front ** 3;
      const hairline = 1.77 - 0.74 * front ** 1.38 + recession;
      const height = THREE.MathUtils.lerp(0.011, hairline, progress);
      const comb = Math.sin(angle * 14 + height * 10 + 0.9 * Math.sin(angle * 3));
      const ridge = (0.017 * comb + 0.018 * Math.sin(angle * 4 + height * 7)) * Math.sin(Math.PI * progress) ** 0.5;
      const radius = 1 + ridge;
      coordinates.push(Math.sin(height) * Math.sin(angle) * radius,
        Math.cos(height) * radius, Math.sin(height) * Math.cos(angle) * radius);
    }
  }
  const geometry = new THREE.BufferGeometry();
  geometry.setAttribute('position', new THREE.Float32BufferAttribute(coordinates, 3));
  geometry.setIndex(ringGrid(rows, sides).flat());
  geometry.computeVertexNormals();
  return geometry;
}

function ringGrid(rows, sides) {
  const result = [];
  for (let row = 0; row + 1 < rows; row++) {
    for (let side = 0; side < sides; side++) {
      const first = row * sides + side;
      const second = row * sides + ((side + 1) % sides);
      result.push([first, second, first + sides], [second, second + sides, first + sides]);
    }
  }
  return result;
}

function patchGrid(rows, columns) {
  const triangles = [];
  for (let row = 0; row < rows - 1; row++) {
    for (let column = 0; column < columns - 1; column++) {
      const a = row * columns + column;
      const b = a + columns;
      triangles.push([a, a + 1, b], [a + 1, b + 1, b]);
    }
  }
  return triangles;
}

function expressionPatch(group, rows, material, palette = null) {
  const triangles = patchGrid(rows, EXPRESSION_COLUMNS);
  const object = mesh(group, surfaceGeometry(rows * EXPRESSION_COLUMNS, triangles.length), material);
  object.frustumCulled = false;
  if (palette) {
    const colors = new Float32Array(rows * EXPRESSION_COLUMNS * 3);
    const shades = palette.map(color => new THREE.Color(color));
    for (let row = 0; row < rows; row++) {
      for (let column = 0; column < EXPRESSION_COLUMNS; column++) {
        const index = row * EXPRESSION_COLUMNS + column;
        shades[row].toArray(colors, index * 3);
      }
    }
    object.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  }
  return {object, triangles};
}

function enamelSurface(group, material, palette) {
  const local=patchGrid(3,TOOTH_COLUMNS);
  const triangles=[], positions=[], colors=[];
  const shades=palette.map(color=>new THREE.Color(color));
  for (let tooth=0;tooth<TOOTH_BOUNDARIES.length-1;tooth++) {
    const start=positions.length, left=TOOTH_BOUNDARIES[tooth]+.004, right=TOOTH_BOUNDARIES[tooth+1]-.004;
    const tint=1-.028*Math.abs(tooth-2.5);
    for (let row=0;row<3;row++) for (let column=0;column<TOOTH_COLUMNS;column++) {
      const fraction=column/(TOOTH_COLUMNS-1), flank=Math.abs(2*fraction-1);
      positions.push({u:THREE.MathUtils.lerp(left,right,fraction),row,flank});
      const color=shades[row], shade=tint*(1-.045*flank**2);
      colors.push(shade*color.r,shade*color.g,shade*color.b);
    }
    for(const face of local)triangles.push(face.map(index=>start+index));
  }
  const object=mesh(group,surfaceGeometry(positions.length,triangles.length),material);
  object.frustumCulled=false;
  object.geometry.setAttribute('color',new THREE.Float32BufferAttribute(colors,3));
  return {object,triangles,positions};
}

function tube(group, steps, sides, material) {
  const triangles = ringGrid(steps, sides);
  const surface = mesh(group, surfaceGeometry(steps * sides, triangles.length), material);
  surface.frustumCulled = false;
  return {surface, steps, sides, triangles};
}

const identityMatrix = new THREE.Matrix4();
const IDENTITY_ROTATION = new THREE.Quaternion();

export function createRig(scene) {
  const fineSphere = new THREE.SphereGeometry(1, 15, 10);
  const body = new THREE.Group();
  const face = new THREE.Group();
  const hands = [new THREE.Group(), new THREE.Group()];
  scene.add(body, face, ...hands);
  const skin = solid(ANATOMY.skin);
  const darkSkin = solid(ANATOMY.darkSkin);
  const clothes = solid(ANATOMY.garment, 0.94, 'cloth');
  const pants = solid(ANATOMY.trousers, 0.94, 'cloth');
  const shoes = solid(0x35474e,.85,'cloth');
  const seam = solid(ANATOMY.trim, 0.94, 'cloth');
  const fingernail = solid(ANATOMY.nail, 0.5, 'nail');
  const faceSurface = mesh(face, surfaceGeometry(478, FACE_TRIANGLES.length),
    avatarMaterial('skin', 0xffffff, {vertexColors: true, side: THREE.DoubleSide}));
  faceSurface.frustumCulled = false;
  faceSurface.geometry.setAttribute('uv',new THREE.BufferAttribute(new Float32Array(478*2),2));
  const colors = new Float32Array(478 * 3);
  for (let i = 0; i < 478; i++) new THREE.Color(ANATOMY.skin).toArray(colors, i * 3);
  faceSurface.geometry.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  const faceBack = tube(face, 12, FACE_OVAL.length, solid(ANATOMY.skin));
  const scalp = mesh(face, makeScalp(), solid(ANATOMY.hair, 0.72, 'hair'));
  const bunGeometry = new THREE.SphereGeometry(1, 32, 22);
  const bunVerts = bunGeometry.attributes.position, fiber = new THREE.Vector3();
  for(let i=0;i<bunVerts.count;i++) {
    fiber.fromBufferAttribute(bunVerts,i);
    const groove=.035*Math.cos(13*Math.atan2(fiber.z,fiber.x)+5*fiber.y)*(1-fiber.y**2);
    fiber.multiplyScalar(1+groove); bunVerts.setXYZ(i,fiber.x,fiber.y,fiber.z);
  }
  bunGeometry.computeVertexNormals();
  const bun=mesh(face,bunGeometry,scalp.material);
  const ears = Array.from({length: 2}, () => [mesh(face, fineSphere, skin), mesh(face, fineSphere, darkSkin)]);
  const pigments = (surface, roughness) => avatarMaterial(surface, 0xffffff,
    {vertexColors: true, side: THREE.DoubleSide, roughness});
  const mouth = expressionPatch(face, MOUTH_ROWS, pigments('mouth', .77),
    [0x6b383c, 0x52292e, 0x402329, 0x382127, 0x392227]);
  const teeth = enamelSurface(face,pigments('mouth',.47),[0xb29a89,0xd7c4ad,0xbaab99]);
  const lowerTeeth = enamelSurface(face,pigments('mouth',.53),[0xa58a80,0xc4b29e,0xa28b7e]);
  const brows = BROWS.map(() => {
    const ribbon = mesh(face, surfaceGeometry(10, 8), solid(ANATOMY.brow, 0.86, 'hair'));
    ribbon.frustumCulled = false;
    return ribbon;
  });
  const eyes = Array.from({length: 2}, (_, side) => {
    const group = new THREE.Group();
    face.add(group);
    const shade = eyeMaterial(side);
    const white = expressionPatch(group, EYE_ROWS, shade.material);
    white.object.geometry.setAttribute('uv', new THREE.BufferAttribute(
      new Float32Array(EYE_ROWS * EXPRESSION_COLUMNS * 2), 2).setUsage(THREE.DynamicDrawUsage));
    const rim = pigments('skin', .66);
    const upper = expressionPatch(group, LID_ROWS, rim, [0x7c4d49, 0xb27b70, ANATOMY.skin]);
    const lower = expressionPatch(group, LID_ROWS, rim, [0xa16b62, 0xc08c7b, ANATOMY.skin]);
    return {group, white, upper, lower, shade, sight:{}};
  });
  const torso = tube(body, 8, RING_STEPS, clothes);
  const collar = tube(body, 3, RING_STEPS, seam);
  const hem = tube(body, 2, RING_STEPS, seam);
  const pelvisShape = tube(body, 8, RING_STEPS, pants);
  const neck = tube(body, 9, LIMB_SIDES, skin);
  const limbSpecs = [
    {joints: [11, 13, 15], foot: null, arm: true}, {joints: [12, 14, 16], foot: null, arm: true},
    {joints: [23, 25, 27], foot: [29, 31], arm: false}, {joints: [24, 26, 28], foot: [30, 32], arm: false},
  ];
  const limbs = limbSpecs.map(spec => ({
    spec, shape: tube(body, LIMB_STEPS, LIMB_SIDES, spec.arm ? skin : pants),
    sleeve: spec.arm ? tube(body, 13, LIMB_SIDES, clothes) : null,
    cuff: spec.arm ? tube(body, 4, LIMB_SIDES, seam) : null,
    foot: spec.foot ? tube(body, 13, LIMB_SIDES, shoes) : null,
    shoeTop: spec.foot ? tube(body,6,LIMB_SIDES,shoes) : null,
    yoke: spec.foot ? tube(body,8,LIMB_SIDES,pants) : null,
    stance: {},
  }));
  const handModels = hands.map(group => {
    const sculpture = new THREE.Group();
    group.add(sculpture);
    const palm = mesh(sculpture, surfaceGeometry(5 * PALM_SIDES, 8 * PALM_SIDES), skin);
    palm.frustumCulled = false;
    const fingers = new THREE.Group();
    sculpture.add(fingers);
    return {group, sculpture, palm, fingers, digits: FINGER_CHAINS.map(chain => ({
      chain, shape: tube(fingers, DIGIT_STEPS, DIGIT_SIDES, skin),
      nail: mesh(fingers, fineSphere, fingernail),
    }))};
  });
  return {body, face, hands, faceSurface, faceBack, scalp, bun, ears, mouth, teeth, lowerTeeth, brows, eyes, torso,
    collar, hem, neck, limbs, handModels, pelvisShape};
}

function setFacePalette(geometry, topology) {
  const colors = geometry.attributes.color;
  const skin = new THREE.Color(ANATOMY.skin);
  const tint = skin.clone();
  const blush = new THREE.Color(0xcd9287);
  const lip = new THREE.Color(0xbd7974);
  const deepLip = new THREE.Color(0x945752);
  const cheeks = new Set(['cheek_left', 'cheek_right'].flatMap(key => topology?.regions?.[key] || []));
  const mouth = new Set(topology?.regions?.mouth || []);
  const veil = new Set();
  for (const [a, b] of topology?.edges?.face || []) {
    if (cheeks.has(a)) veil.add(b);
    if (cheeks.has(b)) veil.add(a);
  }
  for (let i = 0; i < 478; i++) {
    tint.copy(skin);
    const slot = FACE + i;
    if (cheeks.has(slot)) tint.lerp(blush, 0.40);
    else if (veil.has(slot)) tint.lerp(blush, 0.20);
    if (mouth.has(slot)) tint.lerp(lip, 0.31);
    if (OUTER_LIP.includes(i)) tint.lerp(lip, 0.43);
    const inner = INNER_LIP.indexOf(i);
    if (inner >= 0) tint.lerp(deepLip, inner <= 10 ? 0.69 : 0.51);
    colors.setXYZ(i, tint.r, tint.g, tint.b);
  }
  colors.needsUpdate = true;
}

export function fitCranium(model, face, frame, center, radii) {
  const count = model.steps * FACE_OVAL.length;
  const pool = model.pool ??= Array.from({length: count}, () => new THREE.Vector3());
  const vertices = model.vertices ??= new Array(count);
  const delta = new THREE.Vector3();
  for (let i = 0; i < FACE_OVAL.length; i++) {
    const point = face[FACE_OVAL[i]];
    if (!point) {
      for (let ring = 0; ring < model.steps; ring++) vertices[ring * FACE_OVAL.length + i] = null;
      continue;
    }
    delta.copy(point).sub(center);
    const x = delta.dot(frame.x) / radii.x, y = delta.dot(frame.y) / radii.y, z = delta.dot(frame.z) / radii.z;
    const lateral = Math.hypot(x, y) || 1e-8;
    const length = Math.hypot(lateral, z);
    const angle = Math.atan2(lateral, -z);
    const u = x / lateral, v = y / lateral;
    const lowerJaw = THREE.MathUtils.smoothstep(-y, .28, .82);
    // Follow meridians of the vault from the tracked face oval to the occiput.
    // The first ring is measured; the remainder stays inside the hair roots.
    vertices[i] = pool[i].copy(point);
    for (let ring = 1; ring < model.steps; ring++) {
      const at = ring * FACE_OVAL.length + i;
      const t = ring / (model.steps - 1);
      const lon = angle * (1 - t);
      const lat = Math.sin(lon), ny = lat * v, nz = -Math.cos(lon);
      const nape = THREE.MathUtils.smoothstep(-ny, .06, .60) * THREE.MathUtils.smoothstep(-nz, .25, .85);
      const jaw = THREE.MathUtils.smoothstep(-ny, .50, .95);
      const radius = THREE.MathUtils.lerp(length, .973 - .12 * nape - .16 * jaw,
        THREE.MathUtils.smoothstep(t, 0, .15));
      // Below the ears the mandible recedes upwards from the chin to the
      // mastoid instead of continuing around the underside of a sphere.
      const jawY = y * (1 - t) ** 1.5;
      let elevation = THREE.MathUtils.lerp(ny * radius, jawY, .70 * lowerJaw * THREE.MathUtils.smoothstep(-ny, .30, .80));
      const underChin=lowerJaw*Math.max(0,-v)**3*(1-THREE.MathUtils.smoothstep(t,0,.40));
      elevation=THREE.MathUtils.lerp(elevation,y,.80*underChin);
      vertices[at] = pool[at].copy(center).addScaledVector(frame.x, radii.x * lat * u * radius)
        .addScaledVector(frame.y, radii.y * elevation).addScaledVector(frame.z, radii.z * nz * radius);
    }
  }
  return vertices;
}

function smoothFaceSeam(front, back, face) {
  const frontNormals = front.geometry.attributes.normal;
  const backNormals = back.geometry.attributes.normal;
  if (!frontNormals || !backNormals) return;
  const a = new THREE.Vector3(), b = new THREE.Vector3();
  FACE_OVAL.forEach((id, ring) => {
    if (!face[id]) return;
    a.fromBufferAttribute(frontNormals, id);
    b.fromBufferAttribute(backNormals, ring);
    if (a.lengthSq() < 0.5 || b.lengthSq() < 0.5) return;
    const sign = a.dot(b) < 0 ? -1 : 1;
    a.addScaledVector(b, sign).normalize();
    frontNormals.setXYZ(id, a.x, a.y, a.z);
    backNormals.setXYZ(ring, a.x * sign, a.y * sign, a.z * sign);
  });
  frontNormals.needsUpdate = backNormals.needsUpdate = true;
}

function poseBrows(rig, face, orientation, width) {
  const normal = orientation?.z || AXIS_Z;
  const lift = normal.clone().multiplyScalar(width * 0.003);
  BROWS.forEach(([upper, lower], side) => {
    const vertices = [...upper, ...lower].map(index => face[index]?.clone().add(lift) || null);
    const authored = rig.authoredBrows?.[side];
    if (authored && width > 0 && vertices.every(Boolean)) {
      const top = new THREE.CatmullRomCurve3(vertices.slice(0, 5));
      const bottom = new THREE.CatmullRomCurve3(vertices.slice(5));
      const samples = authored.levels.map(level => {
        const a = top.getPoint(level), b = bottom.getPoint(level);
        const across = a.clone().sub(b).multiplyScalar((.81+.09*Math.sin(Math.PI*level)) / width);
        return {center: b.lerp(a, 0.58), across, axis: normal};
      });
      if (authored.sync(samples, width)) return;
    } else {
      authored?.sync([], 0);
    }
    setSurface(rig.brows[side], vertices, BROW_STRIP);
  });
}

// Orient the aperture by its observed corners and compare upper/lower lines in that plane.
export function sampleFaceOpening(contour, opposite, up, count = EXPRESSION_COLUMNS) {
  if (contour.some(point => !point)) return null;
  const a = contour[0], b = contour[opposite];
  const horizontal = b.clone().sub(a);
  const width = horizontal.length();
  if (width < 0.00001) return null;
  horizontal.multiplyScalar(1 / width);
  const vertical = up.clone().addScaledVector(horizontal, -up.dot(horizontal)).normalize();
  if (vertical.lengthSq() < 0.5) return null;
  const normal = horizontal.clone().cross(vertical).normalize();
  const center = midpoint(a, b);
  const top = new THREE.CatmullRomCurve3(contour.slice(0, opposite + 1));
  const bottom = new THREE.CatmullRomCurve3([a, ...contour.slice(opposite + 1).reverse(), b]);
  const columns = Array.from({length: count}, (_, index) => {
    const t = index / (count - 1);
    const upper = top.getPoint(t), lower = bottom.getPoint(t);
    const height = upper.clone().sub(lower).dot(vertical);
    const open = height > width * MIN_RELATIVE_OPENING;
    if (!open) {
      upper.lerp(lower, 0.5);
      lower.copy(upper);
    }
    return {upper, lower, height: open ? height : 0, taper: Math.sin(Math.PI * t)};
  });
  const aperture = Math.max(...columns.map(column => column.height)) / width;
  return {columns, width, aperture, center, normal, horizontal, vertical};
}

export function irisProjection(opening, center, rim) {
  if (!center || rim.filter(Boolean).length < 3) return null;
  const radii = rim.filter(Boolean).map(point => point.distanceTo(center));
  const radius = radii.reduce((sum, value) => sum + value, 0) / radii.length;
  if (radius < 0.00001) return null;
  const delta = center.clone().sub(opening.center);
  return [delta.dot(opening.horizontal) / opening.width, delta.dot(opening.vertical) / opening.width,
    THREE.MathUtils.clamp(radius / opening.width, .10, .235)];
}

function openingPatch(patch, opening, rows, offset, bulge, globe=false) {
  const {columns, center, horizontal, vertical, normal, width} = opening;
  const uv = patch.object.geometry.attributes.uv;
  const vertices = [];
  // A closed column must collapse throughout its depth as well as in the face plane.
  const relief = columns.map(column => THREE.MathUtils.smoothstep(column.height / width, 0, .05) * column.taper);
  for (let row = 0; row < rows; row++) {
    const t = row / (rows - 1);
    const curvature = bulge * Math.sin(Math.PI * t);
    for (let index = 0; index < columns.length; index++) {
      const column = columns[index];
      const point = column.lower.clone().lerp(column.upper, t);
      if (uv) {
        const delta = point.clone().sub(center);
        uv.setXY(vertices.length, delta.dot(horizontal) / width, delta.dot(vertical) / width);
      }
      const depth=globe ? globeDepth(opening,point) : 0;
      vertices.push(point.addScaledVector(normal, depth + width * (offset + relief[index] * curvature)));
    }
  }
  if (uv) uv.needsUpdate = true;
  setSurface(patch.object, vertices, patch.triangles);
}

function poseLid(lid, opening, upper) {
  const {columns, normal, vertical, width} = opening;
  const vertices = [];
  for (let row = 0; row < LID_ROWS; row++) {
    const t = row / (LID_ROWS - 1);
    for (const column of columns) {
      const point = (upper ? column.upper : column.lower).clone();
      const flare = column.taper ** 0.55;
      point.addScaledVector(vertical, (upper ? 1 : -1) * width * (upper ? .047 : .033) * t * flare);
      const depth=globeDepth(opening,point)*(1-t);
      vertices.push(point.addScaledVector(normal, depth + width * ((1 - t) * .023 - .0015) * flare));
    }
  }
  setSurface(lid.object, vertices, lid.triangles);
}

function poseTeeth(patch, mouth, tissue, headWidth, lower) {
  if (!mouth || !headWidth) {
    patch.object.visible = false;
    return;
  }
  const {columns, normal, width, vertical} = mouth;
  const arcs=columns.map(column=>dentalArc(mouth,column,tissue,headWidth,lower));
  const vertices=patch.positions.map(({u,row,flank})=>{
    const slot=u*(columns.length-1), a=Math.floor(slot), b=Math.ceil(slot), t=slot-a;
    if (!arcs[a] || !arcs[b]) return null;
    const lo=THREE.MathUtils.lerp(arcs[a].lo,arcs[b].lo,t), hi=THREE.MathUtils.lerp(arcs[a].hi,arcs[b].hi,t);
    const bottom=columns[a].lower.clone().lerp(columns[b].lower,t);
    const top=columns[a].upper.clone().lerp(columns[b].upper,t);
    const aperture=top.clone().sub(bottom).dot(vertical);
    if (aperture<1e-7) return null;
    const base=bottom.clone().sub(mouth.center).dot(vertical);
    const round=(hi-lo)*.18*flank**2;
    const edge=lower ? row===0 ? -round : 0 : row===2 ? round : 0;
    const rise=THREE.MathUtils.lerp(hi,lo,row*.5)+edge;
    const bulge=.012*Math.sin(row*Math.PI/2)+.010*(1-flank**2);
    return bottom.lerp(top,THREE.MathUtils.clamp((rise-base)/aperture,0,1))
      .addScaledVector(normal,width*((lower ? -.065 : -.048)+bulge));
  });
  setSurface(patch.object, vertices, patch.triangles);
}

export function poseFace(rig, points, showIris, tiedHair=false, capture=null) {
  let face = points.slice(FACE, HAND_OFFSETS[0]);
  const forehead = face[10];
  const chin = face[152];
  const contourLeft = face[454];
  const contourRight = face[234];
  const head = midpoint(forehead, chin);
  const width = contourLeft && contourRight ? contourLeft.distanceTo(contourRight) : 0;
  const height = forehead && chin ? forehead.distanceTo(chin) : 0;
  const orientation = axisFrame(face[263], face[33], forehead && (face[2] || chin) && forehead.clone().sub(face[2] || chin));
  const temples = midpoint(contourLeft, contourRight);
  const skullBase = orientation && temples?.clone().addScaledVector(orientation.y, -height * .085)
    .addScaledVector(orientation.z, -width * .145);
  const envelope=orientation && head && width && height
    ? headEnvelope(face,orientation,width,height,[points[7],points[8]]) : null;
  const neckAttachment=envelope?.skullBase.clone().addScaledVector(orientation.y,envelope.height*.045)
    .addScaledVector(orientation.z,-width*.055);
  const size = {chin, width, height, skullBase:envelope?.skullBase || skullBase,orientation,neckAttachment};
  if (!rig.face.visible) return size;
  const tissue=facialTissue(face,orientation,width,capture?.face_expression);
  face=tissue.face;
  setSurface(rig.faceSurface, face, FACE_TRIANGLES);
  if (rig.faceRefinement) rig.faceRefinement.surface.visible = false;
  if (head && width && height && orientation) {
    const rotation = new THREE.Quaternion().setFromRotationMatrix(
      identityMatrix.makeBasis(orientation.x, orientation.y, orientation.z));
    // The landmark oval can sit off-centre relative to the observed temples
    // after a turn. Anchor the cranium and both ears to the same sagittal plane.
    const {scalpCenter,radii,ears}=envelope;
    setSurface(rig.faceBack.surface, fitCranium(rig.faceBack, face, orientation, scalpCenter, radii), rig.faceBack.triangles);
    smoothFaceSeam(rig.faceSurface, rig.faceBack.surface, face);
    const hairCenter=tiedHair ? scalpCenter.clone().addScaledVector(orientation.y,.035*envelope.height)
      .addScaledVector(orientation.z,-.020*width) : scalpCenter;
    ellipsoid(rig.scalp, hairCenter, radii.x*(tiedHair ? .995 : 1), radii.y*(tiedHair ? .974 : 1),
      radii.z*(tiedHair ? 1.025 : 1), rotation);
    if(tiedHair) ellipsoid(rig.bun,scalpCenter.clone().addScaledVector(orientation.z,-radii.z*.94)
      .addScaledVector(orientation.y,radii.y*.30),width*.19,envelope.height*.155,width*.14,rotation);
    else rig.bun.visible=false;
    ears.forEach((lobe, side) => {
      const sign = side === 0 ? 1 : -1;
      const outward = orientation.x.clone().multiplyScalar(sign).addScaledVector(orientation.z, .19).normalize();
      const earUp=orientation.y.clone().addScaledVector(orientation.z,-.14).normalize();
      const horizontal = earUp.clone().cross(outward).normalize();
      const earRotation = new THREE.Quaternion().setFromRotationMatrix(identityMatrix.makeBasis(horizontal,outward.clone().cross(horizontal),outward));
      const fixedHeight=envelope.height;
      ellipsoid(rig.ears[side][0], lobe, width * .123, fixedHeight * .139, width * .079, earRotation);
      ellipsoid(rig.ears[side][1], lobe.clone().addScaledVector(outward, width * .027),
        width * .054, fixedHeight * .08, width * .023, earRotation);
    });
  } else {
    rig.faceBack.surface.visible = false;
    rig.scalp.visible = rig.bun.visible = false;
    for (const pair of rig.ears) for (const ear of pair) ear.visible = false;
  }
  const lips = sampleFaceOpening(INNER_LIP.map(index => face[index]), 10, orientation?.y || AXIS_Y);
  if (lips?.aperture > 0) openingPatch(rig.mouth, lips, MOUTH_ROWS, -.012, -.095);
  else rig.mouth.object.visible = false;
  poseTeeth(rig.teeth,lips,tissue,width,false);
  poseTeeth(rig.lowerTeeth,lips,tissue,width,true);
  poseBrows(rig, face, orientation, width);
  rig.eyes.forEach((eye, side) => poseEye(eye, face, side, showIris, orientation,capture));
  if (rig.refineFace && rig.faceRefinement && rig.faceSurface.visible) {
    rig.faceRefinement.update(face,setSurface);
    rig.faceSurface.visible = !rig.faceRefinement.surface.visible;
  }
  return size;
}

function poseEye(eye, face, side, showIris, orientation,capture) {
  const opening = sampleFaceOpening(EYELIDS[side].map(index => face[index]), 8, orientation?.y || AXIS_Y);
  eye.group.visible = Boolean(opening);
  if (!opening) return;
  const iris = side === 0 ? 473 : 468;
  const observed=irisProjection(opening, face[iris], face.slice(iris + 1, iris + 5));
  const {gaze,radius}=eyeSample(eye.sight,observed,capture?.timestamp_us,capture?.segment_id,showIris);
  opening.globeRadius=radius;
  eye.shade.gaze.set(...(gaze || [0, 0, 0]));
  eye.shade.setAperture(opening.aperture);
  poseLid(eye.upper, opening, true);
  poseLid(eye.lower, opening, false);
  if (opening.aperture <= 0) {
    eye.white.object.visible = false;
    return;
  }
  openingPatch(eye.white, opening, EYE_ROWS, .009, .012, true);
}

export function attachBlenderAnatomy(rig, parts, mountBlenderDeformer, digitParts) {
  const shirt = {lsaShoulders: {value: new THREE.Vector4(0, 0, 0, 0)}, lsaChestBasis: {value: new THREE.Matrix3()},
    lsaSocketLeft: {value: new THREE.Vector3()}, lsaSocketRight: {value: new THREE.Vector3()}};
  const torso = mountBlenderDeformer(parts.get('Torso'), rig.torso.surface, [0, 1], true, shirt);
  const neck = mountBlenderDeformer(parts.get('Neck'), rig.neck.surface, [0, 1]);
  const arms = rig.limbs.map(({spec, shape, sleeve}) => spec.arm ? {
    arm: mountBlenderDeformer(parts.get('Arm'), shape.surface, [0.38, 2]),
    sleeve: mountBlenderDeformer(parts.get('Sleeve'), sleeve.surface, [0, 0.63], false, shirt),
  } : null);
  for (const arm of arms) if (arm) arm.baseSleeve = arm.sleeve;
  rig.handModels.forEach((hand, side) => {
    const palm = parts.get('Palm');
    hand.contact = {width: {value: 0}, pads: {value: new Float32Array(5 * 3 * 4)}, closeup: {value: 0}, cup:{value:0}};
    hand.authoredPalm = mountBlenderDeformer(palm, hand.palm, [0, 1], side === 1, null, hand.contact);
    hand.digits.forEach((digit, index) => {
      const part = parts.get(digitParts[index]);
      digit.handFit = part?.userData.handFit;
      digit.authored = mountBlenderDeformer(part, digit.shape.surface, [-0.375, 3], side === 1, null, hand.contact);
    });
  });
  rig.blenderAnatomy = {torso, neck, arms, shirt, fitCollar:createCollarFit(torso,neck)};
  return [torso && 'Torso', neck && 'Neck',
    arms.some(side => side?.arm) && 'Arm', arms.some(side => side?.sleeve) && 'Sleeve',
    rig.handModels.every(hand => hand.authoredPalm) && 'Palm',
    ...digitParts.filter((_, index) => rig.handModels.every(hand => hand.digits[index].authored))].filter(Boolean);
}

function enclosedPalm(model, points, axes, normal) {
  const observed = mean([points[0], points[5], points[9], points[13], points[17]]);
  const anchored = axes && observed && points[1] && points[2];
  if (!anchored) {
    const depth = (axes?.width || 0) * 0.075;
    const front = points.map(point => point?.clone().addScaledVector(normal, depth) ?? null);
    const back = points.map(point => point?.clone().addScaledVector(normal, -depth) ?? null);
    setSurface(model.palm, [...front, ...back], PALM_SOLID);
    return;
  }
  const wrist = points[0];
  const t = axes.width * 0.433;
  const contour = [wrist.clone().addScaledVector(axes.across, t), points[1], points[2], points[5], points[9],
    points[13], points[17], wrist.clone().addScaledVector(axes.across, -t)];
  const loop = new THREE.CatmullRomCurve3(contour, true, 'centripetal');
  const verts = [];
  for (const [spread, thickness] of [[0, 0.134], [0.73, 0.118], [1, 0.008], [0.83, -0.071], [0, -0.105]]) {
    for (let i = 0; i < PALM_SIDES; i++) {
      const point = loop.getPoint(i / PALM_SIDES);
      const displaced = observed.clone().lerp(point, spread);
      const thumb = Math.max(0, displaced.clone().sub(observed).dot(axes.across) / axes.width);
      const thenar = thickness < 0 ? 1 + 0.47 * thumb : 1;
      verts.push(displaced.addScaledVector(normal, thickness * axes.width * thenar));
    }
  }
  setSurface(model.palm, verts, PALM_ROUNDED);
}

function collarNormals(part) {
  const seams = [];
  for (let i = 0; i < part.uv.count; i++) {
    const fit = part.uv.getY(i);
    if (fit < .28) continue;
    const digit = Math.round(part.uv.getX(i) * 4);
    const x = part.template.getX(i), y = part.template.getY(i), z = part.template.getZ(i);
    // Gradient of the terminal ellipse in the digit's local cross-section.
    const nx = digit ? x - ((4 - digit) / 3 - .5) : .497 * (x - .70) - .868 * (y - .58);
    const nz = (digit ? z : z + .028) * 1.42;
    const length = Math.hypot(nx, nz) || 1;
    seams.push({offset: 3 * i, digit, x: nx / length, z: nz / length,
      weight: .96 * THREE.MathUtils.smoothstep(fit, .28, .88)});
  }
  return seams;
}

export function fitBlenderPalm(part, points, axes, normal, wristFrame, side, sockets, features = {}) {
  if (!axes || !points[13] || !sockets[0]) return part.sync([], 0);
  const wrist = points[0];
  const knuckles = [points[17], points[13], points[9], points[5]];
  const crown = mean(knuckles);
  const width = axes.width;
  const knuckleLine = points[5].clone().sub(points[17]).multiplyScalar(1 / width);
  const deviations = knuckles.map((joint, index) => joint.clone().sub(crown)
    .addScaledVector(knuckleLine, (0.5 - index / 3) * width));
  const handSign = side === 0 ? 1 : -1;
  const wristSign = wristFrame?.axis.dot(normal) < 0 ? -1 : 1;
  function orientation(across, axis) {
    return new THREE.Quaternion().setFromRotationMatrix(new THREE.Matrix4()
      .makeBasis(across, axis.clone().cross(across), axis));
  }
  const palmRotation = orientation(axes.across, normal);
  const cuffRotation = wristFrame && orientation(wristFrame.across.clone().multiplyScalar(wristSign * handSign),
    wristFrame.axis.clone().multiplyScalar(wristSign));
  const thumb = sockets[0];
  // The first ray carries tissue all the way to the radial heel. Moving just
  // its short collar leaves the heel behind, folding the base into a notch.
  const thumbRest = wrist.clone().lerp(crown,.58/.94)
    .addScaledVector(axes.across.clone().lerp(knuckleLine,.58**2),.70*width)
    .addScaledVector(normal,-.028*width);
  const rayShift = points[1] && points[2] ? points[1].clone().lerp(points[2],.5).sub(thumbRest) : new THREE.Vector3();
  const firstWeb = points[2]?.clone().lerp(points[5], .55);
  const abduction = firstWeb ? THREE.MathUtils.smoothstep(points[2].distanceTo(points[5])/width,.37,.92) : 0;
  firstWeb?.addScaledVector(axes.along,-width*(.06+.12*abduction));
  const metacarpal = points[1] && points[2] && points[2].clone().sub(points[1]).multiplyScalar(1 / width);
  const mcX = metacarpal?.dot(axes.across), mcY = metacarpal?.dot(axes.along), mcZ = metacarpal?.dot(normal);
  const mcLengthSq = mcX * mcX + mcY * mcY;
  const cup = features.cup || 0, opposition = features.opposition || 0;
  const ulnar = sockets[4];
  // Reference breadth is sampled just proximal to the knuckles. The socket
  // centres remain fixed as the skin on the outside of each border moves.
  if (features.breadthRatio && !part.canonicalBreadth && part.template) {
    let lo = Infinity, hi = -Infinity;
    for (let v=0; v<part.template.count; v++) {
      if (Math.abs(part.template.getY(v)-.92)>.02) continue;
      const x=part.template.getX(v); lo=Math.min(lo,x); hi=Math.max(hi,x);
    }
    if (hi-lo>.7) part.canonicalBreadth=hi-lo;
  }
  const borderGain = features.breadthRatio && part.canonicalBreadth ?
    THREE.MathUtils.clamp((features.breadthRatio-part.canonicalBreadth)*.5,-.075,.095) : 0;
  const correction = new THREE.Vector3();
  const destination = new THREE.Vector3();
  const original = new THREE.Vector3();
  const samples = part.levels.map(level => {
    const center = wrist.clone().lerp(crown, Math.min(1, level / .94));
    if (wristFrame?.tangent && level>0 && level<.39) {
      const palmDirection=crown.clone().sub(wrist);
      const u=level/.39, length=palmDirection.length();
      center.addScaledVector(palmDirection.normalize().sub(wristFrame.tangent),
        -length*(level/.94)*(1-u)**2);
    }
    const across = axes.across.clone().lerp(knuckleLine, level * level);
    const axis = normal.clone();
    if (wristFrame && level < .34) {
      const fit = THREE.MathUtils.smoothstep(level, 0, 0.34);
      const rotation = cuffRotation.clone().slerp(palmRotation, fit);
      across.set(1, 0, 0).applyQuaternion(rotation).multiplyScalar(
        THREE.MathUtils.lerp((wristFrame.radii?.[0] ?? wristFrame.span*.035)/(width*(part.wristRadii?.[0] ?? .220)), 1, fit));
      axis.set(0, 0, 1).applyQuaternion(rotation).multiplyScalar(
        THREE.MathUtils.lerp((wristFrame.radii?.[1] ?? wristFrame.span*.026)/(width*(part.wristRadii?.[1] ?? .155)), 1, fit));
    }
    axis.multiplyScalar(1+((features.depth || 1)-1)*THREE.MathUtils.smoothstep(level,.08,.44));
    const drape = THREE.MathUtils.smoothstep(level, .32, .90);
    const crownFit = THREE.MathUtils.smoothstep(level, .84, 1);
    const thumbBand = THREE.MathUtils.smoothstep(level, .18, .46)
      * (1 - THREE.MathUtils.smoothstep(level, .67, .81));
    const webBand = firstWeb && THREE.MathUtils.smoothstep(level, .54, .735)
      * (1 - THREE.MathUtils.smoothstep(level, .735, .94));
    const radialHeel = THREE.MathUtils.smoothstep(level,.015,.43)
      * (1-THREE.MathUtils.smoothstep(level,.59,.95));
    const warp = level > .015 ? (x, z, vertex) => {
      const slot = THREE.MathUtils.clamp((x + 0.5) * 3, 0, 3);
      const i = Math.min(2, Math.floor(slot));
      const u = THREE.MathUtils.smoothstep(slot - i, .14, .86);
      correction.lerpVectors(deviations[i], deviations[i + 1], u).multiplyScalar(drape);
      const branch = part.uv ? Math.round(part.uv.getX(vertex) * 4) : null;
      const influence = part.uv?.getY(vertex) ?? 0;
      const freeSkin = 1-influence;
      features.palmWarp?.(correction, x, level, z, freeSkin, width, axes.across, axes.along, normal, part, vertex);
      // A broad skinning weight shared by the dorsal web, thenar eminence
      // and heel. The exact socket transform takes over at the terminal ring.
      const radialWeight = radialHeel*THREE.MathUtils.smoothstep(x,-.08,.53);
      correction.addScaledVector(rayShift,radialWeight);
      if (borderGain) correction.addScaledVector(axes.across, width*borderGain*Math.sign(x)*
        THREE.MathUtils.smoothstep(Math.abs(x),.27,.56)*drape*freeSkin);
      // The mobile fourth and fifth rays wrap around the stable central palm.
      const ulnarBand = THREE.MathUtils.smoothstep(-x,.24,.55)*drape*freeSkin;
      correction.addScaledVector(normal, -width*.060*cup*ulnarBand);
      const margin = THREE.MathUtils.smoothstep(-x,.32,.60)*THREE.MathUtils.smoothstep(level,.49,.91);
      if (ulnar && margin) {
        destination.copy(ulnar.center).addScaledVector(ulnar.tangent,(level-1)*(axes.reference ?? width))
          .addScaledVector(ulnar.across,(x+.5)*width*handSign).addScaledVector(ulnar.axis,z*width)
          .sub(center).addScaledVector(across,-x*width).addScaledVector(axis,-z*width).sub(correction)
          .clampLength(0,.22*width);
        correction.addScaledVector(destination,.74*margin);
      }
      if (z < 0 && freeSkin && (cup || opposition)) {
        const crease = level-(.71+.31*x-.28*x*x);
        const groove = Math.exp(-crease*crease/.0011)*Math.max(0,1-2*x*x);
        correction.addScaledVector(normal,width*freeSkin*(.018*cup+.011*opposition)*groove);
      }
      if (z>0 && x>.10 && level>.39 && level<.93) {
        // The first dorsal interosseous fills the interval between rays I/II
        // in adduction; in abduction its web stretches towards a thin saddle.
        const belly=Math.exp(-(((x-.37)/.19)**2+((level-.68)/.20)**2));
        correction.addScaledVector(normal,width*freeSkin*belly*(.032+.039*opposition-.029*abduction)
          *THREE.MathUtils.smoothstep(z,0,.13));
      }
      const thumbFit = branch === null ? thumbBand * THREE.MathUtils.smoothstep(x, .35, .65) : branch === 0 && influence;
      const fingerFit = branch === null ? crownFit : branch > 0 && influence;
      const webFit = webBand && webBand * THREE.MathUtils.smoothstep(x, .37, .55);
      const thenar = mcLengthSq > .002 && z < -.015 && level < .90 && x > -.18;
      if (fingerFit || thumbFit || webFit || thenar) {
        original.copy(center).addScaledVector(across, x * width).addScaledVector(axis, z * width);
        if (thenar) {
          // A thumb held across the palm carries the thenar eminence with it.
          // The wider pad buries the root of the metacarpal on the volar side.
          destination.copy(original).add(correction).sub(points[1]).multiplyScalar(1 / width);
          const rx = destination.dot(axes.across), ry = destination.dot(axes.along);
          const t = THREE.MathUtils.clamp((rx * mcX + ry * mcY) / mcLengthSq, 0, .58);
          const belly = Math.exp(-((rx - t * mcX) ** 2 + (ry - t * mcY) ** 2) / .045);
          const pad = THREE.MathUtils.clamp(destination.dot(normal) - t * mcZ + .085, 0, .29);
          const extent = THREE.MathUtils.smoothstep(x, -.18, -.025)*(1-THREE.MathUtils.smoothstep(level, .74, .90));
          const flesh = belly * extent * THREE.MathUtils.smoothstep(-z, .015, .11);
          correction.addScaledVector(normal,-width*flesh*(pad+.023*opposition))
            .addScaledVector(axes.across,-width*flesh*.035*opposition);
        }
        if (webFit) {
          // A keypoint near the opposite side of a closing palm can move much
          // farther than the skin web. Limit the tissue pull in palm widths.
          destination.copy(firstWeb).addScaledVector(across, (x - .55) * width)
            .addScaledVector(axis, .72 * z * width).sub(original).sub(correction).clampLength(0, .16*width);
          correction.addScaledVector(destination, (.58+.16*abduction)*webFit);
        }
        if (fingerFit) {
          const lobe = branch === null ? Math.round(slot) : 4 - branch;
          const socket = sockets[4 - lobe];
          if (socket) {
            destination.copy(socket.center)
              .addScaledVector(socket.across, (x - (lobe / 3 - .5)) * width * handSign)
              .addScaledVector(socket.axis, z * width)
              .addScaledVector(socket.tangent, (level - 1) * (axes.reference ?? width)).sub(original);
            correction.lerp(destination, fingerFit);
          }
        } else if (thumbFit) {
          // The radial branch ends on a tilted oval inside the thumb metacarpal.
          const dx = x - .70, dy = level - .58;
          destination.copy(thumb.center)
            .addScaledVector(thumb.tangent, (.868 * dx + .497 * dy) * width)
            .addScaledVector(thumb.across, (.497 * dx - .868 * dy) * width * handSign)
            .addScaledVector(thumb.axis, (z + .028) * width).sub(original);
          correction.lerp(destination, thumbFit);
        }
      }
      return correction;
    } : null;
    return {center, across, axis, warp};
  });
  const seams = part.uv && (part.seams ??= collarNormals(part));
  const smoothWrist=wristNormals(part,wristFrame,false);
  const smoothSeams = seams && (normals => {
    smoothWrist?.(normals);
    for (const {offset, digit, x, z, weight} of seams) {
      const section = sockets[digit];
      if (!section) continue;
      destination.copy(section.across).multiplyScalar(x * handSign).addScaledVector(section.axis, z);
      correction.fromArray(normals, offset).lerp(destination, weight).normalize().toArray(normals, offset);
    }
  });
  const joined = sockets.reduce((mask,socket,i)=>socket ? mask | (1<<i) : mask,0);
  return part.sync(samples, width, Boolean(wristFrame), smoothSeams, joined);
}

// Keep phalanx shafts straight. Only the tissue near a measured joint rolls around
// its angle bisector. An unavailable joint invalidates both adjacent shafts.
export function fingerFrames(track, levels, dorsal, digitIndex = null) {
  const edges = track.slice(1).map((point, i) => {
    if (!point || !track[i]) return null;
    const vector = point.clone().sub(track[i]);
    const length = vector.length();
    return length > 1e-6 ? {length, unit: vector.divideScalar(length)} : null;
  });
  const hinges = track.map((_, i) => {
    const left = edges[i - 1]?.unit, right = edges[i]?.unit;
    if (!left || !right) return left || right;
    const bisector = left.clone().add(right);
    return bisector.lengthSq() > 1e-6 ? bisector.normalize() : right;
  });
  let previous = null;
  const rotate = new THREE.Quaternion();
  return levels.map(level => {
    const t = 1 + (level < 0 ? level / .375 : level);
    let i = Math.min(3, Math.floor(t));
    if (!edges[i] && i > 0 && t === i) i--;
    const edge = edges[i];
    if (!edge) { previous = null; return null; }
    const u = t - i;
    const center = track[i].clone().lerp(track[i + 1], u);
    const tangent = edge.unit.clone();
    const atStart = u < .5;
    const hingeIndex = atStart ? i : i+1;
    const reach = digitIndex === null ? .28 : [.31,.30,.29,.28,.265][digitIndex] *
      (hingeIndex === 3 ? .86 : 1);
    const s = (atStart ? u : 1 - u) / reach;
    if (s < 1) {
      const turn = hinges[atStart ? i : i + 1].clone().sub(edge.unit);
      center.addScaledVector(turn, (atStart ? 1 : -1) * edge.length * reach * s * (1 - s) ** 2);
      tangent.addScaledVector(turn, (1 - s) * (1 - 3 * s)).normalize();
    }
    const axis = previous ? previous.axis.clone().applyQuaternion(
      rotate.setFromUnitVectors(previous.tangent, tangent)) : dorsal.clone();
    axis.addScaledVector(tangent, -axis.dot(tangent));
    if (axis.lengthSq() < 1e-8) {
      axis.copy(Math.abs(tangent.y) < .9 ? AXIS_Y : AXIS_Z).cross(tangent);
    }
    axis.normalize();
    previous = {center, tangent, axis, across: tangent.clone().cross(axis).normalize()};
    return previous;
  });
}

// The 21 landmarks do not measure axial roll. Use the hand's radial side as
// a neutral thumb frame and the measured MCP/IP flexion planes when available.
export function thumbDorsal(track, axes, dorsal, side) {
  const [base, cmc, mcp, ip, tip] = track;
  if (!axes || !cmc || !mcp) return dorsal;
  const metacarpal = mcp.clone().sub(cmc).normalize();
  if (metacarpal.lengthSq() < .5) return dorsal;
  // Carry a rest frame through the minimal swing. Crossing the palm normal
  // in opposition must not swap the thumbnail and the volar pad.
  const forward=axes.along ?? dorsal.clone().cross(axes.across).multiplyScalar(side===0 ? 1 : -1).normalize();
  const reference=dorsal.clone().multiplyScalar(.51).addScaledVector(axes.across,.86).normalize()
    .applyQuaternion(new THREE.Quaternion().setFromUnitVectors(forward,metacarpal));
  const oriented = reference.clone();
  const rotation = new THREE.Quaternion();
  function flexion(shaft, next, weight) {
    const bend = next.clone().addScaledVector(shaft, -next.dot(shaft)).negate();
    const strength = bend.length();
    if (strength < .08) return;
    bend.multiplyScalar(1 / strength).applyQuaternion(rotation.setFromUnitVectors(shaft, metacarpal));
    // Small out-of-plane movements and extension should not turn the nail over.
    const agreement = THREE.MathUtils.smoothstep(bend.dot(reference), -.24, .36);
    oriented.addScaledVector(bend, weight * strength * agreement);
  }
  if (ip && ip.distanceToSquared(mcp) > 1e-12) {
    const proximal = ip.clone().sub(mcp).normalize();
    flexion(metacarpal, proximal, 1.45);
    if (tip && tip.distanceToSquared(ip) > 1e-12) flexion(proximal, tip.clone().sub(ip).normalize(), 2.25);
  }
  if (base && cmc.distanceToSquared(base) > 1e-12) {
    oriented.applyQuaternion(rotation.setFromUnitVectors(metacarpal, cmc.clone().sub(base).normalize()));
  }
  return oriented.normalize();
}

// The dorsal surface follows the extension side of the joint. Recover that
// plane from the PIP/DIP when flexion makes it observable. Return the axis in
// the first track segment's frame, before fingerFrames transports it distally.
export function longFingerDorsal(track, dorsal) {
  const [base, root, pip, dip, tip] = track;
  if (!base || !root || !pip || !dip) return dorsal;
  const first = root.clone().sub(base), proximal = pip.clone().sub(root);
  const middle = dip.clone().sub(pip);
  if (Math.min(first.lengthSq(),proximal.lengthSq(),middle.lengthSq()) < 1e-12) return dorsal;
  first.normalize(); proximal.normalize(); middle.normalize();
  const turn = new THREE.Quaternion().setFromUnitVectors(first,proximal);
  const prior = dorsal.clone().addScaledVector(first,-dorsal.dot(first)).normalize().applyQuaternion(turn);
  const evidence = new THREE.Vector3();
  function addBend(from,to,weight) {
    const perpendicular = from.clone().multiplyScalar(to.dot(from)).sub(to);
    const sine = perpendicular.length();
    if (sine < .12) return;
    perpendicular.divideScalar(sine).applyQuaternion(new THREE.Quaternion().setFromUnitVectors(from,proximal));
    const agreement = THREE.MathUtils.smoothstep(prior.dot(perpendicular),.10,.68);
    evidence.addScaledVector(perpendicular,weight*agreement*THREE.MathUtils.smoothstep(sine,.12,.76));
  }
  addBend(proximal,middle,.80);
  if (tip && tip.distanceToSquared(dip)>1e-12) addBend(middle,tip.clone().sub(dip).normalize(),.36);
  if (!evidence.lengthSq()) return dorsal;
  return prior.add(evidence).normalize().applyQuaternion(turn.invert());
}

export function fitDigitRoot(samples, levels, digit, joined, socket = digit === 0 ? .50 : .125) {
  if (!joined) return;
  for (let i = 0; i < levels.length && levels[i] < socket; i++) samples[i] = null;
}

export function connectedDigit(points) {
  // Distal points remain valid for inspection after a gap. Rendering flesh
  // or a nail there would leave a disconnected island of skin.
  const gap = points.indexOf(null);
  return gap < 0 ? points : points.map((point, index) => index < gap ? point : null);
}

function poseHand(model, points, side) {
  const hand = points.slice(HAND_OFFSETS[side], HAND_OFFSETS[side] + 21);
  const axes = palmAxes(hand);
  if (axes && model.motion?.width) axes.width = model.motion.width;
  const features = palmPoseFeatures(hand, axes, model.motion);
  if (model.contact?.cup) model.contact.cup.value = features.cup;
  // With fingers pointing away, a right hand seen from its dorsal side has
  // the thumb on the left. The radial × distal cross product faces the palm.
  const normal = axes?.normal.clone().multiplyScalar(side === 0 ? 1 : -1) || AXIS_Z;
  if (model.contact) model.contact.width.value = axes?.width || 0;
  const sockets = [];
  const surfaces = [];
  model.digits.forEach((digit, digitIndex) => {
    const points = connectedDigit(digit.chain.map(index => hand[index] ?? null));
    const sample = points.findIndex((point, i) => i > 0 && point && points[i - 1]);
    const width = axes?.width || (sample > 0 ? 2.0 * points[sample].distanceTo(points[sample - 1]) : 0);
    const baseRadius = width * (digit.handFit?.rootRadius ?? (digit.authored ? DIGIT_BASE : FALLBACK_RADII)[digitIndex]);
    if (model.contact) {
      // One soft occluder inside each observed phalanx. The facing normal
      // prevents a folded finger from casting a stain through the back of the hand.
      const pads = model.contact.pads.value;
      for (let k = 0; k < 3; k++) {
        const a = points[k], b = points[k+1], offset = 4*(3*digitIndex+k);
        pads[offset+3] = 0;
        if (!a || !b) continue;
        const t = k === 2 ? .69 : .52;
        pads[offset] = a.x+(b.x-a.x)*t;
        pads[offset+1] = a.y+(b.y-a.y)*t;
        pads[offset+2] = a.z+(b.z-a.z)*t;
        pads[offset+3] = baseRadius * (1-.12*k);
      }
    }
    const wrist = hand[0];
    const root = points[0];
    let base = null;
    if (root && points[1] && wrist) base = root.clone().lerp(wrist, digitIndex === 0 ? .58 : .22);
    const track = [base, ...points];
    const dorsal = digitIndex === 0 ? thumbDorsal(track, axes, normal, side) : longFingerDorsal(track, normal);
    const levels = digit.authored?.levels || FALLBACK_FRAME_LEVELS;
    const skinFrames = fingerFrames(track, levels, dorsal, digitIndex);
    const socketLevel = digit.handFit?.socketLevel ?? (digitIndex === 0 ? .50 : .125);
    digitTissue(skinFrames, levels, track, digitIndex, width, model.motion, model.appearance?.[digitIndex], socketLevel, digit.handFit?.sections);
    if (model.contact?.flexion && skinFrames.flexion) model.contact.flexion.value.set(skinFrames.flexion, 3*digitIndex);
    // Both meshes use the same moving cross-section in their overlap.
    sockets[digitIndex] = skinFrames[levels.indexOf(socketLevel)];
    surfaces.push({digit, levels, skinFrames, width, baseRadius});
    const [prior, tip] = points.slice(-2);
    if (prior && tip && axes) {
      const nailBed = skinFrames[levels.indexOf(2.625)];
      if (nailBed) {
        const length = prior.distanceTo(tip);
        const sizing = digit.handFit;
        const setback = Math.min(.10*length, .020*width);
        const reach = sizing ? THREE.MathUtils.clamp(sizing.nailToTip*width-setback, .42*length, .73*length) : 0;
        const shift = sizing ? THREE.MathUtils.clamp(.375*length-setback-reach/2, -.075*length, .075*length) : 0;
        const height = sizing ? width*sizing.bedHeight-.018*baseRadius : baseRadius*.645;
        const center = nailBed.center.clone().addScaledVector(nailBed.axis, height).addScaledVector(nailBed.tangent, shift);
        const rotation = new THREE.Quaternion().setFromRotationMatrix(
          identityMatrix.makeBasis(nailBed.across.clone().normalize(), nailBed.tangent, nailBed.axis.clone().normalize()));
        const [plateWidth, plateLength] = NAIL_FIT[digitIndex];
        ellipsoid(digit.nail, center, (sizing ? width*sizing.nailRadius : baseRadius*plateWidth)*nailBed.across.length(),
          sizing ? reach/2 : length*plateLength, baseRadius * .25, rotation);
      } else digit.nail.visible = false;
    } else {
      digit.nail.visible = false;
    }
  });
  const sculptedPalm = model.authoredPalm && fitBlenderPalm(model.authoredPalm, hand, axes, normal, model.wristFrame, side, sockets, features);
  if (!sculptedPalm) enclosedPalm(model, hand, axes, normal);
  surfaces.forEach(({digit, levels, skinFrames, width, baseRadius}, index) => {
    fitDigitRoot(skinFrames, levels, index, sculptedPalm && model.authoredPalm.uv && digit.authored && sockets[index], digit.handFit?.socketLevel);
    if (digit.authored?.sync(skinFrames, width)) return;
    const vertices = [];
    for (const t of FALLBACK_DIGIT_LEVELS) {
      const frame = skinFrames[levels.indexOf(t)];
      const radius = profileAt(t, DIGIT_PROFILE) * baseRadius;
      for (let j = 0; j < digit.shape.sides; j++) {
        const angle = j * 2 * Math.PI / digit.shape.sides;
        vertices.push(frame && radius ? frame.center.clone().addScaledVector(frame.across, Math.sin(angle) * radius)
          .addScaledVector(frame.axis, Math.cos(angle) * radius * .78) : null);
      }
    }
    setSurface(digit.shape.surface, vertices, digit.shape.triangles);
  });
}

const BROW_STRIP = Array.from({length: 4}, (_, i) => [[i, i + 1, i + 5], [i + 1, i + 6, i + 5]]).flat();
const DIGIT_BASE = [0.129, 0.100, 0.104, 0.094, 0.082];
const FALLBACK_RADII = [.160, .132, .131, .123, .108];
const NAIL_FIT = [[.71,.30], [.655,.29], [.675,.31], [.65,.30], [.60,.275]];
// Shared stations for the lightweight mesh, including the nail bed and the five socket fits.
const FALLBACK_DIGIT_LEVELS = [0, .125, .25, .4375, .5, .75, .875, 1, 1.25, 1.5, 1.75, 2, 2.25,
  2.5, 2.625, 2.75, 2.8125, 2.9375, 3];
const FALLBACK_FRAME_LEVELS = [-.375, -.1875, ...FALLBACK_DIGIT_LEVELS];
const DIGIT_PROFILE = [[0, 1.08], [0.30, 1.04], [0.77, 0.83], [1, 0.92], [1.26, 0.79],
  [1.73, 0.71], [2, 0.76], [2.40, 0.67], [2.77, 0.61], [2.91, 0.46], [3, 0.06]];
const PALM_SOLID = [...PALM_TRIANGLES, ...PALM_TRIANGLES.map(triple => triple.map(index => index + 21).reverse()),
  ...[[0, 1], [1, 2], [2, 5], [5, 9], [9, 13], [13, 17], [17, 0]].flatMap(([a, b]) =>
    [[a, b, a + 21], [a + 21, b, b + 21]])];
const PALM_SIDES = 32;
const PALM_ROUNDED = ringGrid(5, PALM_SIDES);

function markerTexture() {
  const size = 16;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const alpha = THREE.MathUtils.clamp((7.5 - Math.hypot(x - 7.5, y - 7.5)), 0, 1);
      data.set([255, 255, 255, Math.round(alpha * 255)], (y * size + x) * 4);
    }
  }
  const texture = new THREE.DataTexture(data, size, size);
  texture.needsUpdate = true;
  return texture;
}

function createOverlay(scene) {
  const pointsGeometry = new THREE.BufferGeometry();
  pointsGeometry.setAttribute('position', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  pointsGeometry.setAttribute('color', new THREE.BufferAttribute(new Float32Array(COUNT * 3), 3));
  const texture = markerTexture();
  const markers = new THREE.Points(pointsGeometry, new THREE.PointsMaterial({
    map: texture, transparent: true, alphaTest: 0.13, vertexColors: true, size: 4.0,
    sizeAttenuation: false, depthWrite: false,
  }));
  const edges = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    vertexColors: true, transparent: true, opacity: 0.53, depthWrite: false,
  }));
  const linkLines = new THREE.LineSegments(new THREE.BufferGeometry(), new THREE.LineBasicMaterial({
    color: ANATOMY.connection, transparent: true, opacity: 0.64, depthWrite: false, depthTest: false,
  }));
  const selected = new THREE.Mesh(new THREE.SphereGeometry(1, 13, 9),
    new THREE.MeshBasicMaterial({color: ANATOMY.connection, depthTest: false}));
  for (const object of [markers, edges, linkLines, selected]) {
    object.frustumCulled = false;
    object.visible = false;
    object.renderOrder = 3;
    scene.add(object);
  }
  return {markers, edges, linkLines, selected, texture};
}

function colorFor(index) {
  if (index < FACE) return ANATOMY.bodyPoint;
  if (index < FACE + 468) return ANATOMY.facePoint;
  if (index < HAND_OFFSETS[0]) return ANATOMY.eyePoint;
  return index < HAND_OFFSETS[1] ? ANATOMY.leftPoint : ANATOMY.rightPoint;
}

function visibleSlot(index, layers) {
  if (index < FACE) return layers.body;
  if (index < FACE + 468) return layers.face;
  if (index < HAND_OFFSETS[0]) return layers.face && layers.iris;
  const side = Number(index >= HAND_OFFSETS[1]);
  const site = index - HAND_OFFSETS[side];
  return layers[side === 0 ? 'left' : 'right'] && (layers.fingers || [0, 1, 5, 9, 13, 17].includes(site));
}

function lineData(object, edges, positions, colored = false) {
  const coords = [];
  const colors = [];
  for (const [a, b] of edges) {
    coords.push(...positions[a].toArray(), ...positions[b].toArray());
    if (colored) colors.push(...new THREE.Color(colorFor(a)).toArray(), ...new THREE.Color(colorFor(b)).toArray());
  }
  const geometry = object.geometry;
  let attr = geometry.getAttribute('position');
  if (!attr || attr.array.length < coords.length) {
    geometry.dispose();
    attr = new THREE.Float32BufferAttribute(new Float32Array(Math.max(6, coords.length)), 3);
    geometry.setAttribute('position', attr);
    if (colored) geometry.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(attr.array.length), 3));
  }
  attr.array.set(coords);
  attr.needsUpdate = true;
  if (colored) {
    geometry.attributes.color.array.set(colors);
    geometry.attributes.color.needsUpdate = true;
  }
  object.visible = Boolean(coords.length);
  geometry.setDrawRange(0, coords.length / 3);
}

function overlayFrame(overlay, positions, frame, topology, layers, selected, markerRadius) {
  const available = index => Boolean(positions[index] && visibleSlot(index, layers));
  const geometry = overlay.markers.geometry;
  const coords = geometry.attributes.position;
  const palette = geometry.attributes.color;
  const color = new THREE.Color();
  let count = 0;
  if (layers.points) {
    for (let i = 0; i < positions.length; i++) {
      if (!available(i)) continue;
      const p = positions[i];
      const tint = color.setHex(colorFor(i));
      coords.setXYZ(count, p.x, p.y, p.z + 0.001);
      palette.setXYZ(count++, tint.r, tint.g, tint.b);
    }
  }
  coords.needsUpdate = true;
  palette.needsUpdate = true;
  geometry.setDrawRange(0, count);
  overlay.markers.visible = count > 0;
  const supportedEdge = ([a, b]) => available(a) && available(b);
  const edgeGroups = ['pose', 'face', 'hand_left', 'hand_right', 'iris_left', 'iris_right'];
  const meshEdges = layers.mesh ? edgeGroups.flatMap(key => topology?.edges?.[key] || []).filter(supportedEdge) : [];
  lineData(overlay.edges, meshEdges, positions, true);
  const relations = [];
  if (layers.links) {
    const links = (frame?.relations || []).filter(edge => supportedEdge([edge.source, edge.target]));
    const selectedLinks = selected === null ? links : links.filter(edge => [edge.source, edge.target].includes(selected));
    const nearby = selectedLinks.sort((a, b) => (a.value ?? Infinity) - (b.value ?? Infinity));
    relations.push(...nearby.slice(0, 72).map(edge => [edge.source, edge.target]));
  }
  lineData(overlay.linkLines, relations, positions);
  ellipsoid(overlay.selected, positions[selected], markerRadius, markerRadius, markerRadius);
  if (overlay.selected.visible && !available(selected)) overlay.selected.visible = false;
}

function paintCanvasOverlay(canvas,camera,{markers,edges,linkLines}) {
  if (![markers,edges,linkLines].some(object=>object.visible)) return;
  const context = canvas.getContext('2d');
  const point = new THREE.Vector3(), end = new THREE.Vector3(), color = new THREE.Color();
  const project = (attr,index,out) => {
    out.fromBufferAttribute(attr,index).project(camera);
    out.x=(1+out.x)*canvas.width/2;
    out.y=(1-out.y)*canvas.height/2;
  };
  const tint = (attr,index,material) =>
    attr ? color.fromBufferAttribute(attr,index).getStyle() : material.color.getStyle();
  context.save();
  context.lineWidth=1;
  for (const line of [edges,linkLines]) {
    if (!line.visible) continue;
    const {position,color:palette}=line.geometry.attributes;
    if (!position) continue;
    context.globalAlpha=line.material.opacity;
    const count=Math.min(position.count,line.geometry.drawRange.count);
    for(let i=0;i<count;i+=2) {
      project(position,i,point);
      project(position,i+1,end);
      context.strokeStyle=tint(palette,i,line.material);
      context.beginPath();context.moveTo(point.x,point.y);context.lineTo(end.x,end.y);context.stroke();
    }
  }
  if (markers.visible) {
    const {position,color:palette}=markers.geometry.attributes;
    context.globalAlpha=.93;
    for(let i=0;i<markers.geometry.drawRange.count;i++) {
      project(position,i,point);
      context.fillStyle=tint(palette,i,markers.material);
      context.beginPath();context.arc(point.x,point.y,1.6,0,2*Math.PI);context.fill();
    }
  }
  context.restore();
}

function regionName(index) {
  if (index < FACE) return 'Cuerpo';
  if (index < FACE + 468) return 'Rostro';
  if (index < HAND_OFFSETS[0]) return index < FACE + 473 ? 'Iris derecho' : 'Iris izquierdo';
  return index < HAND_OFFSETS[1] ? 'Mano izquierda' : 'Mano derecha';
}

function disposeScene(scene, overlay) {
  const geometries = new Set();
  const materials = new Set();
  scene.traverse(node => {
    if (node.geometry) geometries.add(node.geometry);
    if (Array.isArray(node.material)) node.material.forEach(material => materials.add(material));
    else if (node.material) materials.add(node.material);
  });
  for (const geometry of geometries) geometry.dispose();
  for (const material of materials) material.dispose();
  overlay.texture.dispose();
}

export async function createModel3D(container, {takeSource = () => null, canonicalFace, renderNeutralFace = () => false} = {}) {
  const controls = createControls(container);
  let renderer, raster;
  let softwareGL = false;
  const renderPreference = new URLSearchParams(window.location.search).get('render');
  if (renderPreference !== 'cpu') {
    const webglCanvas = document.createElement('canvas');
    const options = {antialias:true,alpha:false,powerPreference:'high-performance'};
    try {
      const context = webglCanvas.getContext('webgl2',options);
      if (context) {
        const identity = context.getExtension('WEBGL_debug_renderer_info');
        const device = identity ? context.getParameter(identity.UNMASKED_RENDERER_WEBGL) || '' : '';
        if (/swiftshader/i.test(device) && renderPreference !== 'webgl') {
          // The existing rasterizer sustains playback when SwiftShader draws on the CPU.
          context.getExtension('WEBGL_lose_context')?.loseContext();
        } else {
          renderer = new THREE.WebGLRenderer({canvas:webglCanvas,context,...options});
          softwareGL = /swiftshader|llvmpipe|softpipe|software rasterizer/i.test(device);
        }
      }
    } catch (error) {
      console.warn('Se activó el renderizado por CPU.',error);
    }
  }
  if (!renderer) {
    const {createCanvasRenderer} = await import('./manus-estudio/avatar-raster.js');
    const fallback = document.createElement('canvas');
    raster = createCanvasRenderer(fallback);
    renderer = {domElement:fallback, setPixelRatio(){}, getPixelRatio:()=>1, setSize:raster.setSize, dispose(){}};
  }
  controls.root.dataset.renderer = raster ? 'cpu' : 'webgl2';
  const compact = window.matchMedia('(max-width: 700px), (pointer: coarse)').matches;
  const initialPixelRatio = Math.min(window.devicePixelRatio || 1, compact ? 1.25 : 1.75);
  controls.root.dataset.renderDevice = raster ? 'cpu' : softwareGL ? 'software-webgl2' : 'webgl2';
  renderer.setPixelRatio(initialPixelRatio);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  const canvas = renderer.domElement;
  canvas.className = 'model3d-canvas';
  canvas.tabIndex = 0;
  canvas.setAttribute('aria-label', 'Avatar 2.0. Flechas para girar, Mayús y flechas para desplazar, más y menos para acercar.');
  controls.stage.prepend(canvas);
  const scene = new THREE.Scene();
  const lighting = installStudioLighting(scene, renderer);
  const background = createAvatarBackground(!raster);
  if (raster) {
    background.canvas.className = 'model3d-background';
    background.canvas.setAttribute('aria-hidden','true');
    canvas.before(background.canvas);
  }
  const appearance = createAppearance(controls.toolbar);
  const {hands:handMesh, skin:skinTone, light:lightSelect} = appearance;
  const camera = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.001, 30);
  const rig = createRig(scene);
  const manusStatus=['pending','pending'];
  const overlay = createOverlay(scene);
  const anatomy = createAvatar2Anatomy(scene);
  const life = new AbortController();
  const listeners = {signal: life.signal};
  const {backdrop,backdropColor,backdropImage,backdropStatus} = appearance;
  backdrop.value = background.mode;
  backdropColor.value = background.color;
  let backdropRequest = 0;
  function backdropMessage(message=''){
    backdropStatus.textContent = message;
    backdropStatus.hidden = !message;
  }
  function syncBackdrop(){
    const mode = backdrop.value;
    backdropColor.parentElement.hidden = mode !== 'color';
    backdropImage.parentElement.hidden = mode !== 'image';
    backdropMessage(mode==='image' && !background.hasImage ? 'Elegí una imagen desde el dispositivo.' : '');
  }
  syncBackdrop();
  backdrop.addEventListener('change',()=>{
    syncBackdrop();
    if (background.select(backdrop.value)) render();
  },listeners);
  backdropColor.addEventListener('input',()=>{
    background.setColor(backdropColor.value);
    render();
  },listeners);
  backdropImage.addEventListener('change',async()=>{
    const [file] = backdropImage.files;
    if (!file) return;
    backdropImage.value = '';
    const request = ++backdropRequest;
    backdropMessage('Abriendo la imagen…');
    try {
      const image = await decodeAvatarBackground(file);
      if (life.signal.aborted || request!==backdropRequest) return;
      background.setImage(image);
      if (backdrop.value==='image') {
        background.select('image');
        backdropMessage('Imagen aplicada.');
        render();
      }
    } catch (error) {
      if (!life.signal.aborted && request===backdropRequest && backdrop.value==='image') backdropMessage(error.message);
    }
  },listeners);
  const wardrobe=bindAvatarWardrobe(rig,controls.root,appearance,{
    signal:life.signal,blenderDetails:()=>blenderDetails,
    render:()=>{if(frame)render();},draw,
  });
  lightSelect.addEventListener('change',()=>{lighting.setPreset(lightSelect.value);render();},listeners);
  handMesh.addEventListener('change',draw,listeners);
  skinTone.addEventListener('change',()=>{
    applyAvatarSkinTone(scene,Number(skinTone.value));
    for(const hand of rig.handModels)hand.manus?.setTone?.(Number(skinTone.value));
    draw();
  },listeners);
  let blender = null, eyePigment = null, browGrain = null, presentHands = null;
  let facePhotoStarted = false, facePhoto = null, headSkin = null;
  controls.root.dataset.faceSurface = 'procedural';
  function activateFacePhoto() {
    if (facePhotoStarted) return;
    facePhotoStarted = true;
    const detailed = !raster && !compact;
    loadFacePhoto(detailed).then(photo=>{
      if (!photo || life.signal.aborted) return;
      facePhoto = photo;
      installFacePhoto(rig.faceSurface,photo,detailed);
      headSkin = createSkinContinuation(photo.albedo,detailed);
      if (headSkin) {
        installCraniumSkin(rig.faceBack,headSkin,photo.uv,FACE_OVAL);
        if (blender) installBlenderHeadSkin(blender.ears,rig.blenderAnatomy?.neck,headSkin);
      }
      if (detailed) rig.faceRefinement = createFaceRefinement(rig.faceSurface,FACE_TRIANGLES,
        new Set([...INNER_LIP,...OUTER_LIP,...EYELIDS.flat()]),FACE_OVAL);
      controls.root.dataset.faceSurface = detailed && photo.relief ? 'photo-relief' : 'photo';
      draw();
    });
  }
  const target = new THREE.Vector3(0, 0.1, 0);
  const bbox = new THREE.Box3();
  let viewHeight = 0.85;
  let zoom = 1, yaw = 0, pitch = 0;
  let canvasWidth = 1, canvasHeight = 1;
  let frame = null, topology = null, selected = null, structure = null, localSpace=false, recording=null;
  let headAnchor = null, faceFit = null, handAnchor = null;
  let positions = Array(COUNT).fill(null);
  let framingPositions = positions;
  let takeBounds = null, takeScan = null;
  const takeSize = new THREE.Vector3();
  const takeCache = new WeakMap();
  const derivatives = createPoseDerivatives();
  const continuity = createHandContinuity();
  const neutralFace = canonicalFace && createNeutralFace(canonicalFace);
  const estimateFace = points => renderNeutralFace() && neutralFace?.(points);
  const headContinuity = createFaceContinuity(estimateFace);
  let headCapture = null;
  let headHeld = false;
  let headNeutral = false;
  const signingContact = createAvatarSigningContact();
  let handTracking = ['absent','absent'];
  let sourceReference = null, referenceProjection = null;
  let observations = positions;
  let renderQuality = 1, budgetFrames = 0, frameCost = 0, playbackLag = 1, lastUpdate = null;
  let presentationHz = raster || softwareGL ? 30 : 60;
  controls.root.dataset.presentationHz=String(presentationHz);
  let highDetailPlayback = false;
  appearance.quality.addEventListener('change',()=>{
    highDetailPlayback = appearance.quality.value==='detail';
    draw();
  },listeners);
  const displayQuality = () => !frame?.playbackOnly || highDetailPlayback ? 1
    : softwareGL ? Math.min(.62,renderQuality) : renderQuality;
  function syncResolution() {
    if (raster) return;
    const quality=displayQuality();
    const limit=softwareGL && frame?.playbackOnly ? .64 : quality<.39 ? .78 : quality<.64 ? .9 : 1;
    const ratio=initialPixelRatio*limit;
    if (Math.abs(ratio-renderer.getPixelRatio())>.01) renderer.setPixelRatio(ratio);
  }
  let sampleRun = null;
  let ready = false, blocked = false;
  const pointers = new Map();
  let moved = false;
  let cpuRevision = 0;
  const handView = () => ['left','right'].includes(controls.mode.value);
  function finishMeasurement() {
    const {intervals,wall,skipped} = sampleRun;
    intervals.sort((a,b)=>a-b);
    const p90 = intervals[Math.floor(.90*(intervals.length-1))];
    controls.performanceReport.textContent = intervals.length
      ? `${(wall/1000).toFixed(1)} s de reproducción · ${(1000*intervals.length/wall).toFixed(1)} actualizaciones/s · intervalo P90 ${p90.toFixed(1)} ms · ${skipped} cuadros de fuente omitidos`
      : 'Reproducí una secuencia para medirla.';
    controls.benchmark.textContent = 'Medir reproducción';
    sampleRun=null;
  }
  controls.benchmark.addEventListener('click',()=>{
    if (sampleRun) return finishMeasurement();
    controls.performanceReport.hidden=false;
    controls.performanceReport.textContent='Medición activa. Reproducí hasta dos minutos o detené la medición desde Capas.';
    controls.benchmark.textContent='Finalizar medición';
    sampleRun={intervals:[],wall:0,skipped:0,lastIndex:null};
  },listeners);

  function fitHeight(bounds) {
    return Math.max(.08, Math.max(bounds.y, bounds.x * canvasHeight / canvasWidth) * 1.24, bounds.z * 1.16);
  }

  function fit() {
    const avatar = controls.mode.value === 'avatar';
    const framing = avatar ? framingPositions : positions;
    const observed = framing.filter((point, index) => point && visibleSlot(index, controls.layers));
    if (avatar && takeBounds) {
      bbox.copy(takeBounds);
      takeBounds.getSize(takeSize);
    }
    else if (observed.length) bbox.setFromPoints(observed);
    else return;
    bbox.getCenter(target);
    const bounds = bbox.getSize(new THREE.Vector3());
    const ratio = canvasWidth / canvasHeight;
    viewHeight = fitHeight(bounds);
    if (handView()) {
      const reach = Math.max(...observed.map(point => point.distanceTo(target)));
      viewHeight = Math.max(.018,reach*2.30/Math.min(1,ratio));
      handAnchor = target.clone();
    }
    if (controls.mode.value === 'face') {
      target.y += bounds.y * 0.105;
      const face = positions.slice(FACE,HAND_OFFSETS[0]);
      const crown=face[10], chin=face[152], temple=face[454], otherTemple=face[234];
      const orientation=axisFrame(face[263],face[33],crown && (face[2] || chin) && crown.clone().sub(face[2] || chin));
      const width=temple && otherTemple ? temple.distanceTo(otherTemple) : 0;
      const height=crown && chin ? crown.distanceTo(chin) : 0;
      faceFit={height:Math.max(.08,bounds.y*1.24,bounds.z*1.16)*1.13,width:bounds.x*1.40};
      if (orientation && width && height) {
        const {scalpCenter,radii}=headEnvelope(face,orientation,width,height);
        target.addScaledVector(orientation.z,scalpCenter.sub(target).dot(orientation.z)+.04*width);
        // Reserve room for the temples, the full occiput and tied hair as the camera orbits.
        const reach=Math.max(1.19*radii.x,1.06*radii.z,.96*radii.z+.20*width);
        faceFit.width=Math.max(faceFit.width,2.13*reach);
      }
      viewHeight=Math.max(faceFit.height,faceFit.width/ratio);
    }
    zoom = 1;
    ready = true;
  }

  function takeStatus(message) {
    controls.takeStatus.hidden = !message;
    controls.takeStatus.textContent = message;
  }

  function cancelTakeFit(clear = false) {
    if (takeScan) {
      takeScan.abort();
      takeScan = null;
      controls.fitTake.textContent = 'Encuadrar toma';
      controls.fitNotice.hidden = true;
      takeStatus('Encuadre cancelado.');
    }
    if (clear) {
      if (takeBounds && controls.mode.value === 'avatar') ready = false;
      takeBounds = null;
      takeStatus('');
    }
  }

  function signingPose(frame, projected, track, contact) {
    const motion = applyHandMotion({...frame, hand_motion:frame.avatar_derivative.hands}, projected);
    const visual = track.update(frame, motion.positions, projected, motion.hands);
    return {visual, fitted:contact.update(frame, visual.positions, visual.motion, visual.contactSupport, visual.status)};
  }

  async function fitTakeSource(source, {signal, automatic = false} = {}) {
    if (automatic && (controls.mode.value !== 'avatar' || yaw || pitch || zoom !== 1 || takeBounds)) return;
    if (!source?.count) throw new Error('Abrí una toma guardada con puntos para encuadrarla.');
    signal?.throwIfAborted();
    const cachedTake = automatic && source.identity ? takeCache.get(source.identity) : null;
    if (cachedTake && cachedTake.profile === source.profile) {
      takeBounds = cachedTake.bounds;
      fit();
      draw();
      takeStatus(`Encuadre frontal fijo para ${source.count} cuadros.`);
      return;
    }
    cancelTakeFit();
    const scan = new AbortController();
    const abort = () => scan.abort(signal.reason);
    signal?.addEventListener('abort', abort, {once:true});
    takeScan = scan;
    const analysis = createPoseDerivatives();
    const track = createHandContinuity();
    const headTrack = createFaceContinuity(estimateFace);
    const contact = createAvatarSigningContact();
    const envelope = new THREE.Box3();
    controls.fitTake.textContent = 'Cancelar encuadre';
    controls.fitNotice.hidden = !automatic;
    takeStatus(`Midiendo ${source.count} cuadros para fijar el encuadre…`);
    try {
      // Studio requests are limited to 16 frames, and the in-memory scan also
      // yields once the current slice has spent a frame budget on analysis.
      let nextYield = 0;
      for (let start = 0; start < source.count; start += 16) {
        const end = Math.min(start + 16, source.count);
        if (performance.now() >= nextYield) {
          await new Promise(resolve => setTimeout(resolve, 0));
          nextYield = performance.now() + 8;
        }
        if (scan.signal.aborted) return;
        const frames = await source.readFrames(start, end, scan.signal);
        if (scan.signal.aborted) return;
        if (frames.length !== end - start || frames.some((sample, i) => sample?.index !== start + i)) {
          throw new Error('Los cuadros no coinciden con la toma seleccionada.');
        }
        for (const sample of frames) {
          const prepared = analysis.prepare(sample, source, source.adjustProfile);
          const projected = projectFrame(prepared, 'avatar').positions;
          const {fitted} = signingPose(prepared, projected, track, contact);
          const displayed = headTrack.update({...prepared, playbackOnly:true}, fitted.positions);
          // Allow both the displayed rig and its measured landmark overlay.
          for (const point of projected) if (point) envelope.expandByPoint(point);
          for (const point of displayed.positions) if (point) envelope.expandByPoint(point);
        }
      }
      if (scan.signal.aborted) return;
      if (envelope.isEmpty()) throw new Error('La toma no contiene puntos para encuadrar.');
      takeBounds = envelope;
      if (automatic && source.identity) takeCache.set(source.identity,{profile:source.profile,bounds:envelope});
      yaw = pitch = 0;
      fit();
      draw();
      takeStatus(`Encuadre frontal fijo para ${source.count} cuadros.`);
    } catch (error) {
      if (!scan.signal.aborted) throw error;
    } finally {
      signal?.removeEventListener('abort', abort);
      if (takeScan === scan) {
        takeScan = null;
        controls.fitTake.textContent = 'Encuadrar toma';
        controls.fitNotice.hidden = true;
        if (scan.signal.aborted) takeStatus('');
      }
    }
  }

  controls.fitTake.addEventListener('click', async () => {
    if (takeScan) return cancelTakeFit();
    try {
      await fitTakeSource(takeSource());
    } catch (error) {
      takeStatus(`No se pudo encuadrar la toma. ${error.message}`);
    }
  }, listeners);

  function render() {
    if (blocked) return;
    syncResolution();
    const ratio = canvasWidth / canvasHeight;
    const sinYaw = Math.sin(yaw), cosYaw = Math.cos(yaw);
    const sinPitch = Math.sin(pitch), cosPitch = Math.cos(pitch);
    let depthHalf = 0;
    if (controls.mode.value === 'avatar' && takeBounds) {
      // Orthographic framing uses the projection of the take envelope onto
      // the screen axes. Depth extends the clip planes in a frontal view.
      const horizontal = Math.abs(cosYaw) * takeSize.x + Math.abs(sinYaw) * takeSize.z;
      const forward = Math.abs(sinYaw) * takeSize.x + Math.abs(cosYaw) * takeSize.z;
      const vertical = Math.abs(cosPitch) * takeSize.y + Math.abs(sinPitch) * forward;
      viewHeight = Math.max(.08, Math.max(vertical,horizontal/ratio) * 1.24);
      depthHalf = (Math.abs(cosPitch) * forward + Math.abs(sinPitch) * takeSize.y) / 2;
    }
    const half = viewHeight / zoom / 2;
    camera.left = -half * ratio;
    camera.right = half * ratio;
    camera.top = half;
    camera.bottom = -half;
    const distance = Math.max(viewHeight * 2.7, .65, depthHalf + .08);
    camera.position.copy(target).add(new THREE.Vector3(sinYaw * cosPitch, sinPitch, cosYaw * cosPitch).multiplyScalar(distance));
    camera.lookAt(target);
    camera.near = Math.max(.0001,distance-Math.max(3*viewHeight+.2,depthHalf+.08));
    camera.far = distance+Math.max(3*viewHeight+1.6,depthHalf+.08);
    camera.updateProjectionMatrix();
    camera.updateMatrixWorld();
    const viewLighting=lighting.forView(camera);
    const pixelsPerUnit = canvasHeight*renderer.getPixelRatio()/(2*half);
    for (const hand of rig.handModels) {
      if (hand.contact) hand.contact.closeup.value = THREE.MathUtils.smoothstep(hand.contact.width.value*pixelsPerUnit, 58, 136);
      if(hand.group.visible)hand.manusLOD?.update(camera,pixelsPerUnit,displayQuality(),hand.motion);
    }
    presentHands?.(rig.handModels,{camera,pixelsPerUnit,facePoints:rig.face.visible ? positions : null,
      faceMesh:rig.face.visible ? rig.faceSurface : null,quality:displayQuality()});
    blender?.sync();
    if (raster) {
      scene.updateMatrixWorld(true);
      const meshes = [];
      scene.traverseVisible(object=>{
        if (object.isMesh && object.layers.test(camera.layers) && !Array.isArray(object.material)) meshes.push(object);
      });
      raster.render(meshes,camera,{lighting:viewLighting,poseVersion:cpuRevision,
        knit:avatarKnitTexture(),moving:Boolean(frame?.playbackOnly),shadows:false,maxSize:frame?.playbackOnly?420:720});
      paintCanvasOverlay(canvas,camera,overlay);
    } else {
      scene.background = background.texture;
      renderer.render(scene, camera);
    }
    controls.root.dataset.visualRevision=String(1+Number(controls.root.dataset.visualRevision||0));
    controls.root.dispatchEvent(new CustomEvent('lsa-avatar-draw',{detail:{now:performance.now(),
      sourceTimestampUs:frame?.source_timestamp_us ?? frame?.timestamp_us ?? null,
      timestampUs:frame?.timestamp_us ?? null,interpolated:Boolean(frame?.interpolated),policyHz:presentationHz}}));
    if(recording){
      if(recording.width!==canvas.width || recording.height!==canvas.height){
        recording.width=canvas.width;recording.height=canvas.height;
      }
      // Copy immediately after WebGL draws, while the default framebuffer is valid.
      const context = recording.getContext('2d');
      if (raster) context.drawImage(background.canvas,0,0,recording.width,recording.height);
      context.drawImage(canvas,0,0);
      recording.dataset.frameIndex=controls.root.dataset.frameIndex;
      recording.dataset.timestampUs=controls.root.dataset.timestampUs;
      recording.dataset.sourceTimestampUs=String(frame?.source_timestamp_us ?? frame?.timestamp_us ?? '');
      recording.dataset.revision=String(1+Number(recording.dataset.revision||0));
      recording.dispatchEvent(new Event('avatar-rendered'));
    }
  }

  function draw() {
    if (raster) cpuRevision++;
    const hasPoints = positions.some(Boolean);
    const mode = controls.mode.value;
    const showFace = mode === 'avatar' || mode === 'face';
    rig.body.visible = hasPoints && controls.layers.body && ['pose', 'avatar'].includes(mode);
    rig.face.visible = hasPoints && controls.layers.face && showFace;
    controls.faceNotice.hidden = !rig.face.visible || !(headHeld || headNeutral);
    const faceNotice = headNeutral
      ? 'Rostro neutro · expresión sin seguimiento' : 'Rostro sin seguimiento · pose retenida';
    if (!controls.faceNotice.hidden && controls.faceNotice.textContent !== faceNotice) controls.faceNotice.textContent = faceNotice;
    if (rig.face.visible && positions[FACE+10] && positions[FACE+152]) activateFacePhoto();
    rig.refineFace = mode === 'face';
    const faceSize = showFace ? poseFace(rig, positions, controls.layers.iris, controls.layers.tiedHair,headCapture)
      : {width: 0, height: 0, chin: null};
    // Draw the very same distal forearm in close-up. Its end ring and the
    // palm then share the orientation and width used by the complete avatar.
    rig.handModels.forEach((hand,side)=>{
      const arm=rig.blenderAnatomy?.arms[side]?.arm?.object;
      if (!arm) return;
      const parent=handView() && mode===(side===0?'left':'right') ? hand.group : rig.body;
      if (arm.parent!==parent) parent.add(arm);
    });
    rig.dynamicTissue = controls.layers.dynamicTissue;
    if (rig.body.visible) poseBody(rig, positions, faceSize,frame,displayQuality(),!localSpace);
    else for (const hand of rig.handModels) hand.wristFrame = null;
    rig.handModels.forEach((hand, side) => {
      const key = side === 0 ? 'left' : 'right';
      hand.group.visible = hasPoints && controls.layers[key] && ['avatar', key].includes(mode);
      hand.fingers.visible = controls.layers.fingers;
      if (mode===key && hand.group.visible && rig.blenderAnatomy?.arms[side]) {
        const arm=rig.blenderAnatomy.arms[side], source=hand.forearmSource;
        const axes=palmAxes(positions,HAND_OFFSETS[side]);
        if (axes && hand.motion?.width) axes.width=hand.motion.width;
        if (source && axes && hand.authoredPalm) {
          const reach=source.joints[1].distanceTo(source.joints[2]);
          const start=2-Math.min(.98,2.1*axes.width/Math.max(reach,1e-8));
          const profile=bodyProportions(frame?.anthropometry?.body,source.span);
          hand.wristFrame=fitBlenderArm(arm,source.joints,source.span,null,axes,hand.authoredPalm.wristRadii,start,
            {side,armGirth:profile.armGirth[side],forearmGirth:profile.forearmGirth[side],grip:handClosure(positions,HAND_OFFSETS[side]),
              tissue:rig.dynamicTissue,
              clock:frame?.timestamp_us,segment:frame?.segment_id});
        } else arm.arm?.sync([],0);
      }
      if (hand.group.visible) {
        const offset=HAND_OFFSETS[side];
        const useManus=handMesh.value==='manus' && !!hand.manus?.update(positions.slice(offset,offset+21),
          hand.motion,hand.wristFrame,controls.layers.fingers);
        hand.sculpture.visible=!useManus;
        if(hand.manus)hand.manus.object.visible=useManus;
        if(!useManus)poseHand(hand, positions, side);
        hand.group.userData.surface=useManus?'manus':'sculpt';
      }
    });
    anatomy.setLayers(controls.layers);
    if (anatomy.group.visible) {
      const span = positions[11] && positions[12] && positions[11].distanceTo(positions[12]);
      anatomy.update({
        arms: rig.handModels.map(hand=>rig.body.visible ? hand.anatomyArm : hand.group.visible && handView()
          ? hand.forearmSource?.joints : null),
        shoulders:rig.body.visible ? rig.handModels.map(hand=>hand.anatomyShoulder) : [],
        hands: rig.handModels.map((hand, side)=>hand.group.visible
          ? positions.slice(HAND_OFFSETS[side], HAND_OFFSETS[side]+(controls.layers.fingers ? 21 : 1)) : null),
        points:positions, body:rig.body.visible,
        span:span || rig.handModels.find(hand=>hand.group.visible)?.forearmSource?.span,
      });
    }
    overlayFrame(overlay, observations, mode === 'avatar' ? sourceReference : null, topology, controls.layers, selected,
      Math.max(0.001, viewHeight / zoom * 0.009));
    controls.notice.hidden = hasPoints && !blocked;
    if (!blocked) {
      controls.notice.textContent = frame && mode !== 'avatar'
        ? 'El cuadro no contiene esa región local.' : 'Abrí un cuadro con puntos para animar el avatar.';
    }
    const missingDepth = frame?.xy?.some((point, index) =>
      point && visibleSlot(index, controls.layers) && !Number.isFinite(frame.native_xyz?.[index]?.[2]));
    const faceLabel = facePhoto ? 'Textura facial fotográfica' : 'Avatar estilizado';
    controls.evidence.textContent = showFace
      ? missingDepth ? faceLabel+' · profundidad parcial o ausente'
        : faceLabel+' · profundidad relativa por región'
      : handView() ? 'Mano articulada'
        : localSpace ? 'Coordenadas estimadas en el espacio local de la región' : 'Cuerpo · proyección de la captura';
    if(handMesh.value==='manus' && (handView() || mode==='avatar')){
      const visible=rig.handModels.filter(h=>h.group.visible);
      if(visible.some(h=>h.group.userData.surface==='manus'))controls.evidence.textContent+=' · piel texturizada';
      else if(manusStatus.includes('failed'))controls.evidence.textContent+=' · escultura de respaldo';
    }
    if (handView() || mode === 'avatar') {
      const count = rig.handModels.filter(h=>h.group.visible).reduce((sum,h)=>sum+(h.motion?.inferred?.filter(Boolean).length||0),0);
      if (count) controls.evidence.textContent += ' · '+count+' puntos reconstruidos';
      for (const [side,status] of handTracking.entries()) {
        if (!rig.handModels[side].group.visible) continue;
        const note = {held:'pose retenida',partial:'dedos retenidos',recovering:'recuperando seguimiento',
          neutral:'postura de descanso sin seguimiento'}[status];
        if (note) controls.evidence.textContent += ` · Mano ${side ? 'derecha' : 'izquierda'}: ${note}`;
      }
    }
    if (!controls.layers.inspectAnatomy || !anatomy.group.visible || !structure?.parent?.visible || !structure.visible) {
      structure = null;
    }
    const point = selected === null ? null : observations[selected];
    controls.selection.hidden = !structure && (!point || !visibleSlot(selected, controls.layers));
    if (structure) {
      controls.selection.textContent = `${structure.parent.name} · ${structure.name}`;
    } else if (!controls.selection.hidden) {
      const localSlot = selected < FACE ? selected : selected < HAND_OFFSETS[0] ? selected - FACE
        : selected - HAND_OFFSETS[Number(selected >= HAND_OFFSETS[1])];
      controls.selection.textContent = `${regionName(selected)} · Punto ${localSlot} · H553 ${selected}`;
    }
    render();
  }

  function applyFrame(newFrame, newTopology, reference) {
    const began = performance.now();
    const interval = newFrame && lastUpdate ? (newFrame.timestamp_us-lastUpdate.time)/1000 : 0;
    const wall = lastUpdate ? began-lastUpdate.wall : 0;
    const sequential = interval > 1 && interval < 250 && wall > 1 && wall < 500 &&
      newFrame.segment_id === lastUpdate.segment && Math.abs(newFrame.frame_index-lastUpdate.index)<=8;
    if (sampleRun && frame && newFrame?.playbackOnly && lastUpdate && newFrame.segment_id===lastUpdate.segment &&
        interval>0 && interval<1000 && wall>0 && wall<4000) {
      sampleRun.intervals.push(wall);
      sampleRun.wall+=wall;
      const slot = newFrame.index;
      if (sampleRun.lastIndex !== null && slot>sampleRun.lastIndex) sampleRun.skipped+=Math.max(0,slot-sampleRun.lastIndex-1);
      sampleRun.lastIndex=slot;
      if (sampleRun.wall>=120000) finishMeasurement();
    } else if (sampleRun) sampleRun.lastIndex=null;
    frame = derivatives.prepare(newFrame);
    controls.fitTake.disabled = !frame;
    if (!frame?.interpolated) sourceReference=frame;
    else if (reference?.frame_index===frame.frame_index) sourceReference=reference;
    controls.root.dataset.frameIndex=String(frame?.frame_index ?? frame?.index ?? '');
    controls.root.dataset.timestampUs=String(frame?.timestamp_us ?? '');
    controls.root.dataset.sourceTimestampUs=String(frame?.source_timestamp_us ?? frame?.timestamp_us ?? '');
    controls.root.dataset.interpolated=String(Boolean(frame?.interpolated));
    if (newTopology && newTopology !== topology) {
      topology = newTopology;
      setFacePalette(rig.faceSurface.geometry, topology);
    }
    if (!frame) {
      cancelTakeFit(true);
      continuity.reset();
      headContinuity.reset();
      signingContact.reset();
      selected = null;
      structure = null;
      ready = false;
      headAnchor = null;
      handAnchor = null;
    }
    const mode = controls.mode.value;
    const projectionMode=handView() ? 'avatar' : mode;
    const projection=projectFrame(frame,projectionMode);
    if(sourceReference && sourceReference!==frame){
      if(referenceProjection?.frame!==sourceReference || referenceProjection.mode!==projectionMode) {
        referenceProjection={frame:sourceReference,mode:projectionMode,positions:projectFrame(sourceReference,projectionMode).positions};
      }
      observations=referenceProjection.positions;
    } else {
      referenceProjection=null;
      observations=projection.positions;
    }
    localSpace=projection.local;
    let hands = [];
    handTracking = ['absent','absent'];
    positions = projection.positions;
    framingPositions = positions;
    if (frame && (mode === 'avatar' || handView())) {
      const {visual, fitted} = signingPose(frame, projection.positions, continuity, signingContact);
      framingPositions = visual.positions;
      positions = fitted.positions;
      controls.root.dataset.depthCorrection = fitted.offsets.map(value=>value.toFixed(6)).join(',');
      hands = visual.motion;
      handTracking = visual.status;
      if (handView()) {
        const side = mode === 'left' ? 0 : 1, offset = HAND_OFFSETS[side];
        const joints=[positions[11+side],positions[13+side],positions[offset]];
        const span=positions[11] && positions[12] && positions[11].distanceTo(positions[12]);
        rig.handModels[side].forearmSource=span && joints.every(Boolean) ? {joints,span} : null;
        positions = positions.map((p,i)=>i>=offset && i<offset+21 ? p : null);
        observations = observations.map((p,i)=>i>=offset && i<offset+21 ? p : null);
        const visible = positions.slice(offset,offset+21).filter(Boolean);
        if (ready && visible.length) {
          const anchor = bbox.setFromPoints(visible).getCenter(new THREE.Vector3());
          if (handAnchor) target.add(anchor.clone().sub(handAnchor));
          handAnchor = anchor;
          const reach = Math.max(...visible.map(point=>point.distanceTo(anchor)));
          viewHeight = Math.max(viewHeight,2.25*reach/Math.min(1,canvasWidth/canvasHeight));
        }
      }
    } else {
      signingContact.reset();
      delete controls.root.dataset.depthCorrection;
    }
    controls.root.dataset.handTracking = handTracking.join(',');
    headCapture = frame;
    headHeld = false;
    headNeutral = false;
    if (mode === 'avatar' || mode === 'face') {
      const visual = headContinuity.update(frame,positions,sourceReference,observations);
      positions = visual.positions;
      headCapture = visual.capture;
      headHeld = visual.held;
      headNeutral = Boolean(visual.neutral);
      if (headNeutral) framingPositions = [...framingPositions.slice(0,FACE), ...positions.slice(FACE,HAND_OFFSETS[0]),
        ...framingPositions.slice(HAND_OFFSETS[0])];
    } else headContinuity.reset();
    controls.root.toggleAttribute('data-face-held',headHeld);
    controls.root.toggleAttribute('data-face-neutral',headNeutral);
    rig.handModels.forEach((h,i)=>{h.motion=hands?.[i]; h.appearance=frame?.hand_surface?.[i]});
    const head = controls.mode.value === 'face' ? midpoint(positions[FACE + 10], positions[FACE + 152]) : null;
    if (head) {
      if (ready && headAnchor) target.add(head.clone().sub(headAnchor));
      headAnchor = head;
    }
    if (!ready && positions.some(Boolean)) fit();
    draw();
    if (sequential) {
      frameCost = frameCost*.88+(performance.now()-began)*.12;
      playbackLag = playbackLag*.9+playbackDelayRatio(wall,interval,presentationHz)*.1;
      if (++budgetFrames >= 8) {
        budgetFrames = 0;
        const missed = frame?.playbackOnly && frame.index-lastUpdate.slot>1;
        if (frameCost>16 || playbackLag>1.30 || missed) renderQuality=Math.max(.18,renderQuality-.16);
        else if (frameCost<10 && playbackLag<1.10) renderQuality=Math.min(1,renderQuality+.08);
        if (!raster && !softwareGL) {
          if (frameCost>18 || playbackLag>1.45) presentationHz=30;
          else if (frameCost<11 && playbackLag<1.12) presentationHz=60;
          controls.root.dataset.presentationHz=String(presentationHz);
        }
      }
    }
    lastUpdate = frame ? {time:frame.timestamp_us,wall:began,index:frame.frame_index,slot:frame.index,segment:frame.segment_id} : null;
  }

  function resize() {
    const {clientWidth, clientHeight} = controls.stage;
    if (!clientWidth || !clientHeight) return;
    const wasHidden = canvasWidth === 1;
    canvasWidth = clientWidth;
    canvasHeight = clientHeight;
    background.resize(canvasWidth,canvasHeight);
    renderer.setSize(canvasWidth, canvasHeight, false);
    if (wasHidden && positions.some(Boolean)) fit();
    else if (controls.mode.value==='face' && faceFit && ready) {
      viewHeight=Math.max(faceFit.height,faceFit.width/(canvasWidth/canvasHeight));
    } else if (handView() && handAnchor && ready) {
      const reach = Math.max(0,...positions.filter(Boolean).map(point=>point.distanceTo(handAnchor)));
      viewHeight = Math.max(.018,2.30*reach/Math.min(1,canvasWidth/canvasHeight));
    }
    render();
  }

  function pan(dx, dy) {
    cancelTakeFit();
    const advance = viewHeight / zoom / canvasHeight;
    const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
    const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
    target.addScaledVector(right, -dx * advance).addScaledVector(up, dy * advance);
  }

  function orbit(dx, dy) {
    cancelTakeFit();
    yaw -= dx * 0.009;
    pitch = THREE.MathUtils.clamp(pitch + dy * 0.008, -Math.PI * 0.46, Math.PI * 0.46);
  }

  function magnify(ratio) {
    cancelTakeFit();
    zoom = THREE.MathUtils.clamp(zoom * ratio, 0.42, 8);
  }

  function pick(event) {
    const rect = canvas.getBoundingClientRect();
    const x = event.clientX - rect.left;
    const y = event.clientY - rect.top;
    if (controls.layers.inspectAnatomy && anatomy.group.visible) {
      const surfaces = [];
      anatomy.group.traverseVisible(object=>{if(object.isMesh) surfaces.push(object);});
      const ray = new THREE.Raycaster();
      ray.setFromCamera(new THREE.Vector2(2*x/rect.width-1,1-2*y/rect.height),camera);
      structure = ray.intersectObjects(surfaces,false)[0]?.object ?? null;
      if (structure) {
        draw();
        return;
      }
    }
    const position = new THREE.Vector3();
    let nearest = 12;
    let hit = null;
    observations.forEach((point, i) => {
      if (!point || !visibleSlot(i, controls.layers)) return;
      position.copy(point).project(camera);
      if (Math.abs(position.z) > 1) return;
      const screenX = (1 + position.x) * rect.width / 2;
      const screenY = (1 - position.y) * rect.height / 2;
      const distance = Math.hypot(screenX - x, screenY - y);
      if (distance < nearest) {
        nearest = distance;
        hit = i;
      }
    });
    selected = hit;
    container.dispatchEvent(new CustomEvent('avatar-point',{detail:hit}));
    draw();
  }

  controls.reset.addEventListener('click', () => {
    cancelTakeFit();
    yaw = pitch = 0;
    fit();
    draw();
  }, listeners);
  controls.profile.addEventListener('click', () => {
    cancelTakeFit();
    yaw = Math.PI / 2;
    pitch = 0;
    draw();
  }, listeners);
  controls.threeQuarter.addEventListener('click', () => {
    cancelTakeFit();
    yaw = Math.PI / 4;
    pitch = 0;
    draw();
  }, listeners);
  controls.mode.addEventListener('change', () => {
    cancelTakeFit();
    controls.fitTake.hidden = controls.mode.value !== 'avatar';
    controls.takeStatus.hidden = controls.fitTake.hidden || !controls.takeStatus.textContent;
    ready = false;
    headAnchor = null;
    handAnchor = null;
    yaw = pitch = 0;
    applyFrame(frame, topology);
    container.dispatchEvent(new CustomEvent('avatar-focus',{detail:controls.mode.value}));
  }, listeners);
  for (const [key, input] of Object.entries(controls.inputs)) {
    input.addEventListener('change', () => {
      controls.layers[key] = input.checked;
      draw();
      if (key === 'links') container.dispatchEvent(new Event('avatar-relations-change'));
    }, listeners);
  }
  canvas.addEventListener('pointerdown', event => {
    if (event.button > 2) return;
    if (!pointers.size) moved = false;
    pointers.set(event.pointerId, {x: event.clientX, y: event.clientY});
    canvas.setPointerCapture(event.pointerId);
  }, listeners);
  canvas.addEventListener('pointermove', event => {
    const previous = pointers.get(event.pointerId);
    if (!previous) return;
    const current = {x: event.clientX, y: event.clientY};
    const dx = current.x - previous.x;
    const dy = current.y - previous.y;
    if (!dx && !dy) return;
    pointers.set(event.pointerId, current);
    moved = true;
    if (pointers.size > 1) {
      const other = [...pointers].find(([id]) => id !== event.pointerId)[1];
      const before = Math.hypot(previous.x - other.x, previous.y - other.y);
      const after = Math.hypot(current.x - other.x, current.y - other.y);
      if (before > 1) magnify(after / before);
      pan(dx * 0.5, dy * 0.5);
    } else if (event.shiftKey || (event.buttons & 6)) {
      pan(dx, dy);
    } else {
      orbit(dx, dy);
    }
    render();
  }, listeners);
  canvas.addEventListener('pointerup', event => {
    if (pointers.has(event.pointerId) && !moved && event.button === 0) pick(event);
    pointers.delete(event.pointerId);
  }, listeners);
  canvas.addEventListener('pointercancel', event => pointers.delete(event.pointerId), listeners);
  canvas.addEventListener('lostpointercapture', event => pointers.delete(event.pointerId), listeners);
  canvas.addEventListener('contextmenu', event => event.preventDefault(), listeners);
  canvas.addEventListener('wheel', event => {
    event.preventDefault();
    magnify(Math.exp(-event.deltaY * 0.0012));
    render();
  }, {...listeners, passive: false});
  canvas.addEventListener('keydown', event => {
    const offsets = {ArrowLeft: [-14, 0], ArrowRight: [14, 0], ArrowUp: [0, -14], ArrowDown: [0, 14]};
    if (offsets[event.key]) (event.shiftKey ? pan : orbit)(...offsets[event.key]);
    else if (event.key === '+' || event.key === '=') magnify(1.13);
    else if (event.key === '-') magnify(1 / 1.13);
    else if (event.key === 'Home') { yaw = pitch = 0; fit(); }
    else if (event.key === 'Escape') {
      selected = structure = null;
      container.dispatchEvent(new CustomEvent('avatar-point',{detail:null}));
      draw();
    }
    else return;
    event.preventDefault();
    render();
  }, listeners);
  canvas.addEventListener('webglcontextlost', event => {
    event.preventDefault();
    blocked = true;
    controls.notice.hidden = false;
    controls.notice.textContent = 'La vista 3D perdió su contexto gráfico.';
  }, listeners);
  canvas.addEventListener('webglcontextrestored', () => {
    blocked = false;
    draw();
  }, listeners);
  const observer = new ResizeObserver(resize);
  observer.observe(controls.stage);
  window.addEventListener('lsa-avatar-knit-loaded',render,listeners);
  resize();
  wardrobe.attachFallback();
  draw();
  import('./manus-hand.js').then(async ({loadManusHand})=>{
    await Promise.all(rig.handModels.map(async (hand,side)=>{
      try {
        const asset=await loadManusHand(side);
        if(life.signal.aborted){asset.dispose();return;}
        hand.manus=asset;hand.group.add(asset.object);asset.setTone?.(Number(skinTone.value));
        hand.manusLOD=createManusLOD(asset);
        manusStatus[side]='ready';
      } catch(error){manusStatus[side]='failed';console.warn('No se pudo abrir la mano MANUS.',error);}
      controls.root.dataset.manus=manusStatus.join(',');
      if(!life.signal.aborted)draw();
    }));
  }).catch(error=>{manusStatus.fill('failed');controls.root.dataset.manus='failed,failed';console.warn('MANUS',error);});
  const blenderDetails=import('./avatar-blender.js').then(async api => {
    const {loadBlenderDetails,mountBlenderDetails,mountBlenderDeformer,irisPigment,updateHandPresentation,DIGIT_PARTS}=api;
    const parts = await loadBlenderDetails();
    if (life.signal.aborted || !parts.size) return;
    blender = mountBlenderDetails(parts, [
      {part: 'Hair', anchor: rig.scalp},
      ...rig.ears.map(([outer, inner], side) => ({part: 'Ear', anchor: outer, mirror: side === 1, replace: [inner]})),
      ...rig.handModels.flatMap(hand => hand.digits.map(({nail}) => ({part: 'Nail', anchor: nail}))),
    ],{instanceNails:!raster,fineHair:!raster});
    eyePigment = irisPigment(parts.get('Iris'));
    presentHands = updateHandPresentation;
    for (const {shade} of rig.eyes) shade.setPigment(eyePigment);
    rig.authoredBrows = rig.brows.map((brow, side) => mountBlenderDeformer(parts.get('Brow'), brow, [0, 1], side === 1));
    if (rig.authoredBrows.some(Boolean)) {
      browGrain = createBrowGrain();
      for (const brow of rig.authoredBrows) if (brow) installBrowGrain(brow,browGrain);
    }
    const facialParts = [eyePigment && 'Iris', rig.authoredBrows.every(Boolean) && 'Brow'].filter(Boolean);
    controls.root.dataset.blenderParts = [...attachBlenderAnatomy(rig, parts, mountBlenderDeformer, DIGIT_PARTS),
      ...blender.names, ...facialParts].join(',');
    if (headSkin) installBlenderHeadSkin(blender.ears,rig.blenderAnatomy?.neck,headSkin);
    wardrobe.attachAuthored();
    applyAvatarSkinTone(scene,Number(skinTone.value));
    draw();
    return api;
  }).catch(error => {
    controls.root.dataset.blenderParts = '';
    console.error('Partes de Blender',error);
  });
  return {
    update: applyFrame,
    resetHandHistory() {
      continuity.reset();
      signingContact.reset();
    },
    cancelTakeFit,
    fitTakeSource,
    applyForestLook() {
      const fields = [[appearance.fabric, 'buzo', 'change'], [appearance.tint, '#78b46c', 'input'],
        [lightSelect, 'soft', 'change'], [backdrop, 'studio', 'change']];
      for (const [control, value, event] of fields) {
        control.value = value;
        control.dispatchEvent(new Event(event));
      }
    },
    presentationRate:()=>presentationHz,
    recordingCanvas(){recording??=document.createElement('canvas');render();return recording;},
    releaseRecordingCanvas(){recording=null;},
    selectPoint(slot){
      if(slot===selected && !structure)return;
      structure=null;
      selected=slot;
      draw();
    },
    setView(view, angle) {
      if (!Array.from(controls.mode.options).some(option => option.value === view)) return;
      if(view!==controls.mode.value){
        controls.mode.value = view;
        controls.mode.dispatchEvent(new Event('change'));
      }
      if (angle === 'perfil') controls.profile.click();
      if (angle === 'tres-cuartos') controls.threeQuarter.click();
    },
    prepareSigningView() {
      const face = controls.inputs.face;
      if (!face.checked) {
        face.checked = true;
        face.dispatchEvent(new Event('change'));
      }
      cancelTakeFit(true);
      ready = false;
    },
    usesRelations: () => controls.layers.links,
    resize,
    dispose() {
      cancelTakeFit(true);
      life.abort();
      for(const hand of rig.handModels)if(hand.manus){hand.manusLOD?.dispose();hand.group.remove(hand.manus.object);hand.manus.dispose();}
      observer.disconnect();
      blender?.dispose();
      wardrobe.dispose();
      anatomy.dispose();
      background.dispose();
      disposeScene(scene, overlay);
      eyePigment?.dispose();
      browGrain?.dispose();
      headSkin?.dispose();
      renderer.dispose();
      controls.root.remove();
    },
    supported: true,
  };
}

// Official MediaPipe 0.10.14 FACEMESH_TESSELATION oriented triangle cycles (Apache-2.0).
const FACE_TRIANGLES = [
  [127, 34, 139], [11, 0, 37], [232, 231, 120], [72, 37, 39], [128, 121, 47], [232, 121, 128], [104, 69, 67], [175, 171, 148],
  [118, 50, 101], [73, 39, 40], [9, 151, 108], [48, 115, 131], [194, 204, 211], [74, 40, 185], [80, 42, 183], [40, 92, 186],
  [230, 229, 118], [202, 212, 214], [83, 18, 17], [76, 61, 146], [160, 29, 30], [56, 157, 173], [106, 204, 194], [135, 214, 192],
  [203, 165, 98], [21, 71, 68], [51, 45, 4], [144, 24, 23], [77, 146, 91], [205, 50, 187], [201, 200, 18], [91, 106, 182],
  [90, 91, 181], [85, 84, 17], [206, 203, 36], [148, 171, 140], [92, 40, 39], [193, 189, 244], [159, 158, 28], [247, 246, 161],
  [236, 3, 196], [54, 68, 104], [193, 168, 8], [117, 228, 31], [189, 193, 55], [98, 97, 99], [126, 47, 100], [166, 79, 218],
  [155, 154, 26], [209, 49, 131], [135, 136, 150], [47, 126, 217], [223, 52, 53], [45, 51, 134], [211, 170, 140], [67, 69, 108],
  [43, 106, 91], [230, 119, 120], [226, 130, 247], [63, 53, 52], [238, 20, 242], [46, 70, 156], [78, 62, 96], [46, 53, 63],
  [143, 34, 227], [123, 117, 111], [44, 125, 19], [236, 134, 51], [216, 206, 205], [154, 153, 22], [39, 37, 167], [200, 201, 208],
  [36, 142, 100], [57, 212, 202], [20, 60, 99], [28, 158, 157], [35, 226, 113], [160, 159, 27], [204, 202, 210], [113, 225, 46],
  [43, 202, 204], [62, 76, 77], [137, 123, 116], [41, 38, 72], [203, 129, 142], [64, 98, 240], [49, 102, 64], [41, 73, 74],
  [212, 216, 207], [42, 74, 184], [169, 170, 211], [170, 149, 176], [105, 66, 69], [122, 6, 168], [123, 147, 187], [96, 77, 90],
  [65, 55, 107], [89, 90, 180], [101, 100, 120], [63, 105, 104], [93, 137, 227], [15, 86, 85], [129, 102, 49], [14, 87, 86],
  [55, 8, 9], [100, 47, 121], [145, 23, 22], [88, 89, 179], [6, 122, 196], [88, 95, 96], [138, 172, 136], [215, 58, 172],
  [115, 48, 219], [42, 80, 81], [195, 3, 51], [43, 146, 61], [171, 175, 199], [81, 82, 38], [53, 46, 225], [144, 163, 110],
  [52, 65, 66], [229, 228, 117], [34, 127, 234], [107, 108, 69], [109, 108, 151], [48, 64, 235], [62, 78, 191], [129, 209, 126],
  [111, 35, 143], [117, 123, 50], [222, 65, 52], [19, 125, 141], [221, 55, 65], [3, 195, 197], [25, 7, 33], [220, 237, 44],
  [70, 71, 139], [122, 193, 245], [247, 130, 33], [71, 21, 162], [170, 169, 150], [188, 174, 196], [216, 186, 92], [2, 97, 167],
  [141, 125, 241], [164, 167, 37], [72, 38, 12], [38, 82, 13], [63, 68, 71], [226, 35, 111], [101, 50, 205], [206, 92, 165],
  [209, 198, 217], [165, 167, 97], [220, 115, 218], [133, 112, 243], [239, 238, 241], [214, 135, 169], [190, 173, 133], [171, 208, 32],
  [125, 44, 237], [86, 87, 178], [85, 86, 179], [84, 85, 180], [83, 84, 181], [201, 83, 182], [137, 93, 132], [76, 62, 183],
  [61, 76, 184], [57, 61, 185], [212, 57, 186], [214, 207, 187], [34, 143, 156], [79, 239, 237], [123, 137, 177], [44, 1, 4],
  [201, 194, 32], [64, 102, 129], [213, 215, 138], [59, 166, 219], [242, 99, 97], [2, 94, 141], [75, 59, 235], [24, 110, 228],
  [25, 130, 226], [23, 24, 229], [22, 23, 230], [26, 22, 231], [112, 26, 232], [189, 190, 243], [221, 56, 190], [28, 56, 221],
  [27, 28, 222], [29, 27, 223], [30, 29, 224], [247, 30, 225], [238, 79, 20], [166, 59, 75], [60, 75, 240], [147, 177, 215],
  [20, 79, 166], [187, 147, 213], [112, 233, 244], [233, 128, 245], [128, 114, 188], [114, 217, 174], [131, 115, 220], [217, 198, 236],
  [198, 131, 134], [177, 132, 58], [143, 35, 124], [110, 163, 7], [228, 110, 25], [356, 389, 368], [11, 302, 267], [452, 350, 349],
  [302, 303, 269], [357, 343, 277], [452, 453, 357], [333, 332, 297], [175, 152, 377], [347, 348, 330], [303, 304, 270], [9, 336, 337],
  [278, 279, 360], [418, 262, 431], [304, 408, 409], [310, 415, 407], [270, 409, 410], [450, 348, 347], [422, 430, 434], [313, 314, 17],
  [306, 307, 375], [387, 388, 260], [286, 414, 398], [335, 406, 418], [364, 367, 416], [423, 358, 327], [251, 284, 298], [281, 5, 4],
  [373, 374, 253], [307, 320, 321], [425, 427, 411], [421, 313, 18], [321, 405, 406], [320, 404, 405], [315, 16, 17], [426, 425, 266],
  [377, 400, 369], [322, 391, 269], [417, 465, 464], [386, 257, 258], [466, 260, 388], [456, 399, 419], [284, 332, 333], [417, 285, 8],
  [346, 340, 261], [413, 441, 285], [327, 460, 328], [355, 371, 329], [392, 439, 438], [382, 341, 256], [429, 420, 360], [364, 394, 379],
  [277, 343, 437], [443, 444, 283], [275, 440, 363], [431, 262, 369], [297, 338, 337], [273, 375, 321], [450, 451, 349], [446, 342, 467],
  [293, 334, 282], [458, 461, 462], [276, 353, 383], [308, 324, 325], [276, 300, 293], [372, 345, 447], [352, 345, 340], [274, 1, 19],
  [456, 248, 281], [436, 427, 425], [381, 256, 252], [269, 391, 393], [200, 199, 428], [266, 330, 329], [287, 273, 422], [250, 462, 328],
  [258, 286, 384], [265, 353, 342], [387, 259, 257], [424, 431, 430], [342, 353, 276], [273, 335, 424], [292, 325, 307], [366, 447, 345],
  [271, 303, 302], [423, 266, 371], [294, 455, 460], [279, 278, 294], [271, 272, 304], [432, 434, 427], [272, 407, 408], [394, 430, 431],
  [395, 369, 400], [334, 333, 299], [351, 417, 168], [352, 280, 411], [325, 319, 320], [295, 296, 336], [319, 403, 404], [330, 348, 349],
  [293, 298, 333], [323, 454, 447], [15, 16, 315], [358, 429, 279], [14, 15, 316], [285, 336, 9], [329, 349, 350], [374, 380, 252],
  [318, 402, 403], [6, 197, 419], [318, 319, 325], [367, 364, 365], [435, 367, 397], [344, 438, 439], [272, 271, 311], [195, 5, 281],
  [273, 287, 291], [396, 428, 199], [311, 271, 268], [283, 444, 445], [373, 254, 339], [282, 334, 296], [449, 347, 346], [264, 447, 454],
  [336, 296, 299], [338, 10, 151], [278, 439, 455], [292, 407, 415], [358, 371, 355], [340, 345, 372], [346, 347, 280], [442, 443, 282],
  [19, 94, 370], [441, 442, 295], [248, 419, 197], [263, 255, 359], [440, 275, 274], [300, 383, 368], [351, 412, 465], [263, 467, 466],
  [301, 368, 389], [395, 378, 379], [412, 351, 419], [436, 426, 322], [2, 164, 393], [370, 462, 461], [164, 0, 267], [302, 11, 12],
  [268, 12, 13], [293, 300, 301], [446, 261, 340], [330, 266, 425], [426, 423, 391], [429, 355, 437], [391, 327, 326], [440, 457, 438],
  [341, 382, 362], [459, 457, 461], [434, 430, 394], [414, 463, 362], [396, 369, 262], [354, 461, 457], [316, 403, 402], [315, 404, 403],
  [314, 405, 404], [313, 406, 405], [421, 418, 406], [366, 401, 361], [306, 408, 407], [291, 409, 408], [287, 410, 409], [432, 436, 410],
  [434, 416, 411], [264, 368, 383], [309, 438, 457], [352, 376, 401], [274, 275, 4], [421, 428, 262], [294, 327, 358], [433, 416, 367],
  [289, 455, 439], [462, 370, 326], [2, 326, 370], [305, 460, 455], [254, 449, 448], [255, 261, 446], [253, 450, 449], [252, 451, 450],
  [256, 452, 451], [341, 453, 452], [413, 464, 463], [441, 413, 414], [258, 442, 441], [257, 443, 442], [259, 444, 443], [260, 445, 444],
  [467, 342, 445], [459, 458, 250], [289, 392, 290], [290, 328, 460], [376, 433, 435], [250, 290, 392], [411, 416, 433], [341, 463, 464],
  [453, 464, 465], [357, 465, 412], [343, 412, 399], [360, 363, 440], [437, 399, 456], [420, 456, 363], [401, 435, 288], [372, 383, 353],
  [339, 255, 249], [448, 261, 255], [133, 243, 190], [133, 155, 112], [33, 246, 247], [33, 130, 25], [398, 384, 286], [362, 398, 414],
  [362, 463, 341], [263, 359, 467], [263, 249, 255], [466, 467, 260], [75, 60, 166], [238, 239, 79], [162, 127, 139], [72, 11, 37],
  [121, 232, 120], [73, 72, 39], [114, 128, 47], [233, 232, 128], [103, 104, 67], [152, 175, 148], [119, 118, 101], [74, 73, 40],
  [107, 9, 108], [49, 48, 131], [32, 194, 211], [184, 74, 185], [191, 80, 183], [185, 40, 186], [119, 230, 118], [210, 202, 214],
  [84, 83, 17], [77, 76, 146], [161, 160, 30], [190, 56, 173], [182, 106, 194], [138, 135, 192], [129, 203, 98], [54, 21, 68],
  [5, 51, 4], [145, 144, 23], [90, 77, 91], [207, 205, 187], [83, 201, 18], [181, 91, 182], [180, 90, 181], [16, 85, 17],
  [205, 206, 36], [176, 148, 140], [165, 92, 39], [245, 193, 244], [27, 159, 28], [30, 247, 161], [174, 236, 196], [103, 54, 104],
  [55, 193, 8], [111, 117, 31], [221, 189, 55], [240, 98, 99], [142, 126, 100], [219, 166, 218], [112, 155, 26], [198, 209, 131],
  [169, 135, 150], [114, 47, 217], [224, 223, 53], [220, 45, 134], [32, 211, 140], [109, 67, 108], [146, 43, 91], [231, 230, 120],
  [113, 226, 247], [105, 63, 52], [241, 238, 242], [124, 46, 156], [95, 78, 96], [70, 46, 63], [116, 143, 227], [116, 123, 111],
  [1, 44, 19], [3, 236, 51], [207, 216, 205], [26, 154, 22], [165, 39, 167], [199, 200, 208], [101, 36, 100], [43, 57, 202],
  [242, 20, 99], [56, 28, 157], [124, 35, 113], [29, 160, 27], [211, 204, 210], [124, 113, 46], [106, 43, 204], [96, 62, 77],
  [227, 137, 116], [73, 41, 72], [36, 203, 142], [235, 64, 240], [48, 49, 64], [42, 41, 74], [214, 212, 207], [183, 42, 184],
  [210, 169, 211], [140, 170, 176], [104, 105, 69], [193, 122, 168], [50, 123, 187], [89, 96, 90], [66, 65, 107], [179, 89, 180],
  [119, 101, 120], [68, 63, 104], [234, 93, 227], [16, 15, 85], [209, 129, 49], [15, 14, 86], [107, 55, 9], [120, 100, 121],
  [153, 145, 22], [178, 88, 179], [197, 6, 196], [89, 88, 96], [135, 138, 136], [138, 215, 172], [218, 115, 219], [41, 42, 81],
  [5, 195, 51], [57, 43, 61], [208, 171, 199], [41, 81, 38], [224, 53, 225], [24, 144, 110], [105, 52, 66], [118, 229, 117],
  [227, 34, 234], [66, 107, 69], [10, 109, 151], [219, 48, 235], [183, 62, 191], [142, 129, 126], [116, 111, 143], [118, 117, 50],
  [223, 222, 52], [94, 19, 141], [222, 221, 65], [196, 3, 197], [45, 220, 44], [156, 70, 139], [188, 122, 245], [139, 71, 162],
  [149, 170, 150], [122, 188, 196], [206, 216, 92], [164, 2, 167], [242, 141, 241], [0, 164, 37], [11, 72, 12], [12, 38, 13],
  [70, 63, 71], [31, 226, 111], [36, 101, 205], [203, 206, 165], [126, 209, 217], [98, 165, 97], [237, 220, 218], [237, 239, 241],
  [210, 214, 169], [140, 171, 32], [241, 125, 237], [179, 86, 178], [180, 85, 179], [181, 84, 180], [182, 83, 181], [194, 201, 182],
  [177, 137, 132], [184, 76, 183], [185, 61, 184], [186, 57, 185], [216, 212, 186], [192, 214, 187], [139, 34, 156], [218, 79, 237],
  [147, 123, 177], [45, 44, 4], [208, 201, 32], [98, 64, 129], [192, 213, 138], [235, 59, 219], [141, 242, 97], [97, 2, 141],
  [240, 75, 235], [229, 24, 228], [31, 25, 226], [230, 23, 229], [231, 22, 230], [232, 26, 231], [233, 112, 232], [244, 189, 243],
  [189, 221, 190], [222, 28, 221], [223, 27, 222], [224, 29, 223], [225, 30, 224], [113, 247, 225], [99, 60, 240], [213, 147, 215],
  [60, 20, 166], [192, 187, 213], [243, 112, 244], [244, 233, 245], [245, 128, 188], [188, 114, 174], [134, 131, 220], [174, 217, 236],
  [236, 198, 134], [215, 177, 58], [156, 143, 124], [25, 110, 7], [31, 228, 25], [264, 356, 368], [0, 11, 267], [451, 452, 349],
  [267, 302, 269], [350, 357, 277], [350, 452, 357], [299, 333, 297], [396, 175, 377], [280, 347, 330], [269, 303, 270], [151, 9, 337],
  [344, 278, 360], [424, 418, 431], [270, 304, 409], [272, 310, 407], [322, 270, 410], [449, 450, 347], [432, 422, 434], [18, 313, 17],
  [291, 306, 375], [259, 387, 260], [424, 335, 418], [434, 364, 416], [391, 423, 327], [301, 251, 298], [275, 281, 4], [254, 373, 253],
  [375, 307, 321], [280, 425, 411], [200, 421, 18], [335, 321, 406], [321, 320, 405], [314, 315, 17], [423, 426, 266], [396, 377, 369],
  [270, 322, 269], [413, 417, 464], [385, 386, 258], [248, 456, 419], [298, 284, 333], [168, 417, 8], [448, 346, 261], [417, 413, 285],
  [326, 327, 328], [277, 355, 329], [309, 392, 438], [381, 382, 256], [279, 429, 360], [365, 364, 379], [355, 277, 437], [282, 443, 283],
  [281, 275, 363], [395, 431, 369], [299, 297, 337], [335, 273, 321], [348, 450, 349], [359, 446, 467], [283, 293, 282], [250, 458, 462],
  [300, 276, 383], [292, 308, 325], [283, 276, 293], [264, 372, 447], [346, 352, 340], [354, 274, 19], [363, 456, 281], [426, 436, 425],
  [380, 381, 252], [267, 269, 393], [421, 200, 428], [371, 266, 329], [432, 287, 422], [290, 250, 328], [385, 258, 384], [446, 265, 342],
  [386, 387, 257], [422, 424, 430], [445, 342, 276], [422, 273, 424], [306, 292, 307], [352, 366, 345], [268, 271, 302], [358, 423, 371],
  [327, 294, 460], [331, 279, 294], [303, 271, 304], [436, 432, 427], [304, 272, 408], [395, 394, 431], [378, 395, 400], [296, 334, 299],
  [6, 351, 168], [376, 352, 411], [307, 325, 320], [285, 295, 336], [320, 319, 404], [329, 330, 349], [334, 293, 333], [366, 323, 447],
  [316, 15, 315], [331, 358, 279], [317, 14, 316], [8, 285, 9], [277, 329, 350], [253, 374, 252], [319, 318, 403], [351, 6, 419],
  [324, 318, 325], [397, 367, 365], [288, 435, 397], [278, 344, 439], [310, 272, 311], [248, 195, 281], [375, 273, 291], [175, 396, 199],
  [312, 311, 268], [276, 283, 445], [390, 373, 339], [295, 282, 296], [448, 449, 346], [356, 264, 454], [337, 336, 299], [337, 338, 151],
  [294, 278, 455], [308, 292, 415], [429, 358, 355], [265, 340, 372], [352, 346, 280], [295, 442, 282], [354, 19, 370], [285, 441, 295],
  [195, 248, 197], [457, 440, 274], [301, 300, 368], [417, 351, 465], [251, 301, 389], [394, 395, 379], [399, 412, 419], [410, 436, 322],
  [326, 2, 393], [354, 370, 461], [393, 164, 267], [268, 302, 12], [312, 268, 13], [298, 293, 301], [265, 446, 340], [280, 330, 425],
  [322, 426, 391], [420, 429, 437], [393, 391, 326], [344, 440, 438], [458, 459, 461], [364, 434, 394], [428, 396, 262], [274, 354, 457],
  [317, 316, 402], [316, 315, 403], [315, 314, 404], [314, 313, 405], [313, 421, 406], [323, 366, 361], [292, 306, 407], [306, 291, 408],
  [291, 287, 409], [287, 432, 410], [427, 434, 411], [372, 264, 383], [459, 309, 457], [366, 352, 401], [1, 274, 4], [418, 421, 262],
  [331, 294, 358], [435, 433, 367], [392, 289, 439], [328, 462, 326], [94, 2, 370], [289, 305, 455], [339, 254, 448], [359, 255, 446],
  [254, 253, 449], [253, 252, 450], [252, 256, 451], [256, 341, 452], [414, 413, 463], [286, 441, 414], [286, 258, 441], [258, 257, 442],
  [257, 259, 443], [259, 260, 444], [260, 467, 445], [309, 459, 250], [305, 289, 290], [305, 290, 460], [401, 376, 435], [309, 250, 392],
  [376, 411, 433], [453, 341, 464], [357, 453, 465], [343, 357, 412], [437, 343, 399], [344, 360, 440], [420, 437, 456], [360, 420, 363],
  [361, 401, 288], [265, 372, 353], [390, 339, 249], [339, 448, 255],
];
