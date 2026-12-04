import {BufferAttribute, BufferGeometry, InstancedBufferAttribute, Vector3} from './vendor/three/three.module.min.js';

// Stations around both joints and the fingertip carry the silhouette. Keep
// every angular vertex, including all twenty vertices at the palm socket.
const DISTANT_RINGS = [-.375,-.125,0,.125,.25,.5,.8125,.9375,1,1.125,1.375,1.6875,1.875,2,
  2.125,2.375,2.625,2.75,2.875,2.9375,2.96875,3];
const MID_RINGS = [...DISTANT_RINGS,-.25,.0625,.375,.625,.75,.875,1.0625,1.25,1.5,1.75,1.9375,
  2.0625,2.25,2.5,2.6875,2.8125,2.90625,2.988];

export function digitIndices(levels, rings, original, flipped, socketLevel) {
  const sides = rings[0].length;
  if (sides !== 20 || !rings.every(ring => ring.length === sides)) return [original];
  const caps = [];
  const endVertices = new Set([...rings[0], ...rings.at(-1)]);
  for (let t = 0; t < original.length; t += 3) {
    if (endVertices.has(original[t]) && endVertices.has(original[t+1]) && endVertices.has(original[t+2])) {
      caps.push(original[t],original[t+1],original[t+2]);
    }
  }
  function decimate(stations) {
    const selected = new Set(stations.map(station => {
      const y=station===.8125 && socketLevel===.75 ? socketLevel : station;
      let nearest = 0;
      for (let r = 1; r < levels.length; r++) if (Math.abs(levels[r]-y) < Math.abs(levels[nearest]-y)) nearest = r;
      return nearest;
    }));
    const indices = [];
    let previous;
    for (const r of [...selected].sort((a,b) => a-b)) {
      const ring = rings[r];
      if (previous) for (let j = 0; j < sides; j++) {
        const k = (j+1) % sides;
        const a = previous[j], b = previous[k], c = ring[j], d = ring[k];
        if (flipped) indices.push(b,c,d,b,a,c);
        else indices.push(b,d,c,b,c,a);
      }
      previous = ring;
    }
    return new original.constructor([...indices,...caps]);
  }
  return [original, decimate(MID_RINGS), decimate(DISTANT_RINGS)];
}

// Rebuild only normals sharing a triangle with a moved vertex. Summation
// follows index order to match the full-buffer reference at region boundaries.
export function patchNormals(points,normals,index,count,moved,neighbors) {
  if (!neighbors) {
    neighbors=Array.from({length:moved.length},()=>[]);
    for (let i=0;i<count;i+=3) for(let j=0;j<3;j++) neighbors[index[i+j]].push(i);
  }
  for (let v=0;v<moved.length;v++) {
    if (!(moved[v]&1)) continue;
    for(const i of neighbors[v]) for(let j=0;j<3;j++) moved[index[i+j]]|=2;
  }
  for(let v=0;v<moved.length;v++) {
    if (!(moved[v]&2)) continue;
    const at=3*v;
    let nx=0,ny=0,nz=0;
    for(const i of neighbors[v]) {
      const a=3*index[i],b=3*index[i+1],c=3*index[i+2];
      const x=points[c]-points[b],y=points[c+1]-points[b+1],z=points[c+2]-points[b+2];
      const u=points[a]-points[b],w=points[a+1]-points[b+1],q=points[a+2]-points[b+2];
      nx=Math.fround(nx+(y*q-z*w));
      ny=Math.fround(ny+(z*u-x*q));
      nz=Math.fround(nz+(x*w-y*u));
    }
    const inverse=1/(Math.sqrt(nx*nx+ny*ny+nz*nz)||1);
    normals[at]=nx*inverse; normals[at+1]=ny*inverse; normals[at+2]=nz*inverse;
  }
  return neighbors;
}

// Relax the posed skin across the first web and knuckle roots. Positive
// cotangent weights account for the very unequal triangles at each branch.
// The wrist opening and each terminal cross-section are Dirichlet boundaries.
export function palmFairing(rest, socket, triangles) {
  if (!socket) return null;
  const count = rest.count, edge = Array.from({length:count},()=>new Map());
  const a=new Vector3(), b=new Vector3(), c=new Vector3(), cross=new Vector3();
  for(let i=0;i<triangles.length;i+=3) for(let j=0;j<3;j++) {
    const v=triangles[i+j], u=triangles[i+(j+1)%3], opposite=triangles[i+(j+2)%3];
    c.fromBufferAttribute(rest,opposite);
    a.fromBufferAttribute(rest,v).sub(c); b.fromBufferAttribute(rest,u).sub(c);
    const area=cross.crossVectors(a,b).length();
    if(area<1e-9) continue;
    const cot=a.dot(b)/area;
    edge[v].set(u,(edge[v].get(u)||0)+cot);
    edge[u].set(v,(edge[u].get(v)||0)+cot);
  }
  const vertices=[],offsets=[0],adjacent=[],weights=[],strengths=[];
  const smooth=t=>{t=Math.min(1,Math.max(0,t)); return t*t*(3-2*t);};
  for(let v=0;v<count;v++) {
    const x=rest.getX(v), y=rest.getY(v), fit=socket.getY(v);
    const radial=smooth((x-.04)/.33)*smooth((y-.025)/.16);
    const crown=smooth((y-.62)/.19);
    const strength=Math.max(radial,crown)*(1-smooth((fit-.85)/.149));
    if(strength<.001) continue;
    const neighbors=[...edge[v]].filter(([,weight])=>weight>0);
    const sum=neighbors.reduce((s,[,weight])=>s+weight,0);
    if(!sum) continue;
    vertices.push(v); strengths.push(.83*strength);
    for(const [u,weight] of neighbors) {adjacent.push(3*u); weights.push(weight/sum);}
    offsets.push(adjacent.length);
  }
  const scratch=new Float32Array(count*3);
  return (source,out,passes=8)=>{
    out.set(source); scratch.set(source);
    let read=out,write=scratch;
    for(let pass=0;pass<passes;pass++) {
      for(let k=0;k<vertices.length;k++) {
        const at=3*vertices[k], t=strengths[k];
        let x=0,y=0,z=0;
        for(let j=offsets[k];j<offsets[k+1];j++) {
          const u=adjacent[j], w=weights[j];
          x+=w*read[u]; y+=w*read[u+1]; z+=w*read[u+2];
        }
        write[at]=read[at]+t*(x-read[at]); write[at+1]=read[at+1]+t*(y-read[at+1]);
        write[at+2]=read[at+2]+t*(z-read[at+2]);
      }
      const swap=read; read=write; write=swap;
    }
    if(read!==out) out.set(read);
  };
}

const DEFAULT_NAIL_PROFILES = [
  [-.19,-.10,.04,.03,.78,1.15], [0,.02,.09,.05,.82,.67], [.045,-.035,.07,.065,.79,.77],
  [.10,.055,.13,.085,.84,.47], [.18,.12,.18,.115,.88,.25],
];

// Sample both sides of the authored shell, particularly the outermost two
// rows. Keep the original surface normals so small moving highlights persist.
function reducedNail(source) {
  if (source.attributes.position.count !== 18*40 || source.index?.count !== 1436*3) return source.clone();
  const rows = [0,4,8,9,13,17], sides = 20, vertices = [], index = [];
  for (const row of rows) for (let j = 0; j < sides; j++) vertices.push(40*row+2*j);
  for (let r = 1; r < rows.length; r++) for (let j = 0; j < sides; j++) {
    const k = (j+1)%sides, a = (r-1)*sides+j, b = (r-1)*sides+k, c = r*sides+j, d = r*sides+k;
    index.push(a,c,d,a,d,b);
  }
  const last = (rows.length-1)*sides;
  for (let j = 1; j < sides-1; j++) index.push(0,j,j+1,last,last+j+1,last+j);
  const geometry = new BufferGeometry();
  for (const [name,attribute] of Object.entries(source.attributes)) {
    const values = new Float32Array(vertices.length * attribute.itemSize);
    for (let v = 0; v < vertices.length; v++) {
      for (let c = 0; c < attribute.itemSize; c++) values[v*attribute.itemSize+c] = attribute.getComponent(vertices[v],c);
    }
    geometry.setAttribute(name, new BufferAttribute(values, attribute.itemSize));
  }
  geometry.setIndex(index);
  return geometry;
}

export function nailGeometry(source, capacity, reduced) {
  const geometry = reduced ? reducedNail(source) : source.clone();
  geometry.setAttribute('lsaPlateShape', new InstancedBufferAttribute(new Float32Array(4*capacity), 4));
  geometry.setAttribute('lsaPlateFinish', new InstancedBufferAttribute(new Float32Array(3*capacity), 3));
  return geometry;
}

export function setNailProfile(geometry, instance, digit, profiles, quality) {
  const p = profiles?.[digit] ?? DEFAULT_NAIL_PROFILES[digit] ?? DEFAULT_NAIL_PROFILES[1];
  geometry.attributes.lsaPlateShape.setXYZW(instance,p[0],p[1],p[2],p[3]);
  geometry.attributes.lsaPlateFinish.setXYZ(instance,p[4],p[5],quality);
}

export function nailFinish(material) {
  material.roughness = .37;
  material.customProgramCacheKey = () => 'lsa-keratin-4';
  material.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 lsaPlateShape;
        attribute vec3 lsaPlateFinish;
        varying vec2 vPlate;
        varying vec3 vPlateFinish;`)
      .replace('#include <beginnormal_vertex>', `#include <beginnormal_vertex>
        float base = max(0.,-position.y), tip = max(0.,position.y);
        float taper = 1.-lsaPlateShape.z*pow(base,1.6)-lsaPlateShape.w*pow(tip,1.7);
        float taperY = 1.6*lsaPlateShape.z*pow(base,.6)-1.7*lsaPlateShape.w*pow(tip,.7);
        float heightX = -2.*lsaPlateShape.x*position.x;
        float heightY = -1.8*lsaPlateShape.y*pow(tip,.8)+.3*base*base;
        objectNormal.x = (objectNormal.x-heightX*objectNormal.z)/taper;
        objectNormal.y -= position.x*taperY*objectNormal.x+heightY*objectNormal.z;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vPlate = position.xy; vPlateFinish = lsaPlateFinish;
        transformed.x *= taper;
        transformed.z -= lsaPlateShape.x*position.x*position.x+lsaPlateShape.y*pow(tip,1.8)+.10*base*base*base;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec2 vPlate; varying vec3 vPlateFinish;')
      .replace('#include <color_fragment>', `#include <color_fragment>
        float nx = vPlate.x, ny = vPlate.y, nx2 = nx*nx;
        float aa = max(.045,fwidth(ny));
        float edge = smoothstep(vPlateFinish.x-aa,vPlateFinish.x+aa,ny+.13*nx2);
        float moon = (1.-smoothstep(-.63-aa,-.63+aa,ny+.34*nx2))*exp(-2.52*nx2)*vPlateFinish.y;
        float sx=(abs(nx)-.87)/.15, sy=ny+.06;
        float fold=exp(-sx*sx-1.6*sy*sy);
        // Retain the material tint and the short nail's cooler bed.
        float nailBed=exp(-3.*nx2-2.6*(ny-.12)*(ny-.12));
        float cuticle=exp(-110.*pow(ny+.89-.18*nx2,2.))*(1.-smoothstep(.65,1.,abs(nx)));
        diffuseColor.rgb = diffuse*(vec3(.62,.365,.319) + edge*vec3(.205,.342,.282)
          + moon*vec3(.037,.138,.122) - fold*vec3(.065,.068,.050)
          + nailBed*vec3(.052,-.012,-.005) + cuticle*vec3(.050,.056,.041));
      `)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        float line = (61.+8.*vPlateFinish.y)*nx+.62*sin(3.1*ny);
        float ridges = cos(line)*(1.-smoothstep(.45,2.75,fwidth(line)))*vPlateFinish.z;
        roughnessFactor = clamp(roughnessFactor+.041*ridges+.098*edge+.048*fold+.10*cuticle,.27,.58);`);
  };
  return material;
}

// Pair palmar/dorsal points near each eminence and the central pad. Their
// posed midpoint and thickness follow both the wrist and the metacarpal arch.
export function palmOccluders(template,positions) {
  const samples=[[-.33,.53],[.39,.47],[.02,.68]].map(([x,y])=>{
    let volar=-1,dorsal=-1,a=Infinity,b=Infinity;
    for(let i=0;i<template.count;i++) {
      const error=(template.getX(i)-x)**2+(template.getY(i)-y)**2;
      const z=template.getZ(i);
      if(z<-.04 && error<a) {volar=i;a=error;}
      if(z>.04 && error<b) {dorsal=i;b=error;}
    }
    return [volar,dorsal];
  });
  const out=new Float32Array(12);
  return (visible,width)=>{
    for(const [i,[lo,hi]] of samples.entries()) {
      const at=i*4;
      out[at+3]=0;
      if(!visible || width<=0 || lo<0 || hi<0) continue;
      let span2=0;
      for(let c=0;c<3;c++) {
        const a=positions[3*lo+c],b=positions[3*hi+c];
        out[at+c]=(a+b)/2; span2+=(a-b)**2;
      }
      out[at+3]=Math.min(width*.2,Math.sqrt(span2)*.5);
    }
    return out;
  };
}

const emptyPads = () => ({value: new Float32Array(23*4)});
export function prepareContact(contact = {}) {
  contact.width ??= {value: 1};
  contact.closeup ??= {value: 1};
  contact.pads ??= {value: new Float32Array(15*4)};
  contact.external ??= emptyPads();
  contact.externalCount ??= {value: 0};
  contact.cup ??= {value: 0};
  contact.quality ??= {value: 1};
  contact.pigment ??= {value: 1};
  contact.relief ??= {value: 1};
  contact.roughnessVariation ??= {value: 1};
  contact.flexion ??= {value: new Float32Array(15)};
  contact.lastDigitDirection ??= new Float32Array(15).fill(NaN);
  return contact;
}

const OCCLUSION = `
float lsaBlock(vec3 point, vec3 direction, vec4 pad) {
  vec3 delta = pad.xyz-point;
  float rad2=pad.w*pad.w, d2=dot(delta,delta);
  if (rad2<=0. || d2>7.84*rad2) return 0.;
  float facing = smoothstep(-.18,.84,dot(direction,delta)*inversesqrt(max(d2,1e-10)));
  return facing*(1.-smoothstep(.55*rad2,7.84*rad2,d2))*min(1.,rad2/max(d2,1e-10));
}`;

export function handSkinShader(material, texture, contact, digit) {
  const c = prepareContact(contact);
  material.customProgramCacheKey = () => 'lsa-hand-surface-4';
  material.onBeforeCompile = shader => {
    Object.assign(shader.uniforms, {
      lsaHandMap:{value:texture}, lsaPad:c.pads, lsaExternal:c.external, lsaExternalCount:c.externalCount,
      lsaHandWidth:c.width, lsaCloseup:c.closeup, lsaCup:c.cup, lsaQuality:c.quality, lsaDigit:{value:digit},
      lsaPigment:c.pigment, lsaRelief:c.relief, lsaRoughness:c.roughnessVariation,
      lsaFlexion:c.flexion,
    });
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
        attribute vec4 lsaHandSkin;
        attribute vec2 lsaHostFinger;
        varying vec4 vHandSkin;
        varying float vHandOcclusion;
        uniform float lsaCloseup, lsaQuality;
        uniform int lsaExternalCount;
        uniform vec4 lsaPad[15], lsaExternal[23];
        ${OCCLUSION}`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
        vHandSkin=lsaHandSkin;
        float blocked=0.;
        if (lsaCloseup>0. && lsaQuality>.15) for (int i=0;i<15;i++) {
          if (lsaQuality<.55 && i%3!=2) continue;
          float other=i/3==int(lsaHostFinger.x*4.+.5) ? 1.-lsaHostFinger.y : 1.;
          if(other>0.) blocked+=other*lsaBlock(position,normal,lsaPad[i]);
        }
        float outsideShadow=0.;
        for (int i=0;i<23;i++) {
          if (i>=lsaExternalCount) break;
          outsideShadow+=lsaBlock(position,normal,lsaExternal[i]);
        }
        vHandOcclusion=min(.42,.57*lsaCloseup*blocked+.48*outsideShadow);`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
        uniform sampler2D lsaHandMap;
        uniform float lsaHandWidth,lsaCup,lsaDigit,lsaQuality,lsaPigment,lsaRelief,lsaRoughness;
        uniform vec3 lsaFlexion[5];
        varying vec4 vHandSkin;
        varying float vHandOcclusion;
        float lsaSq(float x) {return x*x;}
        float lsaBand(float phase) {return cos(phase)*(1.-smoothstep(.55,2.65,fwidth(phase)));}
        float lsaCrease(float y,float width) {
          float w=max(width,fwidth(y));
          return exp(-y*y/(w*w))*width/w;
        }`)
      .replace('#include <color_fragment>', `#include <color_fragment>
        vec3 volar=texture2D(lsaHandMap,vHandSkin.xy).rgb;
        vec3 back=texture2D(lsaHandMap,vHandSkin.xy+vec2(.5,0.)).rgb;
        float backWeight=vHandSkin.z, strength=vHandSkin.w, volarWeight=(1.-backWeight)*strength;
        vec3 pigment=mix(volar,back,backWeight)-vec3(.5);
        // Remove low-frequency illumination baked into the reference. Keep
        // local chroma and attenuate luminance so the scene lights cast relief.
        float luminance=dot(pigment,vec3(.2126,.7152,.0722));
        pigment-=vec3(.34*luminance);
        // Keep the resting atlas subtle enough that a straight phalanx is
        // continuous in silhouette and colour even under grazing light.
        float density=lsaDigit>=0. ? mix(1.18,1.60,backWeight) : mix(1.28,1.76,backWeight);
        diffuseColor.rgb*=exp2(pigment*(density*strength*lsaPigment));
        // A quarter of the measured, green-normalized palm/dorsum chroma
        // shift on clip _21032021_66. Exposure stays in the scene lights.
        diffuseColor.rgb*=vec3(1.)+lsaPigment*volarWeight*vec3(-.049,0.,.049);
        bool isDigit=lsaDigit>=0.;
        vec2 skinUV=vec2((2.*vHandSkin.x-.018)/.964,(.985-(2.*vHandSkin.y-(isDigit?1.:0.)))/.97);
        float lateral=skinUV.x-.5, t=skinUV.y;
        float thin=isDigit ? smoothstep(.82,.99,t) : smoothstep(.34,.5,abs(lateral))*(1.-smoothstep(.85,1.,t));
        if(!isDigit) thin=max(thin,.66*exp(-60.*lsaSq(lateral-.33)-80.*lsaSq(t-.68)));
        float microHeight=0., ridge=0., pores=0., fold=0.,fixedCrease=0.;
        float perfusion=isDigit ? volarWeight*(.23+.77*smoothstep(.76,.91,t)) :
          volarWeight*(.83*exp(-68.*lsaSq(lateral-.22)-20.*lsaSq(t-.42))
          +.70*exp(-74.*lsaSq(lateral+.31)-18.*lsaSq(t-.41))
          +.42*exp(-76.*lsaSq(t-.82))*(.70+.30*cos(19.*lateral)));
        diffuseColor.rgb*=vec3(1.)+lsaPigment*perfusion*vec3(.092,-.089,-.046);
        if(lsaQuality>.14) {
          if(isDigit) {
            // A rotated, offset whorl on each pulp, measured in local rest space.
            vec2 pulp=vec2(lateral,(t-.88)*4.2);
            float turn=.68*sin(1.72*lsaDigit+.6), ct=cos(turn),st=sin(turn);
            pulp=mat2(ct,-st,st,ct)*pulp+vec2(.05*sin(lsaDigit*2.),.035);
            float phase=(158.+7.*lsaDigit)*sqrt(.001+.72*pulp.x*pulp.x+1.22*pulp.y*pulp.y)+1.7*pulp.y;
            ridge=lsaBand(phase)*volarWeight*smoothstep(.77,.87,t);
            vec3 flex=lsaFlexion[int(clamp(lsaDigit,0.,4.))];
            float pip=exp(-lsaSq((t-.407)/.046)),dip=exp(-lsaSq((t-.704)/.037));
            float knucklePhase=t*(355.+11.*lsaDigit)+19.*lateral*lateral+2.*sin(10.*lateral+.8*lsaDigit);
            float shortFold=1.-smoothstep(.19,.45,abs(lateral));
            // Dorsal folds unfurl as the PIP stretches. Only a fixed volar
            // hinge line remains when open. Compression adds shorter offset pleats.
            float backFold=.47*(pip*(1.-.78*flex.y)+dip*(1.-.82*flex.z))*backWeight*lsaBand(knucklePhase);
            float arc=.014*lateral+.067*lateral*lateral;
            float primary=lsaCrease(t-.407-arc,.0045)+.76*lsaCrease(t-.704-arc,.004);
            float pleats=flex.y*lsaCrease(t-.387-arc+.008*lateral,.0045)
              +.78*flex.z*lsaCrease(t-.689-arc-.009*lateral,.0037);
            fixedCrease=(.50*primary+.60*pleats)*shortFold*volarWeight;
            fold=(backFold-volarWeight*(.44*primary+.93*pleats))*shortFold;
          } else {
            float depth=mix(.36,1.22,lsaCup), breadth=mix(.016,.008,lsaCup);
            float upper=lsaCrease(t-.72+.15*lateral+.28*lateral*lateral,breadth);
            float lower=lsaCrease(t-.55-.22*lateral+.16*lateral*lateral,breadth);
            float thenar=lsaCrease(lateral-.12+.65*lsaSq(t-.42)+.25*(t-.42),breadth*1.4);
            float ends=smoothstep(.1,.3,t)*(1.-smoothstep(.66,.82,t));
            float upperEnds=smoothstep(-.47,-.35,lateral)*(1.-smoothstep(.21,.38,lateral));
            float lowerEnds=smoothstep(-.43,-.22,lateral)*(1.-smoothstep(.32,.49,lateral));
            float branch=lsaCrease(t-.60+.39*lateral+.25*lateral*lateral,.006)
              *smoothstep(.025,.12,lateral)*(1.-smoothstep(.23,.33,lateral));
            fixedCrease=(upper*upperEnds+.78*lower*lowerEnds+.83*thenar*ends+.55*branch)*volarWeight;
            fold=-depth*fixedCrease;
            // The heel and thenar pad have different ridge flow. Two shallow
            // dorsal vessels branch toward the wrist and taper before the MCPs.
            float radialFlow=252.*length(vec2(lateral-.37,(t-.38)*.83));
            float ulnarFlow=238.*length(vec2(lateral+.63,(t-.54)*.71));
            ridge=volarWeight*(.60*lsaBand(radialFlow)*exp(-39.*lsaSq(lateral-.27)-12.*lsaSq(t-.39))
              +.47*lsaBand(ulnarFlow)*exp(-47.*lsaSq(lateral+.29)-14.*lsaSq(t-.45)));
            float vessel=lsaCrease(lateral+.15-.10*sin(4.9*t+.28),.016)*exp(-12.*lsaSq(t-.43))
              +.67*lsaCrease(lateral-.05-.078*sin(6.2*t-.42),.011)*exp(-20.*lsaSq(t-.54));
            vessel*=backWeight*strength*smoothstep(.09,.24,t)*(1.-smoothstep(.66,.87,t));
            diffuseColor.rgb*=vec3(1.)+lsaPigment*vessel*vec3(-.079,.008,.026);
            fold+=.12*vessel;
          }
          float porePhase=skinUV.x*(226.+3.*lsaDigit)+2.*sin(28.*t);
          pores=lsaBand(porePhase)*lsaBand(360.*t+1.4*sin(17.*lateral))*backWeight;
          microHeight=strength*lsaRelief*(.12*ridge+.06*pores+.41*fold);
          diffuseColor.rgb*=vec3(1.)-lsaPigment*fixedCrease*vec3(.034,.070,.067);
        }`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>
        roughnessFactor=clamp(roughnessFactor+lsaRoughness*(-.048*volarWeight-.038*perfusion+.042*pores+.021*ridge),.40,.76);`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
        vec3 vx=dFdx(-vViewPosition), vy=dFdy(-vViewPosition);
        vec3 bx=cross(vy,normal),by=cross(normal,vx);
        float det=dot(vx,bx)*faceDirection;
        vec3 grad=(bx*dFdx(microHeight)+by*dFdy(microHeight))*(sign(det)*.0014*lsaHandWidth/max(abs(det),1e-12));
        normal=normalize(normal-grad*min(1.,.28/max(length(grad),.00001)));`)
      .replace('#include <aomap_fragment>', `#include <aomap_fragment>
        reflectedLight.indirectDiffuse*=1.-vHandOcclusion;
        reflectedLight.directDiffuse*=vec3(1.)-vHandOcclusion*vec3(.42,.64,.72);
        #if NUM_DIR_LIGHTS > 0
          for(int light=0;light<NUM_DIR_LIGHTS;light++){
            float nl=dot(normal,directionalLights[light].direction);
            float backlight=max(0.,-nl);
            float facingAway=max(0.,-dot(normalize(vViewPosition),directionalLights[light].direction));
            // A shallow diffuse lobe softens the terminator. Thin pulp and
            // commissures also transmit a small amount of warm backlight.
            float wrap=max(0.,(nl+.30)/1.30)-max(0.,nl);
            reflectedLight.directDiffuse+=diffuseColor.rgb*directionalLights[light].color*strength*
              (vec3(.049,.022,.013)*wrap+vec3(.063,.018,.009)*thin*backlight*facingAway);
          }
        #endif`);
  };
}

const faceContacts = new WeakMap();
const facePad = new Float32Array(5*4);
const direction = new Vector3(), lateral = new Vector3(), vertical = new Vector3();
const cheekNormal = new Vector3(), bridge = new Vector3();
const faceRegions = [[205,.19],[425,.19],[152,.13],[1,.088],[10,.20]];

function faceSpheres(points, offset) {
  facePad.fill(0);
  if (!points) return;
  const left=points[offset+234],right=points[offset+454],forehead=points[offset+10];
  const chin=points[offset+152],nose=points[offset+1];
  if (!left || !right || !forehead || !chin || !nose) return;
  lateral.subVectors(right,left);
  const width=lateral.length();
  vertical.subVectors(forehead,chin);
  cheekNormal.crossVectors(lateral,vertical).normalize();
  bridge.copy(left).lerp(right,.5).sub(nose);
  if (bridge.dot(cheekNormal)>0) cheekNormal.negate();
  for(const [i,[landmark,fraction]] of faceRegions.entries()) {
    const p=points[offset+landmark];
    if (!p) continue;
    const radius=width*fraction, at=4*i;
    facePad[at]=p.x-cheekNormal.x*radius;
    facePad[at+1]=p.y-cheekNormal.y*radius;
    facePad[at+2]=p.z-cheekNormal.z*radius;
    facePad[at+3]=radius;
  }
}

// Reject entire occluders before they reach the vertex shader. The bounds
// include both radii, permitting shadows before physical contact.
function nearPad(a, i, b) {
  if (a[i+3]<=0) return false;
  for (let j=0;j<b.length;j+=4) {
    if (b[j+3]<=0) continue;
    const range=3*(a[i+3]+b[j+3]);
    const x=a[i]-b[j],y=a[i+1]-b[j+1],z=a[i+2]-b[j+2];
    if (x*x+y*y+z*z<range*range) return true;
  }
  return false;
}

function appendPad(out, count, source, i) {
  const at=4*count;
  for(let j=0;j<4;j++) out[at+j]=source[i+j];
  return count+1;
}

function faceUniforms(mesh) {
  if (faceContacts.has(mesh)) return faceContacts.get(mesh);
  const state={pads:{value:new Float32Array(36*4)}, count:{value:0}};
  faceContacts.set(mesh,state);
  const material=mesh.material, compile=material.onBeforeCompile.bind(material), key=material.customProgramCacheKey();
  material.customProgramCacheKey=()=>key+'-hand-contact-1';
  material.onBeforeCompile=(shader,renderer)=>{
    compile(shader,renderer);
    Object.assign(shader.uniforms,{lsaFaceHands:state.pads,lsaFaceCount:state.count});
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>',`#include <common>
        uniform vec4 lsaFaceHands[36];
        uniform int lsaFaceCount;
        varying float vFaceShadow;
        ${OCCLUSION}`)
      .replace('#include <begin_vertex>',`#include <begin_vertex>
        float faceShade=0.;
        for(int i=0;i<36;i++) {
          if(i>=lsaFaceCount) break;
          faceShade+=lsaBlock(position,normal,lsaFaceHands[i]);
        }
        vFaceShadow=min(.42,.48*faceShade);`);
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nvarying float vFaceShadow;')
      .replace('#include <aomap_fragment>',`#include <aomap_fragment>
        reflectedLight.indirectDiffuse*=1.-vFaceShadow;
        reflectedLight.directDiffuse*=vec3(1.)-vFaceShadow*vec3(.42,.64,.72);`);
  };
  material.needsUpdate=true;
  return state;
}

export function updateHandPresentation(hands, {camera,pixelsPerUnit,facePoints,faceOffset=33,faceMesh,quality=1}) {
  if (!(pixelsPerUnit>0)) return;
  quality=Math.max(0,Math.min(1,quality));
  camera.getWorldDirection(direction);
  faceSpheres(facePoints,faceOffset);
  const face=faceMesh && faceUniforms(faceMesh);
  if(face) face.count.value=0;
  for (const hand of hands) {
    if (hand.contact) hand.contact.palmPads=hand.authoredPalm?.occluders?.(hand.group.visible,hand.contact.width.value);
  }
  for(const [side,hand] of hands.entries()) {
    if(!hand.contact || !hand.group.visible) continue;
    const contact=prepareContact(hand.contact), own=contact.pads.value;
    contact.quality.value=quality;
    let count=0;
    const other=hands[1-side];
    const peer=other?.group.visible && other.fingers.visible && other.contact?.pads.value;
    const ownPalm=contact.palmPads,peerPalm=other?.group.visible && other.contact?.palmPads;
    const nearOwn=(pads,i)=>(hand.fingers.visible && nearPad(pads,i,own)) || (ownPalm && nearPad(pads,i,ownPalm));
    if (quality>.12) {
      if (peer) for(let i=0;i<peer.length;i+=4) {
        if(quality<.55 && (i/4)%3!==2) continue;
        if(nearOwn(peer,i)) count=appendPad(contact.external.value,count,peer,i);
      }
      if(peerPalm) for(let i=0;i<peerPalm.length;i+=4) {
        if(nearOwn(peerPalm,i)) count=appendPad(contact.external.value,count,peerPalm,i);
      }
      for(let i=0;i<facePad.length;i+=4) {
        if(nearOwn(facePad,i)) count=appendPad(contact.external.value,count,facePad,i);
      }
      if (face && hand.fingers.visible) for(let i=0;i<own.length;i+=4) {
        if(quality<.55 && (i/4)%3!==2) continue;
        if(nearPad(own,i,facePad)) face.count.value=appendPad(face.pads.value,face.count.value,own,i);
      }
      if(face && ownPalm) for(let i=0;i<ownPalm.length;i+=4) {
        if(nearPad(ownPalm,i,facePad)) face.count.value=appendPad(face.pads.value,face.count.value,ownPalm,i);
      }
    }
    contact.externalCount.value=count;
    for(const [i,digit] of hand.digits.entries()) {
      const first=i*12;
      let width=0,span=0;
      for(let k=0;k<3;k++) {
        const j=first+4*k;
        width=Math.max(width,2*own[j+3]);
        if (k && own[j+3]>0 && own[j-1]>0) {
          const x=own[j]-own[j-4],y=own[j+1]-own[j-3],z=own[j+2]-own[j-2];
          const axial=x*direction.x+y*direction.y+z*direction.z;
          span+=Math.sqrt(Math.max(0,x*x+y*y+z*z-axial*axial));
        }
      }
      // Broadside shafts can carry a broader projected profile than an
      // end-on finger. Preserve the end pad's own diameter in either case.
      // Preserve fast finger changes and contact silhouettes under a reduced
      // mobile budget. Relative base-to-tip vectors reject whole-hand translation.
      const remembered=contact.lastDigitDirection, at=3*i;
      let change=0;
      for(let axis=0;axis<3;axis++) {
        const d=own[first+3]>0 && own[first+11]>0 ? own[first+8+axis]-own[first+axis] : NaN;
        if(Number.isFinite(d+remembered[at+axis])) change+=(d-remembered[at+axis])**2;
        remembered[at+axis]=d;
      }
      const active=hand.motion?.activity?.[i] ?? Math.min(1,Math.sqrt(change)/Math.max(.18*contact.width.value,.001));
      const touching=hand.motion?.contacts?.some(c=>c.phase!=='release' &&
        (c.digit===i || (c.target==='self' && c.otherDigit===i))) || hand.motion?.pressure?.[i]>.06;
      const importance=touching ? 1 : Math.min(1,Math.max(0,active));
      const priority=quality+(1-quality)*importance;
      const pixels=pixelsPerUnit*Math.max(width,.32*span);
      digit.authored?.setDetail?.(pixels*(1+.64*(1-quality)*importance),priority);
      const nail=digit.nail;
      if(!nail.visible) continue;
      lateral.set(1,0,0).applyQuaternion(nail.quaternion);
      vertical.set(0,1,0).applyQuaternion(nail.quaternion);
      const projected=(axis,radius)=>radius*Math.sqrt(Math.max(0,1-axis.dot(direction)**2));
      const size=2*pixelsPerUnit*Math.max(projected(lateral,nail.scale.x),projected(vertical,nail.scale.y));
      const threshold=20+18*(1-priority);
      nail.userData.lowNail=size<(threshold+(nail.userData.lowNail ? 3 : -3));
      nail.userData.nailQuality=priority;
    }
  }
}
