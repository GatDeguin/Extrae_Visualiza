// Canvas renderer for devices without WebGL 2. Uses the same glTF skins, morphs,
// triangle topology, vertex colors, opacity masks and diffuse atlases as WebGL.
import * as THREE from 'three';

const clamp=THREE.MathUtils.clamp;
const pixels=new WeakMap(), caches=new WeakMap();
const tap=new Float32Array(4),ntap=new Float32Array(4);
function sample(level,u,v,out){
  const {w,h,bytes}=level,fx=(u-Math.floor(u))*w-.5,fy=(v-Math.floor(v))*h-.5;
  const ix=Math.floor(fx),iy=Math.floor(fy),ax=fx-ix,ay=fy-iy;
  const L=(ix+w)%w,R=(ix+1+w)%w,T=(iy+h)%h,B=(iy+1+h)%h;
  const a=(T*w+L)*4,b=(T*w+R)*4,c=(B*w+L)*4,d=(B*w+R)*4;
  for(let k=0;k<4;k++)out[k]=(1-ay)*(bytes[a+k]+ax*(bytes[b+k]-bytes[a+k]))+ay*(bytes[c+k]+ax*(bytes[d+k]-bytes[c+k]));
}
const temp=new THREE.Matrix4(), product=new THREE.Matrix4(), prefix=new THREE.Matrix4();
const worldToClip=new THREE.Matrix4(), lamp=new THREE.Vector3(), fillLamp=new THREE.Vector3(), edgeLamp=new THREE.Vector3(), half=new THREE.Vector3();
const lightProfiles={
  studio:  {dir:[-.58,.58,.69],fillDir:[.73,.28,.64],edgeDir:[.53,.61,-.57],ambient:.49,key:.45,fill:.13,edge:.22,color:[1,.99,.98]},
  portrait:{dir:[-.33,.47,.82],fillDir:[.50,.07,.87],edgeDir:[.48,.68,-.56],ambient:.52,key:.39,fill:.17,edge:.16,color:[1,.985,.965]},
  side:    {dir:[-.91,.38,.14],fillDir:[.65,.06,.76],edgeDir:[.47,.55,-.68],ambient:.36,key:.61,fill:.13,edge:.25,color:[1,.965,.923]},
  rim:     {dir:[.46,.53,-.70],fillDir:[-.17,.23,.96],edgeDir:[-.68,.37,-.64],ambient:.39,key:.43,fill:.28,edge:.42,color:[1,.973,.94]}
};
function unitRGB(v){return v<=.0031308?12.92*v:1.055*Math.pow(v,1/2.4)-.055}
function texData(texture){
  if(!texture?.image)return null;
  if(pixels.has(texture))return pixels.get(texture);
  const img=texture.image, scale=Math.min(1,2048/Math.max(img.width,img.height));
  const c=document.createElement('canvas');c.width=Math.max(1,Math.round(img.width*scale));c.height=Math.max(1,Math.round(img.height*scale));
  const ctx=c.getContext('2d',{willReadFrequently:true});ctx.drawImage(img,0,0,c.width,c.height);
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
function record(m){
  if(caches.has(m)){const existing=caches.get(m);existing.indices=m.geometry.index?.array;return existing}
  const g=m.geometry, a=g.attributes, count=a.position.count, components=a.color?.itemSize||0;
  const pos=attribute(a.position,3), normals=attribute(a.normal,3);
  const r={pos,normals,thickness:attribute(a._thickness||a.handThickness,1),thicknessMM:a.handThickness?55:65,uv:attribute(a.uv,2),col:attribute(a.color,components),components,
    skin:attribute(a.skinIndex,4),weight:attribute(a.skinWeight,4),count,indices:g.index?.array,
    world:new Float32Array(count*3),direction:new Float32Array(count*3),projected:new Float32Array(count*3),shade:new Float32Array(count*3),
    morphPos:(g.morphAttributes.position||[]).map(a=>attribute(a,3)),morphNorm:(g.morphAttributes.normal||[]).map(a=>attribute(a,3)),relative:g.morphTargetsRelative};
  caches.set(m,r);return r;
}
function updateWorld(m,r){
  const {pos,normals,world,direction,count,skin,weight}=r, matrices=[];
  if(skin&&m.skeleton){
    prefix.multiplyMatrices(m.matrixWorld,m.bindMatrixInverse);
    m.skeleton.bones.forEach((b,i)=>{
      temp.multiplyMatrices(b.matrixWorld,m.skeleton.boneInverses[i]).multiply(m.bindMatrix);
      matrices[i]=Float32Array.from(product.multiplyMatrices(prefix,temp).elements);
    });
  }
  const morphs=[];
  (m.morphTargetInfluences||[]).forEach((w,k)=>{if(Math.abs(w)>.00001&&r.morphPos[k])morphs.push([w,r.morphPos[k],r.morphNorm[k]])});
  for(let i=0;i<count;i++){
    const j=i*3;
    let x=pos[j],y=pos[j+1],z=pos[j+2],nx=normals?.[j]||0,ny=normals?.[j+1]||0,nz=normals?.[j+2]||0;
    for(const [w,p,n] of morphs){
      x+=w*(p[j]-(r.relative?0:pos[j]));y+=w*(p[j+1]-(r.relative?0:pos[j+1]));z+=w*(p[j+2]-(r.relative?0:pos[j+2]));
      if(n){nx+=w*(n[j]-(r.relative?0:normals[j]));ny+=w*(n[j+1]-(r.relative?0:normals[j+1]));nz+=w*(n[j+2]-(r.relative?0:normals[j+2]))}
    }
    let X=0,Y=0,Z=0,NX=0,NY=0,NZ=0;
    const skinned=matrices.length>0, limit=skinned?4:1;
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
function project(r,mat,camera,e,w,h,profile){
  const {world,direction,projected,shade}=r,rough=mat.roughness??.68;
  lamp.fromArray(profile.dir).normalize();fillLamp.fromArray(profile.fillDir).normalize();edgeLamp.fromArray(profile.edgeDir).normalize();
  for(let i=0;i<r.count;i++){
    const j=i*3,x=world[j],y=world[j+1],z=world[j+2];
    const dep=1/(e[3]*x+e[7]*y+e[11]*z+e[15]);
    projected[j]=(.5+.5*(e[0]*x+e[4]*y+e[8]*z+e[12])*dep)*w;
    projected[j+1]=(.5-.5*(e[1]*x+e[5]*y+e[9]*z+e[13])*dep)*h;projected[j+2]=dep;
    const nx=direction[j],ny=direction[j+1],nz=direction[j+2],d=nx*lamp.x+ny*lamp.y+nz*lamp.z;
    let vx=camera.position.x-x,vy=camera.position.y-y,vz=camera.position.z-z;
    const vn=1/(Math.sqrt(vx*vx+vy*vy+vz*vz)||1);vx*=vn;vy*=vn;vz*=vn;
    const facing=clamp(vx*nx+vy*ny+vz*nz,0,1);
    half.set(vx+lamp.x,vy+lamp.y,vz+lamp.z).normalize();
    const thickness=r.thickness?r.thickness[i]*r.thicknessMM:65;
    const scatter=thickness>.4?Math.max(0,-d)*Math.exp(-thickness*.13)*(.35+.65*(1-facing))*.25:0;
    const glint=Math.max(0,nx*half.x+ny*half.y+nz*half.z);
    const fill=Math.max(0,.15+.85*(nx*fillLamp.x+ny*fillLamp.y+nz*fillLamp.z));
    const edge=Math.max(0,nx*edgeLamp.x+ny*edgeLamp.y+nz*edgeLamp.z);
    const edgeLight=profile.edge*edge*(.25+.75*(1-facing)**2);
    shade[3*i]=profile.ambient+profile.key*Math.max(0,(d+.17)/1.17)+profile.fill*fill+.046*facing+.028*ny+edgeLight;
    shade[3*i+1]=(18+38*(1-rough))*Math.pow(glint,13+64*(1-rough))*Math.max(0,d+.13)*(1-.65*rough);
    shade[3*i+2]=scatter+edgeLight*.10;

  }
}
function drawTriangles(r,mat,opts){
  const {w,h,rgba,depth,ids,faces,meshId,exposure,profile}=opts;
  const {indices,projected:s,uv,col,components,shade}=r, map=texData(mat.map);
  const normalMap=mat.normalMap&&uv?texData(mat.normalMap):null;
  const roughMap=mat.roughnessMap&&uv?texData(mat.roughnessMap):null,ocular=/ojos|eyes/i.test(mat.name);
  const count=indices?indices.length:r.count, m=mat.color||{r:1,g:1,b:1};
  const tint=[unitRGB(m.r),unitRGB(m.g),unitRGB(m.b)];
  const alpha=mat.opacity??1, cutoff=mat.alphaTest||0,twoSided=mat.side===THREE.DoubleSide;
  const end=Math.min(count,opts.drawRange.start+opts.drawRange.count);
  for(let q=opts.drawRange.start;q<end;q+=3){
    const a=indices?indices[q]:q,b=indices?indices[q+1]:q+1,c=indices?indices[q+2]:q+2;
    const a3=3*a,b3=3*b,c3=3*c,ax=s[a3],ay=s[a3+1],az=s[a3+2],bx=s[b3],by=s[b3+1],bz=s[b3+2],cx=s[c3],cy=s[c3+1],cz=s[c3+2];
    const area=(bx-ax)*(cy-ay)-(by-ay)*(cx-ax);if(az<=0||bz<=0||cz<=0||Math.abs(area)<.0001||(!twoSided&&area>0))continue;
    const x1=Math.max(0,Math.ceil(Math.min(ax,bx,cx)-.5)),x2=Math.min(w-1,Math.floor(Math.max(ax,bx,cx)-.5));
    const y1=Math.max(0,Math.ceil(Math.min(ay,by,cy)-.5)),y2=Math.min(h-1,Math.floor(Math.max(ay,by,cy)-.5));if(x1>x2||y1>y2)continue;
    const waX=(by-cy)/area,waY=(cx-bx)/area,wbX=(cy-ay)/area,wbY=(ax-cx)/area;
    let atlas,relief,roughnessAtlas,lightT=0,lightB=0;
    if(map&&uv){
      const du1=uv[b*2]-uv[a*2],dv1=uv[b*2+1]-uv[a*2+1],du2=uv[c*2]-uv[a*2],dv2=uv[c*2+1]-uv[a*2+1];
      const determinant=du1*dv2-du2*dv1,footprint=Math.abs(determinant/area);
      const level=(tex)=>clamp(Math.round(.5*Math.log2(Math.max(1,footprint*tex.w*tex.h))),0,tex.levels.length-1);
      atlas=map.levels[level(map)];if(roughMap)roughnessAtlas=roughMap.levels[level(roughMap)];
      if(normalMap){
        relief=normalMap.levels[level(normalMap)];const S=r.world,h=Math.sign(determinant);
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
        const z=wa*az+wb*bz+wc*cz,j=y*w+x;if(z<=depth[j])continue;
        const A=wa*az/z,B=wb*bz/z,C=1-A-B;
        let R=255,G=255,U=255,opacity=alpha,detail=0,specScale=1;
        if(map&&uv){
          const u=A*uv[a*2]+B*uv[b*2]+C*uv[c*2],v=A*uv[a*2+1]+B*uv[b*2+1]+C*uv[c*2+1],tm=map.tr;
          const tx=tm[0]*u+tm[3]*v+tm[6],ty=tm[1]*u+tm[4]*v+tm[7];
          const fy=map.flip?1-ty:ty;sample(atlas,tx,fy,tap);R=tap[0];G=tap[1];U=tap[2];opacity*=tap[3]/255;
          if(roughnessAtlas){sample(roughnessAtlas,tx,fy,ntap);specScale=1.8-1.05*ntap[1]/255}
          if(relief){sample(relief,tx,fy,ntap);detail=.32*(lightT*mat.normalScale.x*(ntap[0]/127.5-1)+lightB*mat.normalScale.y*(ntap[1]/127.5-1))}
        }
        if(opacity<Math.max(.025,cutoff))continue;
        const bright=(A*shade[a3]+B*shade[b3]+C*shade[c3]+detail)*exposure;
        const warmth=(A*shade[a3+2]+B*shade[b3+2]+C*shade[c3+2])*exposure;
        let hi=(A*shade[a3+1]+B*shade[b3+1]+C*shade[c3+1])*specScale*exposure;
        if(ocular){
          const n=r.direction,p=r.world,camera=opts.camera.position;
          let nx=A*n[a3]+B*n[b3]+C*n[c3],ny=A*n[a3+1]+B*n[b3+1]+C*n[c3+1],nz=A*n[a3+2]+B*n[b3+2]+C*n[c3+2];
          const len=1/(Math.hypot(nx,ny,nz)||1);nx*=len;ny*=len;nz*=len;
          let vx=camera.x-A*p[a3]-B*p[b3]-C*p[c3],vy=camera.y-A*p[a3+1]-B*p[b3+1]-C*p[c3+1],vz=camera.z-A*p[a3+2]-B*p[b3+2]-C*p[c3+2];
          const vl=1/(Math.hypot(vx,vy,vz)||1);vx*=vl;vy*=vl;vz*=vl;
          const t=2*(vx*nx+vy*ny+vz*nz),rx=t*nx-vx,ry=t*ny-vy,rz=t*nz-vz;
          const key=rx*lamp.x+ry*lamp.y+rz*lamp.z,fill=rx*fillLamp.x+ry*fillLamp.y+rz*fillLamp.z;
          hi+=exposure*(178*clamp((key-.971)/.017,0,1)+66*clamp((fill-.982)/.011,0,1));
        }
        if(col&&mat.vertexColors){R*=unitRGB(A*col[a*components]+B*col[b*components]+C*col[c*components]);G*=unitRGB(A*col[a*components+1]+B*col[b*components+1]+C*col[c*components+1]);U*=unitRGB(A*col[a*components+2]+B*col[b*components+2]+C*col[c*components+2])}
        const k=4*j;
        const Rf=R*tint[0]*(bright+warmth)*profile.color[0]+hi,Gf=G*tint[1]*bright*profile.color[1]+hi,Uf=U*tint[2]*(bright-.4*warmth)*profile.color[2]+hi;
        if((mat.transparent||cutoff>0)&&opacity<.98&&rgba[k+3]){rgba[k]=opacity*Rf+(1-opacity)*rgba[k];rgba[k+1]=opacity*Gf+(1-opacity)*rgba[k+1];rgba[k+2]=opacity*Uf+(1-opacity)*rgba[k+2]}
        else{rgba[k]=Rf;rgba[k+1]=Gf;rgba[k+2]=Uf;rgba[k+3]=(mat.transparent||cutoff>0)?255*opacity:255}
        if(mat.depthWrite!==false)depth[j]=z;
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
  function render(objects,camera,{light='studio',exposure=1,poseVersion=0,moving=false,shadows=true,groundShadow=shadows,maxSize}={}){
    const cap=Number.isFinite(maxSize)&&maxSize>0?maxSize:(moving?680:1050);
    const scale=Math.min(1,cap/Math.max(fullW,fullH)),w=Math.max(1,Math.round(fullW*scale)),h=Math.max(1,Math.round(fullH*scale));
    if(!image||image.width!==w||image.height!==h){renderCanvas.width=w;renderCanvas.height=h;image=buf.createImageData(w,h);depth=new Float32Array(w*h);ids=new Uint16Array(w*h);faces=new Uint32Array(w*h)}
    image.data.fill(0);depth.fill(0);ids.fill(0);
    const profile=lightProfiles[light];const e=worldToClip.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse).elements;
    meshes=objects.slice().sort((a,b)=>Number(a.material.transparent)-Number(b.material.transparent));
    meshes.forEach((mesh,i)=>{
      const r=record(mesh);if(r.revision!==poseVersion){updateWorld(mesh,r);r.revision=poseVersion}
      project(r,mesh.material,camera,e,w,h,profile);
      drawTriangles(r,mesh.material,{w,h,rgba:image.data,depth,ids,faces,meshId:i+1,exposure,profile,camera,drawRange:mesh.geometry.drawRange});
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
