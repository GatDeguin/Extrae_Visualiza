// Hand surface detail lives in the rest pose, so ridges follow the actual skin weights.
// The UV masks complement the authored skin atlas and preserve the nail finish in glTF.

const TONE_NAMES = ['Claro','Natural','Oliva','Profundo'];
const FINISHES = {matte:[1,.64],natural:[.91,.78],satin:[.71,.92]};

const SAT = x => Math.max(0,Math.min(1,x));
const smooth = (a,b,x) => { const t=SAT((x-a)/(b-a)); return t*t*(3-2*t); };
function noiseHash(x,y,seed) {
  let n = Math.imul(x,1597334677) ^ Math.imul(y,3812015801) ^ Math.imul(seed,1103515245);
  n = Math.imul(n ^ (n>>>15),2246822519);
  return ((n ^ (n>>>13)) >>> 0) / 4294967296;
}
function repeatNoise(x,y,frequency,seed,size) {
  const xx=x/size*frequency, yy=y/size*frequency;
  const i=Math.floor(xx), j=Math.floor(yy);
  const a=smooth(0,1,xx-i), b=smooth(0,1,yy-j);
  const x1=(i+1)%frequency, y1=(j+1)%frequency;
  const c00=noiseHash(i,j,seed), c10=noiseHash(x1,j,seed);
  const c01=noiseHash(i,y1,seed), c11=noiseHash(x1,y1,seed);
  return (c00+(c10-c00)*a)*(1-b)+(c01+(c11-c01)*a)*b;
}
let tileBytes;
function makeSkinTile(THREE) {
  const size=256;
  if (!tileBytes) {
    tileBytes=new Uint8Array(size*size*4);
    const pores=new Float32Array(size*size), furrows=new Float32Array(size*size);
    // Asymmetric shallow pores with a slight raised rim.
    for(let i=0;i<1150;i++){
      const x=noiseHash(i,0,41)*size,y=noiseHash(i,0,42)*size;
      const r=.48+noiseHash(i,0,43)*1.5, opacity=.3+noiseHash(i,0,44)*.7;
      for(let dy=-4; dy<=4; dy++) for(let dx=-4; dx<=4; dx++){
        const px=Math.floor(x)+dx, py=Math.floor(y)+dy;
        const xx=(px+.5-x)/r, yy=(py+.5-y)/(r*1.38);
        const d=xx*xx+yy*yy;
        const h=(Math.exp(-d*1.6)-.19*Math.exp(-Math.pow(Math.sqrt(d)-1.13,2)*9))*opacity;
        const j=((py+size)%size)*size+(px+size)%size;
        pores[j]=Math.max(pores[j],h);
      }
    }
    // Short directional surface furrows form irregular polygons between the pores.
    for(let i=0;i<1650;i++){
      const x=noiseHash(i,1,61)*size, y=noiseHash(i,1,62)*size;
      const angle=(i%2===0?.56:2.36)+(noiseHash(i,1,63)-.5)*.87;
      const length=2.2+Math.pow(noiseHash(i,1,64),1.5)*10;
      const dx=Math.cos(angle)*length,dy=Math.sin(angle)*length;
      for(let py=Math.floor(Math.min(y,y+dy)-1);py<=Math.ceil(Math.max(y,y+dy)+1);py++){
        for(let px=Math.floor(Math.min(x,x+dx)-1);px<=Math.ceil(Math.max(x,x+dx)+1);px++){
          const vx=px+.5-x,vy=py+.5-y;
          const t=SAT((vx*dx+vy*dy)/(length*length));
          const d2=(vx-t*dx)**2+(vy-t*dy)**2;
          const v=Math.exp(-2.9*d2)*(.24+.76*Math.sin(Math.PI*t));
          const j=((py+size)%size)*size+(px+size)%size;
          furrows[j]=Math.max(furrows[j],v);
        }
      }
    }
    for(let y=0;y<size;y++) for(let x=0;x<size;x++){
      const j=y*size+x, g=noiseHash(x,y,3);
      const n1=repeatNoise(x,y,4,10,size),n2=repeatNoise(x,y,9,12,size);
      const n3=repeatNoise(x,y,29,14,size), n4=repeatNoise(x,y,57,16,size);
      const c=n1*.39+n2*.34+n3*.19+n4*.08;
      const mel=repeatNoise(x,y,5,21,size)*.37+repeatNoise(x,y,13,23,size)*.40+repeatNoise(x,y,39,25,size)*.23;
      tileBytes[4*j]=Math.round(255*SAT(.60+(n3-.5)*.23+(n4-.5)*.15+(g-.5)*.07-pores[j]*.53-furrows[j]*.24));
      tileBytes[4*j+1]=Math.round(255*SAT(c));
      tileBytes[4*j+2]=Math.round(255*SAT(mel));
      tileBytes[4*j+3]=Math.round(255*SAT(.36+pores[j]*.55+furrows[j]*.16+(n4-.5)*.27));
    }
  }
  const tex=new THREE.DataTexture(tileBytes,size,size,THREE.RGBAFormat);
  tex.name='Skin pores, microfurrows and pigmentation';
  tex.wrapS=tex.wrapT=THREE.RepeatWrapping;
  tex.magFilter=THREE.LinearFilter;
  tex.minFilter=THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps=true;
  tex.needsUpdate=true;
  return tex;
}

const OPTICS_COMMON=`vec4 hsTexture(vec3 p, vec3 n){
  vec3 w=n*n;w=w*w;
  w/=max(dot(w,vec3(1.)),.0001);
  return texture2D(hsTile,p.zy)*w.x+texture2D(hsTile,p.xz+vec2(.31,.73))*w.y+texture2D(hsTile,p.xy+vec2(.67,.19))*w.z;
}
vec3 hsBump(vec3 surf,vec3 baseN,float dh){
  vec3 sx=dFdx(surf),sy=dFdy(surf);
  vec3 tx=dFdx(hsPos),ty=dFdy(hsPos);
  float scale=sqrt((dot(sx,sx)+dot(sy,sy))/max(1e-15,dot(tx,tx)+dot(ty,ty)));
  vec3 r1=cross(sy,baseN),r2=cross(baseN,sx);
  float det=dot(sx,r1);
  vec3 grad=sign(det)*scale*(dFdx(dh)*r1+dFdy(dh)*r2);
  return normalize(max(abs(det),1e-22)*baseN-grad);
}
`;

const ATLAS_BLEND=[0,.38,.72,1];

function makeCanvas(width,height){
  // A regular Canvas also works with the standalone Three GLTFExporter.
  const c=document.createElement('canvas');
  c.width=width;c.height=height;
  return c;
}
function readAtlas(texture,w,h){
  const c=makeCanvas(w,h),ctx=c.getContext('2d',{willReadFrequently:true});
  ctx.drawImage(texture.image,0,0,w,h);
  return ctx.getImageData(0,0,w,h).data;
}
let s2l,l2s;
function prepareTransferTables(){
  if(s2l)return;
  s2l=Float32Array.from({length:256},(_,i)=>{const x=i/255;return x<.04045?x/12.92:((x+.055)/1.055)**2.4;});
  l2s=Uint8Array.from({length:16385},(_,i)=>{const x=i/16384;return Math.round(255*(x<=.0031308?12.92*x:1.055*x**(1/2.4)-.055));});
}
function makeToneMap(THREE,base,a,b,w,h,tonalIndex){
  const canvas=makeCanvas(w,h),ctx=canvas.getContext('2d');
  const image=ctx.createImageData(w,h), target=image.data, t=ATLAS_BLEND[tonalIndex];
  const hueLight=[.835,1.018,1.10], hueDark=[1.025,1.00,1.012];
  // The fair atlas is strongly saturated and close to red-channel clipping.
  // Transfer each original to scene-linear color, adapt the fair skin chroma,
  // then mix the two observed skin patterns. Nails and palm retain their own color.
  for(let i=0;i<a.length;i+=4){
    const ar=s2l[a[i]],ag=s2l[a[i+1]],ab=s2l[a[i+2]];
    const br=s2l[b[i]],bg=s2l[b[i+1]],bb=s2l[b[i+2]];
    const la=.2126*ar+.7152*ag+.0722*ab;
    const r=((ar*.83+la*.17)*hueLight[0])*(1-t)+br*hueDark[0]*t;
    const g=((ag*.83+la*.17)*hueLight[1])*(1-t)+bg*hueDark[1]*t;
    const bl=((ab*.83+la*.17)*hueLight[2])*(1-t)+bb*hueDark[2]*t;
    target[i]=l2s[Math.min(16384,Math.round(r*16384))];
    target[i+1]=l2s[Math.min(16384,Math.round(g*16384))];
    target[i+2]=l2s[Math.min(16384,Math.round(bl*16384))];
    target[i+3]=a[i+3];
  }
  ctx.putImageData(image,0,0);
  const map=new THREE.CanvasTexture(canvas);
  map.name='Albedo '+TONE_NAMES[tonalIndex];
  map.colorSpace=THREE.SRGBColorSpace;map.flipY=base.flipY;
  map.wrapS=base.wrapS;map.wrapT=base.wrapT;map.anisotropy=Math.max(4,base.anisotropy||1);
  map.channel=base.channel||0;map.offset.copy(base.offset);map.repeat.copy(base.repeat);
  map.center.copy(base.center);map.rotation=base.rotation;
  map.needsUpdate=true;
  return map;
}

/**
 * Preserve the author's albedo, normal and ORM maps for the UV-mapped XR meshes.
 * Await loading darkTexture before calling. The returned .skin can be shared by
 * both hands. Calling setTone actually bakes the active albedo into .map, so the
 * appearance and the UV paint are preserved by a standard glTF 2.0 export.
 * Optional microDetail=false uses an entirely standard glTF PBR material.
 */
export function createAtlasHandMaterial(THREE,original,darkTexture,options={}){
  const originalMap=original.map;
  if(!originalMap)throw new Error('El material del modelo necesita un mapa de albedo.');
  const zones=options.zones??original.clearcoatMap??null;
  const skin=new THREE.MeshPhysicalMaterial({
    name:'HandSkin',color:0xffffff,map:originalMap,
    normalMap:original.normalMap,roughnessMap:original.roughnessMap,aoMap:original.aoMap,
    roughness:.91,metalness:0,aoMapIntensity:.72,
    clearcoat:zones ? .37 : 0,clearcoatMap:zones,clearcoatRoughness:.23,
    ior:1.42,specularIntensity:.78,
  });
  if(original.normalScale)skin.normalScale.set(Math.sign(original.normalScale.x||1)*.42,Math.sign(original.normalScale.y||1)*.42);
  const maps=[],micro=options.microDetail===false?null:makeSkinTile(THREE);
  let lightPixels,darkPixels;
  const w=originalMap.image.width,h=originalMap.image.height;
  if(darkTexture?.image){
    try{
      prepareTransferTables();
      lightPixels=readAtlas(originalMap,w,h);darkPixels=readAtlas(darkTexture,w,h);
    }catch(err){
      console.warn('Se usará el albedo original del modelo.',err);
    }
  }
  function setTone(index){
    const i=Math.max(0,Math.min(3,Math.round(index)))||0;
    if(lightPixels&&darkPixels){
      maps[i] ||= makeToneMap(THREE,originalMap,lightPixels,darkPixels,w,h,i);
      skin.map=maps[i];skin.color.set(0xffffff);
    }else{
      skin.map=i===3&&darkTexture?.image?darkTexture:originalMap;
      skin.color.set([0xf3f4f5,0xded8cc,0xafa79b,0x887b75][i]);
      if(skin.map===darkTexture)skin.color.set(0xffffff);
    }
    skin.userData.toneIndex=i;
  }
  function setFinish(key){
    const [roughness,specular]=FINISHES[key]??FINISHES.natural;
    skin.roughness=roughness;
    skin.specularIntensity=specular;
  }
  if(micro){
    skin.customProgramCacheKey=()=> 'hand-atlas-zones-v2-'+Boolean(zones);
    skin.onBeforeCompile=shader=>{
      shader.uniforms.hsTile={value:micro};
      if(zones)shader.uniforms.hsZones={value:zones};
      shader.vertexShader=shader.vertexShader
        .replace('#include <common>','#include <common>\nattribute float handThickness; varying vec3 hsPos; varying vec3 hsRestNormal; varying float hsThickness;')
        .replace('#include <begin_vertex>','#include <begin_vertex>\nhsPos=position/.083; hsRestNormal=normal; hsThickness=handThickness;');
      const localFunctions=(zones?'uniform sampler2D hsZones;\n':'')+OPTICS_COMMON;
      shader.fragmentShader=shader.fragmentShader
        .replace('#include <common>','#include <common>\nuniform sampler2D hsTile; varying vec3 hsPos; varying vec3 hsRestNormal; varying float hsThickness;\n'+localFunctions)
        .replace('#include <color_fragment>',`#include <color_fragment>
vec4 hsMicro=hsTexture(hsPos*5.7,normalize(hsRestNormal));
vec3 hsRegion=${zones?'texture2D(hsZones,vMapUv).rgb':'vec3(0.,0.,.5)'};
float hsPoreWeight=(1.-.96*hsRegion.r)*(1.-.72*hsRegion.g);
float hsHeight=(hsMicro.r-.55)*.00050*hsPoreWeight;
diffuseColor.rgb*=1.+(hsMicro.b-.5)*vec3(.024,.031,.037)*hsPoreWeight;
`)
        .replace('#include <normal_fragment_maps>','#include <normal_fragment_maps>\nnormal=hsBump(-vViewPosition,normal,hsHeight);')
        .replace('#include <lights_fragment_end>',`#include <lights_fragment_end>
#if NUM_DIR_LIGHTS > 0
  // One-pass approximation to thin tissue transmission. The seven-ray anatomical
  // thickness is in meters. Red light travels farther than green and blue.
  float hsDistance=0.055*hsThickness;
  vec3 hsTransmission=exp(-hsDistance*vec3(149.,265.,402.))*smoothstep(.0003,.002,hsDistance);
  for(int hsL=0;hsL<NUM_DIR_LIGHTS;hsL++){
    float hsBack=smoothstep(.04,.93,-dot(normal,directionalLights[hsL].direction));
    float hsAlign=.45+.55*pow(max(0.,dot(-directionalLights[hsL].direction,normalize(vViewPosition))),3.);
    reflectedLight.directDiffuse+=.28*diffuseColor.rgb*(1.-.56*hsRegion.r)*directionalLights[hsL].color*hsTransmission*hsBack*hsAlign;
  }
#endif
`);
    };
  }
  setTone(options.tone??1);
  return {skin,setTone,setFinish,dispose(){skin.dispose();for(const m of maps)m?.dispose();micro?.dispose();}};
}

/** Encoded thickness is 0–55 mm, measured on the original POSITION accessor. */
export function attachHandThickness(THREE, geometry, bytes){
  const values=new Uint8Array(bytes);
  if(values.length!==geometry.attributes.position.count)throw Error('El mapa de espesor no corresponde a esta mano.');
  geometry.setAttribute('handThickness',new THREE.BufferAttribute(values,1,true));
}
