import {BufferAttribute, Color, Matrix3, Matrix4, MathUtils, MeshPhysicalMaterial, ShaderChunk, SRGBColorSpace, TextureLoader, Vector3, Vector4}
  from './vendor/three/three.module.min.js';
import {atlasToneWeight,wristAlbedo} from './avatar-materials.js';
import {MANUS_ALBEDO_SHOULDER} from './manus-estudio/manus-tone.js';

const {clamp,smoothstep}=MathUtils;
const digits=['thumb','index','middle','ring','pinky'];
const bell=(d,r)=>Math.exp(-d*d/(r*r));
let darkAtlas;

export function loadDarkAtlas() {
  if(typeof document==='undefined') return null;
  darkAtlas??=new TextureLoader().loadAsync(new URL('./assets/manus/skin-dark.jpg',import.meta.url).href)
    .then(texture=>{
      texture.colorSpace=SRGBColorSpace;
      texture.flipY=false;
      texture.anisotropy=4;
      return texture;
    }).catch(()=>null);
  return darkAtlas;
}

// All masks are measured in the bind pose, from the actual inverse bind matrices.
// The original UVs, keratin paint, PBR maps and skin weights stay on the mesh.
function tissueMasks(mesh,bytes,side) {
  const {geometry,skeleton}=mesh,{position,skinIndex,skinWeight}=geometry.attributes;
  const thickness=bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  if(thickness.length!==position.count) throw Error('El espesor MANUS no coincide con la malla.');
  const inverseBind=mesh.bindMatrix.clone().invert();
  const centers=skeleton.boneInverses.map(matrix=>new Vector3().setFromMatrixPosition(matrix.clone().invert()).applyMatrix4(inverseBind));
  const names=skeleton.bones.map(b=>b.name.toLowerCase());
  const which=names.map(n=>digits.findIndex(name=>n.startsWith(name)));
  const sideSign=side===0 ? 1 : -1;
  const chains=digits.map((_,d)=>{
    const joint=suffix=>centers[names.findIndex((n,j)=>which[j]===d && n.endsWith(suffix))];
    const root=joint('phalanx-proximal'),distal=joint('phalanx-distal'),tip=joint('tip');
    const axis=tip.clone().sub(distal),len=axis.length();
    axis.normalize();
    const back=new Vector3(d===0 ? sideSign*.84 : 0,0,d===0 ? .60 : 1);
    back.addScaledVector(axis,-back.dot(axis)).normalize();
    return {root,distal,axis,back,len};
  });
  const wrist=centers[names.indexOf('wrist')], width=chains[1].root.distanceTo(chains[4].root);
  const length=chains[2].root.distanceTo(wrist);
  const tissue=new Float32Array(4*position.count),a=new Uint8Array(4*position.count),b=new Uint8Array(4*position.count);
  const pt=new Vector3(),radial=new Vector3();
  for(let i=0;i<position.count;i++) {
    pt.fromBufferAttribute(position,i);
    let dominant=-1,weight=-1;
    for(let j=0;j<4;j++) {
      const w=skinWeight.getComponent(i,j);
      if(w>weight){weight=w;dominant=which[skinIndex.getComponent(i,j)];}
    }
    const at=4*i;
    tissue[at]=dominant;
    tissue[at+3]=thickness[i]/255;
    if(dominant>=0) {
      const chain=chains[dominant];
      radial.subVectors(pt,chain.distal);
      const t=radial.dot(chain.axis)/chain.len;
      radial.addScaledVector(chain.axis,-t*chain.len);
      const depth=radial.dot(chain.back);
      tissue[at+1]=smoothstep(t,.03,.38)*(1-smoothstep(t,1.28,1.52));
      // Protect the hard plate; the lateral folds and underside can displace.
      tissue[at+2]=smoothstep(t,.19,.40)*smoothstep(depth/Math.max(radial.length(),.001),.29,.70);
    }
    const x=sideSign*(pt.x-wrist.x)/width,y=(pt.y-wrist.y)/length,z=(pt.z-wrist.z)/width;
    const free=smoothstep(y,.1,.29)*(1-smoothstep(y,.88,1.08));
    const volar=free*smoothstep(-z,-.05,.14),back=free*smoothstep(z,.025,.18);
    // Thenar origin, radial abduction and forward abduction have separate bellies.
    const fields=[volar*bell(x-(.06+.28*y),.22)*bell(y-.48,.28),
      volar*bell(x-(.22+.29*y),.21)*bell(y-.57,.28),
      volar*bell(x-.40,.23)*bell(y-.39,.27),volar*bell(x+.29,.20)*bell(y-.29,.20)];
    const ray=clamp(Math.round((x/.32)+1.5),0,3);
    const tendonX=(ray-1.5)*.32*(.36+.64*y);
    const nearestGap=clamp(Math.round(x/.33),-1,1)*.33;
    const more=[free*bell(x+.46,.17)*bell(y-.65,.28),back*bell(x-tendonX,.054)*bell(y-.61,.30),
      back*bell(x-nearestGap*(.4+.6*y),.09)*bell(y-.65,.22),free*bell(x-nearestGap,.10)*bell(y-.88,.12)];
    for(let j=0;j<4;j++){a[at+j]=Math.round(255*fields[j]);b[at+j]=Math.round(255*more[j]);}
  }
  geometry.setAttribute('lsaManusTissue',new BufferAttribute(tissue,4));
  geometry.setAttribute('lsaManusPalmA',new BufferAttribute(a,4,true));
  geometry.setAttribute('lsaManusPalmB',new BufferAttribute(b,4,true));
  return width;
}

function shadeSkin(material,u) {
  const {knee,width,strength}=MANUS_ALBEDO_SHOULDER;
  material.customProgramCacheKey=()=> 'lsa-manus-skin-3';
  material.onBeforeCompile=shader=>{
    Object.assign(shader.uniforms,u);
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>',`#include <common>
        attribute vec4 lsaManusTissue,lsaManusPalmA,lsaManusPalmB;
        uniform vec4 lsaPress[5], lsaPalmPose, lsaExtension; uniform float lsaPressWidth[5];
        uniform vec3 lsaSplay; uniform float lsaRestWidth, lsaRadialSign;
        varying float vManusThickness,vManusPressure,vManusNail,vManusDistal;
        varying vec3 vWrist; uniform vec3 lsaWristPose;`)
      .replace('#include <beginnormal_vertex>',`#include <beginnormal_vertex>
        // The slanted scan cap should receive the same radial cuff normal
        // as the arm it joins. Fade into the measured skin above the wrist.
        vec3 cuffNormal=vec3(position.x,0.,lsaWristPose.z*position.z);
        float rim=smoothstep(.006,.019,length(cuffNormal))*(1.-smoothstep(.000,.021,position.y));
        if(rim>.0001) objectNormal=normalize(mix(objectNormal,normalize(cuffNormal),rim));`)
      .replace('#include <skinnormal_vertex>',`#include <skinnormal_vertex>
        int finger=int(clamp(lsaManusTissue.x,0.,4.));
        vec4 press=lsaPress[finger];
        vec3 surface=normalize(objectNormal);
        float facing=clamp(dot(surface,press.xyz),0.,1.);
        float pad=(1.-lsaManusTissue.z)*lsaManusTissue.y;
        float load=smoothstep(.14,.94,facing)*pad*press.w;
        vec3 displaced=press.xyz*(-.030*load)
          +.010*pad*press.w*exp(-pow((facing-.45)/.25,2.))*(surface-facing*press.xyz);
        objectNormal=mix(objectNormal,press.xyz*length(objectNormal),.25*load);
        vManusThickness=lsaManusTissue.w;vManusPressure=load;vManusNail=lsaManusTissue.z;
        vManusDistal=smoothstep(.001,.038,position.y);
        vWrist=vec3(lsaRadialSign*position.x,position.y,position.z)/lsaRestWidth;`)
      .replace('#include <begin_vertex>',`#include <begin_vertex>
        float px=lsaRadialSign*position.x/lsaRestWidth;
        int ray=int(clamp(floor(2.-px/.32),0.,3.));
        int gap=int(clamp(floor(1.5-px/.33),0.,2.));
        vec4 A=lsaManusPalmA,B=lsaManusPalmB;
        transformed.x+=lsaRadialSign*lsaRestWidth*(-.030*A.x*lsaPalmPose.x+.020*A.z*lsaPalmPose.z+.030*B.x*lsaPalmPose.w);
        transformed.y+=lsaRestWidth*(.012*A.x*lsaPalmPose.x-.029*B.w*lsaSplay[gap]);
        transformed.z+=lsaRestWidth*(-dot(A,vec4(.054,.044,.032,.016)*vec4(lsaPalmPose.xyz,lsaPalmPose.w))
          -.042*B.x*lsaPalmPose.w+.024*B.y*lsaExtension[ray]+.020*B.z*lsaSplay[gap]);`)
      .replace('#include <skinning_vertex>',`#include <skinning_vertex>
        transformed+=lsaPressWidth[finger]*displaced;`);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>',`#include <common>
        uniform sampler2D lsaDarkSkin; uniform float lsaSkinMix,lsaDarkReady;
        uniform vec3 lsaWristAlbedo,lsaDarkTint;
        varying float vManusThickness,vManusPressure,vManusNail,vManusDistal;
        varying vec3 vWrist; uniform vec3 lsaWristPose;`)
      .replace('#include <map_fragment>',`#include <map_fragment>
        #ifdef USE_MAP
          // The fair texture approaches red-channel clipping. Reduce that
          // channel and retain the local luminance of the artist's UV paint.
          float y=dot(diffuseColor.rgb,vec3(.2126,.7152,.0722));
          vec3 lighter=mix(diffuseColor.rgb,vec3(y),.22)*vec3(.766,.963,1.063);
          if(lsaSkinMix>0.){
            vec3 darker=lighter*lsaDarkTint;
            if(lsaDarkReady>.5){
              darker=texture2D(lsaDarkSkin,vMapUv).rgb*diffuse;
              float luma=dot(darker,vec3(.2126,.7152,.0722));
              float excess=max(0.,luma-${knee});
              darker*=1.-${strength}*excess*excess/((excess+${width})*max(luma,.001));
            }
            lighter=mix(lighter,darker,lsaSkinMix);
          }
          diffuseColor.rgb=lighter;
          diffuseColor.rgb*=vec3(1.)+vManusPressure*vec3(.030,.105,.075);
          // Linear RGB at every vertex of the published Blender forearm rim.
          diffuseColor.rgb=mix(lsaWristAlbedo,diffuseColor.rgb,vManusDistal);
        #endif`)
      .replace('#include <normal_fragment_maps>',`vec3 manusBaseNormal=normal;
        #include <normal_fragment_maps>
        normal=normalize(mix(manusBaseNormal,normal,vManusDistal));
        // Two short, oblique flexion creases, confined to the palmar wrist.
        // Filter the groove width in screen space at small viewing sizes.
        float wy=vWrist.y-.10*vWrist.x*vWrist.x;
        float footprint=fwidth(wy);
        float volar=smoothstep(.035,.18,-vWrist.z)*(1.-smoothstep(.32,.53,abs(vWrist.x)));
        float creaseWidth=.018+footprint;
        float crease1=1.-smoothstep(0.,creaseWidth,abs(wy-.16+.058*vWrist.x));
        float crease2=1.-smoothstep(0.,creaseWidth,abs(wy-.28-.043*vWrist.x));
        float folds=volar*(crease1+.50*crease2)*(1.-smoothstep(.018,.065,footprint));
        float relief=-lsaWristPose.x*(.0008+.0018*lsaWristPose.y)*folds;
        vec3 dpdx=dFdx(-vViewPosition),dpdy=dFdy(-vViewPosition);
        vec3 s=cross(dpdy,normal),t=cross(normal,dpdx);
        float det=dot(dpdx,s);
        vec3 gradient=s*dFdx(relief)+t*dFdy(relief);
        normal=normalize(normal-sign(det)*gradient/max(abs(det),1e-12));`)
      .replace('#include <aomap_fragment>',ShaderChunk.aomap_fragment.replace('aoMapIntensity +','(aoMapIntensity*vManusDistal) +'))
      .replace('#include <roughnessmap_fragment>',`#include <roughnessmap_fragment>
        float drySkin=mix(.28,1.,roughnessFactor);
        roughnessFactor=mix(.61,clamp(mix(drySkin,roughnessFactor-.025,vManusNail)-.015*vManusPressure,.29,.96),vManusDistal);`)
      .replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
        #if NUM_DIR_LIGHTS > 0
          float depth=.055*vManusThickness;
          vec3 transmittance=exp(-depth*vec3(149.,265.,402.))*smoothstep(.0003,.002,depth);
          for(int lamp=0;lamp<NUM_DIR_LIGHTS;lamp++){
            vec3 L=directionalLights[lamp].direction;
            float nl=dot(normal,L),wrap=max(0.,(nl+.28)/1.28)-max(0.,nl);
            float back=smoothstep(.05,.92,-nl)*(.45+.55*pow(max(0.,dot(-L,normalize(vViewPosition))),3.));
            reflectedLight.directDiffuse+=diffuseColor.rgb*directionalLights[lamp].color*(1.-vManusNail)*vManusDistal
              *(.20*transmittance*back+vec3(.047,.023,.013)*wrap);
          }
        #endif`);
  };
}

export function createManusSkin(mesh,thicknessBytes,side,darkTexture=null) {
  const original=mesh.material;
  const restWidth=tissueMasks(mesh,thicknessBytes,side);
  if(original.map)original.map.anisotropy=Math.max(4,original.map.anisotropy);
  if(original.normalMap)original.normalMap.anisotropy=Math.max(2,original.normalMap.anisotropy);
  const material=new MeshPhysicalMaterial({
    name:'MANUS · piel',color:original.color,map:original.map,normalMap:original.normalMap,
    normalScale:original.normalScale.clone().multiplyScalar(.56),roughnessMap:original.roughnessMap,
    aoMap:original.aoMap,aoMapIntensity:original.aoMapIntensity,metalnessMap:original.metalnessMap,
    roughness:original.roughness,metalness:original.metalness,side:original.side,ior:1.38,
    specularIntensity:.61,clearcoat:.035,clearcoatRoughness:.59,
  });
  const press=Array.from({length:5},()=>new Vector4(0,0,0,0));
  const pressureWidth=new Float32Array(5);
  const palmPose=new Vector4(),extension=new Vector4(),splay=new Vector3();
  const wristPose=new Float32Array([0,0,2.02]);
  const lightWrist=wristAlbedo(0,new Color()),darkWrist=wristAlbedo(3,new Color());
  const darkTint=new Color().setRGB(darkWrist.r/lightWrist.r,darkWrist.g/lightWrist.g,darkWrist.b/lightWrist.b);
  const u={lsaPress:{value:press},lsaPressWidth:{value:pressureWidth},lsaPalmPose:{value:palmPose},lsaExtension:{value:extension},lsaSplay:{value:splay},
    lsaWristPose:{value:wristPose},
    lsaRestWidth:{value:restWidth},lsaRadialSign:{value:side===0?1:-1},lsaDarkSkin:{value:darkTexture??original.map},
    lsaSkinMix:{value:0},lsaWristAlbedo:{value:lightWrist},lsaDarkTint:{value:darkTint},lsaDarkReady:{value:Number(Boolean(darkTexture))}};
  // The software renderer reads the same live tone and cuff as the shader.
  Object.defineProperty(material.userData,'manusSkin',{
    value:{wrist:u.lsaWristAlbedo,mix:u.lsaSkinMix,dark:darkTexture,darkTint,cuff:u.lsaWristPose},
  });
  shadeSkin(material,u);
  mesh.material=material;
  const setTone=index=>{
    u.lsaSkinMix.value=atlasToneWeight(index);
    wristAlbedo(index,u.lsaWristAlbedo.value);
  };
  const local=new Matrix4(),inverseLinear=new Matrix3(),dir=new Vector3(),across=new Vector3(),along=new Vector3(),back=new Vector3();
  const shafts=Array.from({length:4},()=>new Vector3()),next=new Vector3(),arch=new Vector3();
  return {setTone,update(points,motion,wristFrame) {
    for(const pad of press) pad.set(0,0,0,0);
    palmPose.set(0,0,0,0);extension.set(0,0,0,0);splay.set(0,0,0);
    wristPose[0]=0;wristPose[1]=0;wristPose[2]=2.02;
    if(!points?.[0] || !points[5] || !points[9] || !points[17])return;
    along.subVectors(points[9],points[0]).normalize();
    across.subVectors(points[5],points[17]);
    const width=across.length();
    if(width<1e-7)return;
    across.addScaledVector(along,-across.dot(along)).normalize();
    back.crossVectors(across,along).multiplyScalar(side===0?1:-1);
    wristPose[0]=width;
    wristPose[1]=wristFrame?.tangent ? smoothstep(wristFrame.tangent.dot(back),0,.75) : 0;
    if(wristFrame?.radii?.every(r=>r>0))wristPose[2]=(wristFrame.radii[0]/wristFrame.radii[1])**2;
    if(points[1]&&points[2]){
      dir.subVectors(points[2],points[1]).normalize();
      palmPose.x=clamp(motion?.opposition??0,0,1);
      palmPose.y=smoothstep(Math.abs(dir.dot(back)),.08,.82);
      palmPose.z=smoothstep(dir.dot(across),.25,.96)*(1-.75*palmPose.x);
    }
    if(points[13]){
      arch.copy(points[9]).add(points[13]).sub(points[5]).sub(points[17]);
      palmPose.w=clamp(Math.abs(arch.dot(back))*1.625/width,0,1);
    }
    for(let j=0;j<4;j++){
      const i=5+4*j,shaft=shafts[j].set(0,0,0);
      if(!points[i] || !points[i+1])continue;
      shaft.subVectors(points[i+1],points[i]).normalize();
      if(points[i+2])extension.setComponent(j,smoothstep(shaft.dot(along),.18,.98)*
        smoothstep(shaft.dot(next.subVectors(points[i+2],points[i+1]).normalize()),.16,.97));
      if(j && shafts[j-1].lengthSq()>.5)splay.setComponent(j-1,
        smoothstep(Math.abs(shaft.dot(across)-shafts[j-1].dot(across)),.045,.51));
    }
    inverseLinear.setFromMatrix4(local.copy(mesh.matrixWorld).invert());
    for(let j=0;j<5;j++){
      const load=clamp(motion?.pressure?.[j]??0,0,1),i=1+4*j;
      if(load<=0 || !points[i+2] || !points[i+3])continue;
      const contact=motion.padNormals?.[j]??motion.contacts?.find(c=>c.digit===j && c.phase!=='release' && c.normal)?.normal;
      if(contact?.length===3 && Array.from(contact).every(Number.isFinite))dir.fromArray(contact);
      else {
        next.subVectors(points[i+3],points[i+2]).normalize();
        dir.copy(back).negate().addScaledVector(next,back.dot(next));
      }
      if(dir.lengthSq()<1e-9)continue;
      // Pressure is dimensionless in the material; geometry displacement has
      // scene units. Convert the anatomical palm width along the support axis.
      dir.normalize().applyMatrix3(inverseLinear);
      const scale=width*dir.length();
      dir.normalize();
      press[j].set(dir.x,dir.y,dir.z,load);
      pressureWidth[j]=scale;
    }
  },dispose(){
    mesh.material=original;material.dispose();
    for(const name of ['lsaManusTissue','lsaManusPalmA','lsaManusPalmB'])mesh.geometry.deleteAttribute(name);
  }};
}
