// Canvas renderer for devices without WebGL 2. Uses the same glTF skins, morphs,
// triangle topology, vertex colors, opacity masks and diffuse atlases as WebGL.
import * as THREE from './vendor/three.module.min.js';
import {manusAlbedoGain} from './manus-tone.js';

const clamp=THREE.MathUtils.clamp;
const pixels=new WeakMap(), caches=new WeakMap();
const tap=new Float32Array(4),ntap=new Float32Array(4);

export function textureMip(texture, duDx, dvDx, duDy, dvDy) {
  const ax = duDx * texture.w, ay = dvDx * texture.h;
  const bx = duDy * texture.w, by = dvDy * texture.h;
  // Area alone misses an elongated footprint at grazing angles. Use the
  // longest screen-space derivative to filter repeat patterns and scan detail.
  const footprint = Math.max(1, ax*ax + ay*ay, bx*bx + by*by);
  return clamp(Math.round(.5 * Math.log2(footprint)), 0, texture.levels.length - 1);
}

function sample(level,u,v,out,channels=4,first=0){
  const {w,h,bytes}=level,fx=(u-Math.floor(u))*w-.5,fy=(v-Math.floor(v))*h-.5;
  const ix=Math.floor(fx),iy=Math.floor(fy),ax=fx-ix,ay=fy-iy;
  const L=ix<0?w-1:ix,R=ix+1===w?0:ix+1,T=iy<0?h-1:iy,B=iy+1===h?0:iy+1;
  const a=(T*w+L)*4,b=(T*w+R)*4,c=(B*w+L)*4,d=(B*w+R)*4;
  const end=first+channels,top=1-ay;
  for(let k=first;k<end;k++)out[k]=top*(bytes[a+k]+ax*(bytes[b+k]-bytes[a+k]))+ay*(bytes[c+k]+ax*(bytes[d+k]-bytes[c+k]));
}
const temp=new THREE.Matrix4(), product=new THREE.Matrix4(), prefix=new THREE.Matrix4();
const worldToClip=new THREE.Matrix4(), lamp=new THREE.Vector3(), fillLamp=new THREE.Vector3(), edgeLamp=new THREE.Vector3(), half=new THREE.Vector3();
const cornealTangent=new THREE.Vector3(), cornealBitangent=new THREE.Vector3();
const tempEye=new THREE.Vector3(), baseEye=new THREE.Vector3();
const lightProfiles={
  studio:  {dir:[-.58,.58,.69],fillDir:[.73,.28,.64],edgeDir:[.53,.61,-.57],ambient:.49,key:.45,fill:.13,edge:.22,color:[1,.99,.98]},
  soft:    {dir:[-.50,.55,.69],fillDir:[.89,.17,.47],edgeDir:[.44,.50,-.69],ambient:.50,key:.35,fill:.18,edge:.19,color:[1,.995,.985]},
  portrait:{dir:[-.33,.47,.82],fillDir:[.50,.07,.87],edgeDir:[.48,.68,-.56],ambient:.52,key:.39,fill:.17,edge:.16,color:[1,.985,.965]},
  side:    {dir:[-.91,.38,.14],fillDir:[.65,.06,.76],edgeDir:[.47,.55,-.68],ambient:.36,key:.61,fill:.13,edge:.25,color:[1,.965,.923]},
  rim:     {dir:[.46,.53,-.70],fillDir:[-.17,.23,.96],edgeDir:[-.68,.37,-.64],ambient:.39,key:.43,fill:.28,edge:.42,color:[1,.973,.94]}
};
function unitRGB(v){return v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055}
const linearTable=Float32Array.from({length:256},(_,i)=>{
  const s=i/255;
  return s<=.04045?s/12.92:((s+.055)/1.055)**2.4;
});
const srgbTable=Float32Array.from({length:4097},(_,i)=>255*unitRGB(i/4096));
const linearChannel=value=>linearTable[(value+.5)|0];
const displayChannel=value=>srgbTable[clamp((value*4096+.5)|0,0,4096)];

function fairSkinMip(level){
  const bytes=level.bytes.slice();
  for(let i=0;i<bytes.length;i+=4){
    const r=linearTable[bytes[i]],g=linearTable[bytes[i+1]],b=linearTable[bytes[i+2]];
    const neutral=.22*(.2126*r+.7152*g+.0722*b);
    bytes[i]=displayChannel((.78*r+neutral)*.766);
    bytes[i+1]=displayChannel((.78*g+neutral)*.963);
    bytes[i+2]=displayChannel((.78*b+neutral)*1.063);
  }
  return {...level,bytes};
}

function texData(texture){
  if(!texture?.image)return null;
  if(pixels.has(texture))return pixels.get(texture);
  const img=texture.image, scale=Math.min(1,2048/Math.max(img.width,img.height));
  const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));
  const ctx=c.getContext('2d',{willReadFrequently:true});
  if(texture.isDataTexture){
    if(img.data?.BYTES_PER_ELEMENT!==1||img.data.length!==img.width*img.height*4)return null;
    const source=document.createElement('canvas');source.width=img.width;source.height=img.height;
    const bytes=new Uint8ClampedArray(img.data.buffer,img.data.byteOffset,img.data.byteLength);
    source.getContext('2d').putImageData(new ImageData(bytes,img.width,img.height),0,0);
    ctx.drawImage(source,0,0,c.width,c.height);
  } else ctx.drawImage(img,0,0,c.width,c.height);
  texture.updateMatrix();
  const levels=[];let last=c;
  while(true){
    const dc=last.getContext('2d',{willReadFrequently:true});levels.push({bytes:dc.getImageData(0,0,last.width,last.height).data,w:last.width,h:last.height});
    if(Math.min(last.width,last.height)<=16)break;
    const smaller=document.createElement('canvas');smaller.width=Math.max(1,last.width>>1);smaller.height=Math.max(1,last.height>>1);
    const sc=smaller.getContext('2d',{willReadFrequently:true});sc.imageSmoothingQuality='high';sc.drawImage(last,0,0,smaller.width,smaller.height);last=smaller;
  }
  const out={levels,w:c.width,h:c.height,flip:texture.flipY,tr:texture.matrix.elements};
  pixels.set(texture,out);return out;
}
function attribute(a,size,fallback=0){
  if(!a)return null;
  if(!a.normalized&&!a.isInterleavedBufferAttribute&&a.itemSize===size)return a.array;
  const out=new Float32Array(a.count*size);
  for(let v=0;v<a.count;v++)for(let k=0;k<size;k++)out[v*size+k]=k<a.itemSize?a.getComponent(v,k):fallback;
  return out;
}

function updateIndexedVertices(r,index,range){
  const indices=index?.array;
  if(!r.skin || !indices) {
    if(r.vertices)r.revision=undefined;
    r.vertices=null;
    r.indices=indices;
    return;
  }
  const start=range.start,end=Math.min(indices.length,start+range.count);
  if(r.index===index && r.indices===indices && r.indexVersion===index.version && r.start===start && r.end===end)return;
  r.index=index;r.indices=indices;r.indexVersion=index.version;r.start=start;r.end=end;
  r.revision=undefined;
  // The dense index generally uses every vertex. Sparse tiers benefit from
  // walking only the referenced vertices, keeping their original indices.
  if(end-start>=5.5*r.count){r.vertices=null;return}
  const seen=r.seen??=new Uint8Array(r.count),used=r.used??=new Uint32Array(r.count);
  seen.fill(0);
  let total=0;
  const limit=Math.min(indices.length,start+3*Math.ceil(Math.max(0,end-start)/3));
  for(let i=start;i<limit;i++){
    const vertex=indices[i];
    if(vertex<r.count&&!seen[vertex]){seen[vertex]=1;used[total++]=vertex}
  }
  r.vertices=total===r.count?null:used.subarray(0,total);
}

function record(m){
  const g=m.geometry, a=g.attributes, count=a.position.count, components=a.color?.itemSize||0;
  const existing=caches.get(m);
  if(existing?.geometry===g && existing.positionAttribute===a.position && existing.normalAttribute===a.normal &&
    existing.uvAttribute===a.uv && existing.colorAttribute===a.color && existing.skinAttribute===a.skinIndex &&
    existing.weightAttribute===a.skinWeight && existing.skeleton===m.skeleton){
    if(existing.positionVersion!==a.position.version || existing.normalVersion!==a.normal?.version){
      existing.pos=attribute(a.position,3);existing.normals=attribute(a.normal,3);
      existing.positionVersion=a.position.version;existing.normalVersion=a.normal?.version;
      existing.revision=undefined;
    }
    updateIndexedVertices(existing,g.index,g.drawRange);
    return existing;
  }
  const pos=attribute(a.position,3), normals=attribute(a.normal,3);
  const r={geometry:g,positionAttribute:a.position,normalAttribute:a.normal,uvAttribute:a.uv,colorAttribute:a.color,
    skinAttribute:a.skinIndex,weightAttribute:a.skinWeight,skeleton:m.skeleton,
    positionVersion:a.position.version,normalVersion:a.normal?.version,
    pos,normals,thickness:attribute(a._thickness||a.handThickness,1),thicknessMM:a.handThickness?55:65,uv:attribute(a.uv,2),col:attribute(a.color,components),components,
    distal:m.material.userData.manusSkin?Float32Array.from({length:count},(_,i)=>THREE.MathUtils.smoothstep(pos[i*3+1],.001,.038)):null,
    skin:attribute(a.skinIndex,4),weight:attribute(a.skinWeight,4),count,matrices:[],
    world:new Float32Array(count*3),direction:new Float32Array(count*3),projected:new Float32Array(count*3),shade:new Float32Array(count*3),
    morphPos:(g.morphAttributes.position||[]).map(a=>attribute(a,3)),morphNorm:(g.morphAttributes.normal||[]).map(a=>attribute(a,3)),relative:g.morphTargetsRelative};
  updateIndexedVertices(r,g.index,g.drawRange);
  caches.set(m,r);return r;
}
function updateWorld(m,r){
  const {pos,normals,world,direction,count,skin,weight,matrices,vertices}=r;
  const cuff=m.material.userData.manusSkin?.cuff.value[2];
  if(skin&&m.skeleton){
    prefix.multiplyMatrices(m.matrixWorld,m.bindMatrixInverse);
    m.skeleton.bones.forEach((b,i)=>{
      temp.multiplyMatrices(b.matrixWorld,m.skeleton.boneInverses[i]).multiply(m.bindMatrix);
      const dest=matrices[i]??=new Float32Array(16);
      dest.set(product.multiplyMatrices(prefix,temp).elements);
    });
  }
  const morphs=[];
  (m.morphTargetInfluences||[]).forEach((w,k)=>{if(Math.abs(w)>.00001&&r.morphPos[k])morphs.push([w,r.morphPos[k],r.morphNorm[k]])});
  const skinned=matrices.length>0, limit=skinned?4:1, n=vertices?.length??count;
  for(let slot=0;slot<n;slot++){
    const i=vertices?vertices[slot]:slot;
    const j=i*3;
    let x=pos[j],y=pos[j+1],z=pos[j+2],nx=normals?.[j]||0,ny=normals?.[j+1]||0,nz=normals?.[j+2]||0;
    for(const [w,p,n] of morphs){
      x+=w*(p[j]-(r.relative?0:pos[j]));y+=w*(p[j+1]-(r.relative?0:pos[j+1]));z+=w*(p[j+2]-(r.relative?0:pos[j+2]));
      if(n){nx+=w*(n[j]-(r.relative?0:normals[j]));ny+=w*(n[j+1]-(r.relative?0:normals[j+1]));nz+=w*(n[j+2]-(r.relative?0:normals[j+2]))}
    }
    if(cuff && pos[j+1]<.021){
      const across=pos[j], front=cuff*pos[j+2];
      const radius=Math.hypot(across,front);
      const blend=THREE.MathUtils.smoothstep(radius,.006,.019)*(1-THREE.MathUtils.smoothstep(pos[j+1],0,.021));
      if(blend>.0001){
        nx=nx*(1-blend)+blend*across/radius;
        ny*=1-blend;
        nz=nz*(1-blend)+blend*front/radius;
      }
    }
    let X=0,Y=0,Z=0,NX=0,NY=0,NZ=0;
    for(let k=0;k<limit;k++){
      const s=i*4+k,w=skinned?weight[s]:1;if(w<=0)continue;
      const a=skinned?matrices[skin[s]]:m.matrixWorld.elements;
      X+=w*(a[0]*x+a[4]*y+a[8]*z+a[12]);Y+=w*(a[1]*x+a[5]*y+a[9]*z+a[13]);Z+=w*(a[2]*x+a[6]*y+a[10]*z+a[14]);
      NX+=w*(a[0]*nx+a[4]*ny+a[8]*nz);NY+=w*(a[1]*nx+a[5]*ny+a[9]*nz);NZ+=w*(a[2]*nx+a[6]*ny+a[10]*nz);
    }
    world[j]=X;world[j+1]=Y;world[j+2]=Z;const inv=1/(Math.sqrt(NX*NX+NY*NY+NZ*NZ)||1);
    direction[j]=NX*inv;direction[j+1]=NY*inv;direction[j+2]=NZ*inv;
  }
}

const defaultTransmittance=Math.exp(-65*.13);
function project(r,mat,camera,e,w,h,profile){
  const {world,direction,projected,shade,vertices}=r,rough=mat.roughness??.68;
  const n=vertices?.length??r.count, ortho=camera.isOrthographicCamera;
  const amplitude=18+38*(1-rough),exponent=13+64*(1-rough),specular=1-.65*rough;
  for(let slot=0;slot<n;slot++){
    const i=vertices?vertices[slot]:slot;
    const j=i*3,x=world[j],y=world[j+1],z=world[j+2];
    const dep=1/(e[3]*x+e[7]*y+e[11]*z+e[15]);
    projected[j]=(.5+.5*(e[0]*x+e[4]*y+e[8]*z+e[12])*dep)*w;
    projected[j+1]=(.5-.5*(e[1]*x+e[5]*y+e[9]*z+e[13])*dep)*h;
    projected[j+2]=ortho ? 1-(e[2]*x+e[6]*y+e[10]*z+e[14]) : dep;
    const nx=direction[j],ny=direction[j+1],nz=direction[j+2],d=nx*lamp.x+ny*lamp.y+nz*lamp.z;
    let vx=camera.position.x-x,vy=camera.position.y-y,vz=camera.position.z-z;
    const vn=1/(Math.sqrt(vx*vx+vy*vy+vz*vz)||1);vx*=vn;vy*=vn;vz*=vn;
    const facing=clamp(vx*nx+vy*ny+vz*nz,0,1);
    half.set(vx+lamp.x,vy+lamp.y,vz+lamp.z).normalize();
    const thickness=r.thickness?r.thickness[i]*r.thicknessMM:65;
    const scatter=d<0&&thickness>.4
      ? -d*(r.thickness?Math.exp(-thickness*.13):defaultTransmittance)*(.35+.65*(1-facing))*.25:0;
    const glint=Math.max(0,nx*half.x+ny*half.y+nz*half.z);
    const fill=Math.max(0,.15+.85*(nx*fillLamp.x+ny*fillLamp.y+nz*fillLamp.z));
    const edge=Math.max(0,nx*edgeLamp.x+ny*edgeLamp.y+nz*edgeLamp.z);
    const edgeLight=profile.edge*edge*(.25+.75*(1-facing)**2);
    shade[3*i]=profile.ambient+profile.key*Math.max(0,(d+.17)/1.17)+profile.fill*fill+.046*facing+.028*ny+edgeLight;
    shade[3*i+1]=amplitude*Math.pow(glint,exponent)*Math.max(0,d+.13)*specular;
    shade[3*i+2]=scatter+edgeLight*.10;

  }
}
function drawTriangles(r,mat,opts){
  const {w,h,rgba,depth,ids,faces,meshId,exposure,profile,camera}=opts;
  const {indices,projected:s,uv,col,components,shade}=r, map=texData(mat.map);
  const textured=map&&uv, palette=mat.vertexColors&&col, ortho=camera.isOrthographicCamera;
  const gaze=uv && mat.userData.avatarGaze, iris=gaze && texData(mat.userData.avatarIris);
  const lidLight=mat.userData.avatarLidLight?.value??1;
  const medialSign=mat.userData.avatarEyeMedial??0, smoothstep=THREE.MathUtils.smoothstep;
  const cloth=mat.userData.avatarFabric;
  const tile=Boolean(cloth?.texture);
  const textile=(tile || cloth?.detail>0) && opts.fabric && texData(cloth.texture??opts.knit);
  const fabric=textile && opts.fabric;
  const fabricChannel=tile?0:cloth?.channel??0;
  const uScale=tile?5:14*(cloth?.scale??1), vScale=tile?4:uScale;
  const normalMap=mat.normalMap&&uv?texData(mat.normalMap):null;
  const hand=r.distal&&map&&uv&&mat.userData.manusSkin;
  const darkMix=hand?hand.mix.value:0;
  const dark=darkMix>0?texData(hand.dark):null;
  const fallback=hand&&hand.darkTint;
  const cuff=hand&&hand.wrist.value;
  const fairLevels=hand&&(map.fairLevels??=map.levels.map(()=>null));
  const roughMap=mat.roughnessMap&&uv?texData(mat.roughnessMap):null,ocular=/ojos|eyes/i.test(mat.name);
  const count=indices?indices.length:r.count, m=mat.color||{r:1,g:1,b:1};
  const tint=[unitRGB(m.r),unitRGB(m.g),unitRGB(m.b)];
  const alpha=mat.opacity??1, cutoff=mat.alphaTest||0,twoSided=mat.side===THREE.DoubleSide;
  const minimumOpacity=Math.max(.025,cutoff), blend=mat.transparent||cutoff>0;
  const testDepth=mat.depthTest!==false, writeDepth=mat.depthWrite!==false;
  if(alpha<minimumOpacity)return;
  const end=Math.min(count,opts.drawRange.start+opts.drawRange.count);
  for(let q=opts.drawRange.start;q<end;q+=3){
    const a=indices?indices[q]:q,b=indices?indices[q+1]:q+1,c=indices?indices[q+2]:q+2;
    const a3=3*a,b3=3*b,c3=3*c,ax=s[a3],ay=s[a3+1],az=s[a3+2],bx=s[b3],by=s[b3+1],bz=s[b3+2],cx=s[c3],cy=s[c3+1],cz=s[c3+2];
    const area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);if(az<=0||bz<=0||cz<=0||Math.abs(area)<.0001||(!twoSided&&area>0))continue;
    const x1=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)),x2=Math.min(w-1,Math.floor(Math.max(ax,bx,cx)-.5));
    const y1=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y2=Math.min(h-1,Math.floor(Math.max(ay,by,cy)-.5));if(x1>x2||y1>y2)continue;
    const waX=(by-cy)/area,waY=(cx-bx)/area,wbX=(cy-ay)/area,wbY=(ax-cx)/area;
    let atlas,darkAtlas,relief,roughnessAtlas,weave,clothAxis=0,lightT=0,lightB=0;
    let irisEdge=.015;
    if(gaze?.z>.001){
      const duA=uv[2*a]-uv[2*c],duB=uv[2*b]-uv[2*c],dvA=uv[2*a+1]-uv[2*c+1],dvB=uv[2*b+1]-uv[2*c+1];
      const alongX=Math.hypot(duA*waX+duB*wbX,dvA*waX+dvB*wbX);
      const alongY=Math.hypot(duA*waY+duB*wbY,dvA*waY+dvB*wbY);
      irisEdge=clamp(Math.max(alongX,alongY)/gaze.z,.015,.13);
      const orientation=Math.sign(duA*dvB-duB*dvA), world=r.world;
      cornealTangent.fromArray(world,a3).sub(tempEye.fromArray(world,c3)).multiplyScalar(dvB)
        .addScaledVector(tempEye.fromArray(world,b3).sub(baseEye.fromArray(world,c3)),-dvA).normalize().multiplyScalar(orientation);
      cornealBitangent.copy(tempEye).multiplyScalar(duA)
        .addScaledVector(tempEye.fromArray(world,a3).sub(baseEye),-duB).normalize().multiplyScalar(orientation);
    }
    const caDistal=hand?r.distal[c]:1;
    const aDistal=hand?r.distal[a]-caDistal:0,bDistal=hand?r.distal[b]-caDistal:0;
    const varyDistal=caDistal!==1||aDistal!==0||bDistal!==0;
    if(fabric){
      const x=Math.abs(fabric[a3]+fabric[b3]+fabric[c3]),z=Math.abs(fabric[a3+2]+fabric[b3+2]+fabric[c3+2]);
      clothAxis=Number(x>z)*2;
      const duA=fabric[a3+clothAxis]-fabric[c3+clothAxis],duB=fabric[b3+clothAxis]-fabric[c3+clothAxis];
      const dvA=fabric[a3+1]-fabric[c3+1],dvB=fabric[b3+1]-fabric[c3+1];
      weave=textile.levels[textureMip(textile,
        uScale*(duA*waX+duB*wbX),vScale*(dvA*waX+dvB*wbX),
        uScale*(duA*waY+duB*wbY),vScale*(dvA*waY+dvB*wbY))];
    }
    if(textured){
      const du1=uv[b*2]-uv[a*2],dv1=uv[b*2+1]-uv[a*2+1],du2=uv[c*2]-uv[a*2],dv2=uv[c*2+1]-uv[a*2+1];
      const determinant=du1*dv2-du2*dv1;
      const ux=-(du2*waX+(du2-du1)*wbX),uy=-(du2*waY+(du2-du1)*wbY);
      const vx=-(dv2*waX+(dv2-dv1)*wbX),vy=-(dv2*waY+(dv2-dv1)*wbY);
      const tr=map.tr;
      const duDx=tr[0]*ux+tr[3]*vx,dvDx=tr[1]*ux+tr[4]*vx;
      const duDy=tr[0]*uy+tr[3]*vy,dvDy=tr[1]*uy+tr[4]*vy;
      const mip=textureMip(map,duDx,dvDx,duDy,dvDy);
      atlas=map.levels[mip];
      if(fairLevels)atlas=fairLevels[mip]??=fairSkinMip(atlas);
      if(dark)darkAtlas=dark.levels[textureMip(dark,duDx,dvDx,duDy,dvDy)];
      if(roughMap)roughnessAtlas=roughMap.levels[textureMip(roughMap,duDx,dvDx,duDy,dvDy)];
      if(normalMap){
        relief=normalMap.levels[textureMip(normalMap,duDx,dvDx,duDy,dvDy)];
        const S=r.world,h=Math.sign(determinant);
        const x1=S[b3]-S[a3],y1=S[b3+1]-S[a3+1],z1=S[b3+2]-S[a3+2],x2=S[c3]-S[a3],y2=S[c3+1]-S[a3+1],z2=S[c3+2]-S[a3+2];
        const tx=x1*dv2-x2*dv1,ty=y1*dv2-y2*dv1,tz=z1*dv2-z2*dv1,bx=x2*du1-x1*du2,by=y2*du1-y1*du2,bz=z2*du1-z1*du2;
        lightT=h*(tx*lamp.x+ty*lamp.y+tz*lamp.z)/(Math.hypot(tx,ty,tz)||1);
        lightB=h*(bx*lamp.x+by*lamp.y+bz*lamp.z)/(Math.hypot(bx,by,bz)||1);
      }
    }
    let rowA=waX*(x1+.5-cx)+waY*(y1+.5-cy),rowB=wbX*(x1+.5-cx)+wbY*(y1+.5-cy);
    for(let y=y1;y<=y2;y++,rowA+=waY,rowB+=wbY){
      let wa=rowA,wb=rowB;
      for(let x=x1;x<=x2;x++,wa+=waX,wb+=wbX){
        const wc=1-wa-wb;if(wa<-.00001||wb<-.00001||wc<-.00001)continue;
        const z=wa*az+wb*bz+wc*cz,j=y*w+x;if(testDepth&&z<=depth[j])continue;
        const A=ortho?wa:wa*az/z, B=ortho?wb:wb*bz/z,C=1-A-B;
        let R=255,G=255,U=255,opacity=alpha,detail=0,specScale=1,cornealU=0,cornealV=0;
        if(textured){
          const u=A*uv[a*2]+B*uv[b*2]+C*uv[c*2],v=A*uv[a*2+1]+B*uv[b*2+1]+C*uv[c*2+1],tm=map.tr;
          const tx=tm[0]*u+tm[3]*v+tm[6],ty=tm[1]*u+tm[4]*v+tm[7];
          const fy=map.flip?1-ty:ty;sample(atlas,tx,fy,tap);R=tap[0];G=tap[1];U=tap[2];opacity*=tap[3]/255;
          if(opacity<minimumOpacity)continue;
          if(roughnessAtlas){sample(roughnessAtlas,tx,fy,ntap,1,1);specScale=1.8-1.05*ntap[1]/255}
          if(relief){sample(relief,tx,fy,ntap,2);detail=.32*(lightT*mat.normalScale.x*(ntap[0]/127.5-1)+lightB*mat.normalScale.y*(ntap[1]/127.5-1))}
          // Most hand triangles are entirely distal with the base tone.
          // Only sample and mix the extra skin channels where they contribute.
          if(varyDistal||darkMix>0){
            const d=varyDistal?clamp(caDistal+A*aDistal+B*bDistal,0,1):1;
            const c=1-d;
            const light=d*(1-darkMix),darkWeight=d*darkMix;
            const red=linearChannel(R),green=linearChannel(G),blue=linearChannel(U);
            if(darkAtlas){
              sample(darkAtlas,tx,dark.flip?1-ty:ty,ntap,3);
              const dr=linearChannel(ntap[0]),dg=linearChannel(ntap[1]),db=linearChannel(ntap[2]);
              const shadow=darkWeight*manusAlbedoGain(.2126*dr+.7152*dg+.0722*db);
              R=displayChannel(cuff.r*c+light*red+shadow*dr);
              G=displayChannel(cuff.g*c+light*green+shadow*dg);
              U=displayChannel(cuff.b*c+light*blue+shadow*db);
            }else{
              R=displayChannel(cuff.r*c+(light+darkWeight*fallback.r)*red);
              G=displayChannel(cuff.g*c+(light+darkWeight*fallback.g)*green);
              U=displayChannel(cuff.b*c+(light+darkWeight*fallback.b)*blue);
            }
            detail*=d;
            specScale=1+d*(specScale-1);
          }
        }
        if(weave){
          const u=uScale*(A*fabric[a3+clothAxis]+B*fabric[b3+clothAxis]+C*fabric[c3+clothAxis]);
          const v=vScale*(A*fabric[a3+1]+B*fabric[b3+1]+C*fabric[c3+1]);
          sample(weave,u,textile.flip?1-v:v,tap,tile?4:1,fabricChannel);
          const grain=tile?1+(tap[3]/255-.5)*.13*cloth.detail:1+(tap[fabricChannel]/255-.5)*.25*cloth.detail;
          R*=tile?tap[0]/255*grain:grain;G*=tile?tap[1]/255*grain:grain;U*=tile?tap[2]/255*grain:grain;
        }
        if(gaze){
          const u=A*uv[a*2]+B*uv[b*2]+C*uv[c*2],v=A*uv[a*2+1]+B*uv[b*2+1]+C*uv[c*2+1];
          const medial=smoothstep(2*u*medialSign,-.1,.7);
          const corner=smoothstep(Math.abs(u),.32,.52)*(.23+.36*medial);
          const lidShade=1-.13*smoothstep(Math.abs(v),.032,.135);
          let red=(.59-.22*corner)*lidShade,green=(.57-.35*corner)*lidShade,blue=(.53-.331*corner)*lidShade;
          if(gaze.z>.001){
            const x=(u-gaze.x)/gaze.z,y=(v-gaze.y)/gaze.z,d=Math.hypot(x,y);
            const dome=.43*(1-smoothstep(d,.75,1.22));
            cornealU=dome*x;cornealV=dome*y;
            const coverage=1-smoothstep(d,1-irisEdge,1+irisEdge);
            if(coverage>0){
              const angle=Math.atan2(y,x);
              let grain;
              if(iris){
                sample(iris.levels[0],angle/(2*Math.PI),(.5+17*Math.min(d,1))/18,tap,3);
                grain=.68+2.2*(.2126*tap[0]+.7152*tap[1]+.0722*tap[2])/255;
              }else{
                grain=1+.12*Math.sin(27*angle+9*d);
              }
              grain+=(1-grain)*smoothstep(irisEdge,.038,.11);
              const collarette=.46*(1-smoothstep(Math.abs(d-.52),.018,.135));
              const ring=smoothstep(d,.81,1)*.94, fibre=grain*(1-ring);
              const pupil=smoothstep(d,.36-irisEdge,.36+irisEdge);
              const ir=(.121+.045*collarette)*fibre+.023*ring;
              const ig=(.079+.027*collarette)*fibre+.018*ring;
              const ib=(.046+.007*collarette)*fibre+.015*ring;
              red+=coverage*(.008+(ir-.008)*pupil-red);
              green+=coverage*(.006+(ig-.006)*pupil-green);
              blue+=coverage*(.005+(ib-.005)*pupil-blue);
            }
          }
          R*=unitRGB(red*lidLight);G*=unitRGB(green*lidLight);U*=unitRGB(blue*lidLight);
        }
        const bright=(A*shade[a3]+B*shade[b3]+C*shade[c3]+detail)*exposure;
        const warmth=(A*shade[a3+2]+B*shade[b3+2]+C*shade[c3+2])*exposure;
        let hi=(A*shade[a3+1]+B*shade[b3+1]+C*shade[c3+1])*specScale*exposure;
        if(ocular||gaze){
          const n=r.direction,p=r.world,viewer=camera.position;
          let nx=A*n[a3]+B*n[b3]+C*n[c3],ny=A*n[a3+1]+B*n[b3+1]+C*n[c3+1],nz=A*n[a3+2]+B*n[b3+2]+C*n[c3+2];
          if(gaze?.z>.001){
            nx+=cornealU*cornealTangent.x+cornealV*cornealBitangent.x;
            ny+=cornealU*cornealTangent.y+cornealV*cornealBitangent.y;
            nz+=cornealU*cornealTangent.z+cornealV*cornealBitangent.z;
          }
          const len=1/(Math.hypot(nx,ny,nz)||1);nx*=len;ny*=len;nz*=len;
          let vx,vy,vz;
          if(gaze&&ortho){
            const axes=camera.matrixWorld.elements;
            vx=axes[8];vy=axes[9];vz=axes[10];
          }else{
            vx=viewer.x-A*p[a3]-B*p[b3]-C*p[c3];vy=viewer.y-A*p[a3+1]-B*p[b3+1]-C*p[c3+1];vz=viewer.z-A*p[a3+2]-B*p[b3+2]-C*p[c3+2];
            const vl=1/(Math.hypot(vx,vy,vz)||1);vx*=vl;vy*=vl;vz*=vl;
          }
          const t=2*(vx*nx+vy*ny+vz*nz),rx=t*nx-vx,ry=t*ny-vy,rz=t*nz-vz;
          const key=rx*lamp.x+ry*lamp.y+rz*lamp.z,fill=rx*fillLamp.x+ry*fillLamp.y+rz*fillLamp.z;
          if(gaze){
            hi+=exposure*lidLight*(99*smoothstep(key,.980,.999)+20*smoothstep(key,.94,.995)+38*smoothstep(fill,.980,.999));
          }else{
            hi+=exposure*(178*clamp((key-.971)/.017,0,1)+66*clamp((fill-.982)/.011,0,1));
          }
        }
        if(palette){
          R*=unitRGB(A*palette[a*components]+B*palette[b*components]+C*palette[c*components]);
          G*=unitRGB(A*palette[a*components+1]+B*palette[b*components+1]+C*palette[c*components+1]);
          U*=unitRGB(A*palette[a*components+2]+B*palette[b*components+2]+C*palette[c*components+2]);
        }
        const k=4*j;
        const Rf=R*tint[0]*(bright+warmth)*profile.color[0]+hi,Gf=G*tint[1]*bright*profile.color[1]+hi,Uf=U*tint[2]*(bright-.4*warmth)*profile.color[2]+hi;
        if(blend&&opacity<.98&&rgba[k+3]){rgba[k]=opacity*Rf+(1-opacity)*rgba[k];rgba[k+1]=opacity*Gf+(1-opacity)*rgba[k+1];rgba[k+2]=opacity*Uf+(1-opacity)*rgba[k+2]}
        else{rgba[k]=Rf;rgba[k+1]=Gf;rgba[k+2]=Uf;rgba[k+3]=blend?255*opacity:255}
        if(writeDepth)depth[j]=z;
        ids[j]=meshId;faces[j]=q/3;
      }
    }
  }
}
// Screen-space contact shading, scaled in metres. Subtracting the local depth
// gradient prevents smooth cheeks and the side of the torso from self-darkening.
const aoTaps=[[1,0],[-1,0],[0,1],[0,-1],[.71,.71],[-.71,.71],[.71,-.71],[-.71,-.71]];
function contactShading(bytes,z,w,h,fov){
  const projected=h/(2*Math.tan(fov*Math.PI/360));
  for(let y=2;y<h-2;y++)for(let x=2;x<w-2;x++){
    const i=y*w+x,zi=z[i];if(!zi)continue;
    const d=1/zi, radius=clamp(projected*.027/d,2,32),dx=z[i+1]&&z[i-1]?(1/z[i+1]-1/z[i-1])*.5:0,dy=z[i+w]&&z[i-w]?(1/z[i+w]-1/z[i-w])*.5:0;
    let total=0;
    for(const [a,b] of aoTaps){const sx=Math.round(radius*a),sy=Math.round(radius*b);if(x+sx<0||x+sx>=w||y+sy<0||y+sy>=h)continue;
      const sampleZ=z[i+sy*w+sx];if(!sampleZ)continue;const delta=d-1/sampleZ+clamp(dx*sx+dy*sy,-.015,.015);
      if(delta>.0015&&delta<.075)total+=Math.min(1,(delta-.0015)/.012)*(1-delta/.075);
    }
    const shadow=1-.32*total/aoTaps.length,j=i*4;bytes[j]*=shadow;bytes[j+1]*=shadow;bytes[j+2]*=shadow;
  }
}
export function createCanvasRenderer(canvas){
  const ctx=canvas.getContext('2d',{alpha:true}), renderCanvas=document.createElement('canvas'),buf=renderCanvas.getContext('2d');
  let image,depth,ids,faces,meshes=[],fullW=1,fullH=1;
  function setSize(w,h){fullW=w;fullH=h;canvas.width=w;canvas.height=h}
  function render(objects,camera,{light='studio',lighting,knit,exposure=1,poseVersion=0,moving=false,shadows=true,groundShadow=shadows,maxSize}={}){
    const cap=Number.isFinite(maxSize)&&maxSize>0?maxSize:(moving?680:1050);
    const scale=Math.min(1,cap/Math.max(fullW,fullH)),w=Math.max(1,Math.round(fullW*scale)),h=Math.max(1,Math.round(fullH*scale));
    if(!image||image.width!==w||image.height!==h){renderCanvas.width=w;renderCanvas.height=h;image=buf.createImageData(w,h);depth=new Float32Array(w*h);ids=new Uint16Array(w*h);faces=new Uint32Array(w*h)}
    image.data.fill(0);depth.fill(0);ids.fill(0);
    const profile=lighting??lightProfiles[light];
    lamp.fromArray(profile.dir).normalize();fillLamp.fromArray(profile.fillDir).normalize();edgeLamp.fromArray(profile.edgeDir).normalize();
    const e=worldToClip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements;
    meshes=objects.slice().sort((a,b)=>Number(a.material.transparent)-Number(b.material.transparent)||a.renderOrder-b.renderOrder);
    meshes.forEach((mesh,i)=>{
      const r=record(mesh);if(r.revision!==poseVersion){updateWorld(mesh,r);r.revision=poseVersion}
      project(r,mesh.material,camera,e,w,h,profile);
      const fabric=mesh.geometry.getAttribute('aAvatarFabric')?.array;
      drawTriangles(r,mesh.material,{w,h,rgba:image.data,depth,ids,faces,meshId:i+1,exposure,profile,camera,fabric,knit,drawRange:mesh.geometry.drawRange});
    });
    if(shadows&&!moving)contactShading(image.data,depth,w,h,camera.fov);
    buf.putImageData(image,0,0);ctx.clearRect(0,0,fullW,fullH);
    const floor=new THREE.Vector3(0,.002,0).project(camera);
    if(groundShadow&&floor.z>=-1&&floor.z<1){
      const sw=Math.min(fullW*.32,fullH*.56/camera.position.distanceTo(new THREE.Vector3(0,.7,0)));
      ctx.save();ctx.translate((floor.x+1)*.5*fullW,(1-floor.y)*.5*fullH);ctx.scale(sw,Math.max(3,sw*.14));const shade=ctx.createRadialGradient(0,0,0,0,0,1);shade.addColorStop(0,'rgba(12,19,19,.35)');shade.addColorStop(1,'rgba(12,19,19,0)');ctx.fillStyle=shade;ctx.fillRect(-1,-1,2,2);ctx.restore();
    }
    ctx.drawImage(renderCanvas,0,0,fullW,fullH);
  }
  function pick(nx,ny){
    if(!image)return null;
    const j=clamp(Math.floor(ny*image.height),0,image.height-1)*image.width+clamp(Math.floor(nx*image.width),0,image.width-1),id=ids[j];
    return id?{object:meshes[id-1],faceIndex:faces[j]}:null;
  }
  return {setSize,render,pick};
}
