// Illustrative internal anatomy, fitted to the canonical wrist and its individual FK joints.
// All coordinates are meters. This overlay is independent of the artistic skin and its export.
import * as THREE from 'three';

const fingers = ['thumb', 'index', 'middle', 'ring', 'pinky'];
const fingerNames = ['pulgar', 'índice', 'medio', 'anular', 'meñique'];
const dorsal = new THREE.Vector3(0, 0, 1);
const axisX = new THREE.Vector3(1, 0, 0);
const toRad = THREE.MathUtils.degToRad;
const shellX = new THREE.Vector3(), shellY = new THREE.Vector3(), shellZ = new THREE.Vector3();

function material(name, color, roughness) {
  return new THREE.MeshStandardMaterial({name, color, roughness, metalness:0});
}

function surface(rows, slices) {
  const g = new THREE.BufferGeometry();
  const count = (rows + 1) * slices;
  g.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(count * 3),3));
  g.setAttribute('normal', new THREE.Float32BufferAttribute(new Float32Array(count * 3),3));
  const indices = [];
  for(let row=0; row<rows; row++){
    for(let i=0; i<slices; i++){
      const a=row*slices+i, b=row*slices+(i+1)%slices, c=a+slices, d=b+slices;
      indices.push(a,c,b, b,c,d);
    }
  }
  // Seal the two rings; the profile narrows at both ends.
  for(let i=1; i<slices-1; i++){
    const top=rows*slices;
    indices.push(0,i,i+1, top,top+i+1,top+i);
  }
  g.setIndex(indices);
  return g;
}

// Radii along the shaft: the proximal base, narrowed diaphysis and distal head/tuft
// are shaped independently for each kind of bone.
const profiles = {
  metacarpal: [[0,.33],[.025,.74],[.065,.99],[.12,.89],[.22,.65],[.38,.54],[.60,.52],[.74,.58],[.83,.76],[.88,.92],[.93,1.00],[.97,.83],[1,.35]],
  proximal:   [[0,.38],[.018,.75],[.05,1.00],[.10,.96],[.16,.77],[.29,.57],[.44,.52],[.61,.51],[.74,.55],[.84,.68],[.91,.83],[.96,.79],[1,.35]],
  middle:     [[0,.38],[.025,.85],[.07,1.0],[.13,.92],[.21,.73],[.33,.59],[.48,.54],[.66,.53],[.78,.61],[.88,.78],[.94,.83],[.98,.69],[1,.30]],
  distal:     [[0,.42],[.035,.89],[.09,1.00],[.17,.85],[.27,.60],[.43,.49],[.58,.48],[.68,.61],[.78,.81],[.88,.91],[.95,.73],[.985,.42],[1,.10]],
};

function shaftGeometry(kind,length,radius) {
  const profile=profiles[kind], slices=16;
  const geometry=surface(profile.length-1,slices);
  const attr=geometry.getAttribute('position');
  const isDistal=kind==='distal';
  const start=kind==='metacarpal'?.0042:.00095;
  const end=isDistal?Math.min(.0055,length*.22):.00095;
  const span=length-start-end;
  for(let r=0;r<profile.length;r++){
    const [t,rScale]=profile[r];
    for(let i=0;i<slices;i++){
      const a=2*Math.PI*i/slices, x=Math.cos(a), z=Math.sin(a);
      const head=Math.max(0,1-Math.abs(t-.95)/.185);
      const base=Math.max(0,1-t/.18);
      const bicondylar=(kind==='proximal'||kind==='middle')?head:0;
      const wid=radius*rScale;
      const y=start+span*t - .00095*bicondylar*Math.exp(-7*x*x) + .00042*base*x;
      const depthScale=(isDistal?.72-.30*t:.83)+.08*base;
      const curve=(kind==='metacarpal'?.0019:.00068)*Math.sin(Math.PI*t);
      const uneven=1+.032*Math.sin(3*a+5*t)+.015*Math.cos(5*a-2*t);
      attr.setXYZ(r*slices+i, x*wid*uneven, y, z*wid*depthScale*uneven+curve-.00038*bicondylar);
    }
  }
  geometry.computeVertexNormals();
  return geometry;
}

function carpalGeometry(rx,ry,rz,seed) {
  const rows=9,slices=16,geometry=surface(rows,slices);
  const p=geometry.getAttribute('position');
  const shaped=v=>Math.sign(v)*Math.pow(Math.abs(v),.75);
  for(let i=0;i<=rows;i++){
    const phi=Math.PI*(i+.018)/(rows+.036);
    const radial=shaped(Math.sin(phi)), y=shaped(-Math.cos(phi));
    for(let j=0;j<slices;j++){
      const a=2*Math.PI*j/slices;
      const f=1+.095*Math.sin(3*a+seed+.7*y)+.045*Math.cos(2*phi-seed+.5*a);
      p.setXYZ(i*slices+j,rx*radial*shaped(Math.cos(a))*f+ry*.14*y,ry*y+.00048*radial*Math.cos(2*a+seed),rz*radial*shaped(Math.sin(a))*f);
    }
  }
  geometry.computeVertexNormals();return geometry;
}

function meshFor(group,geometry,mat,name){
  const mesh=new THREE.Mesh(geometry,mat);
  mesh.name=name;mesh.frustumCulled=false;mesh.castShadow=false;mesh.receiveShadow=false;
  group.add(mesh);return mesh;
}

function chainFor(rig,digit){
  const base=digit==='thumb'?'thumb-':digit+'-finger-';
  const parts=digit==='thumb'?['metacarpal','phalanx-proximal','phalanx-distal','tip']:['metacarpal','phalanx-proximal','phalanx-intermediate','phalanx-distal','tip'];
  return parts.map(name=>rig.bones.get(base+name));
}

function makeSegment(bone,next){
  // Canonical bones have identity rest rotations and the child's local position
  // is the anatomical direction. Use the projected dorsal normal, also on the thumb.
  const length=next.position.length();
  const y=next.position.clone().normalize();
  const x=y.clone().cross(dorsal);
  if(x.lengthSq()<1e-7)x.copy(axisX);
  x.normalize();
  const z=x.clone().cross(y).normalize();
  return {bone,length,x,y,z,basis:new THREE.Matrix4().makeBasis(x,y,z)};
}

function at(seg,t,x=0,z=0){
  const local=seg.y.clone().multiplyScalar(t*seg.length).addScaledVector(seg.x,x).addScaledVector(seg.z,z);
  return {bone:seg.bone,local};
}
function fixed(bone,x,y,z){return {bone,local:new THREE.Vector3(x,y,z)}}
function worldAnchor(ref,out){return out.copy(ref.local).applyMatrix4(ref.bone.matrixWorld)}

function tissueTube(group,mat,name,anchors,width,depth,muscle=false) {
  const rows=muscle?18:Math.max(14,anchors.length*3), slices=muscle?14:8;
  const g=surface(rows,slices), mesh=meshFor(group,g,mat,name);
  const tints=new Float32Array(g.attributes.position.count*3);
  for(let i=0;i<=rows;i++){
    for(let j=0;j<slices;j++){
      // Subtle longitudinal striation follows the muscle or collagen fiber bundle.
      const t=i/rows, a=2*Math.PI*j/slices;
      const value=1+(muscle?.075:.038)*Math.cos((muscle?5:3)*a-1.55*t+.3*Math.sin(7*t+a));
      const k=3*(i*slices+j);tints[k]=value;tints[k+1]=value;tints[k+2]=value;
    }
  }
  g.setAttribute('color',new THREE.BufferAttribute(tints,3));
  mat.vertexColors=true;
  g.attributes.position.setUsage(THREE.DynamicDrawUsage);
  g.attributes.normal.setUsage(THREE.DynamicDrawUsage);
  const controls=anchors.map(()=>new THREE.Vector3()), points=Array.from({length:rows+1},()=>new THREE.Vector3());
  const curve=new THREE.CatmullRomCurve3(controls,false,'centripetal');
  const normal=new THREE.Vector3();
  const cos=[],sin=[];
  for(let i=0;i<slices;i++){cos.push(Math.cos(i*2*Math.PI/slices));sin.push(Math.sin(i*2*Math.PI/slices))}
  const guideStart=new THREE.Vector3(),guideEnd=new THREE.Vector3(),guide=new THREE.Vector3();
  return ()=>{
    anchors.forEach((ref,i)=>worldAnchor(ref,controls[i]));
    for(let i=0;i<=rows;i++)curve.getPoint(i/rows,points[i]);
    guideStart.copy(dorsal).transformDirection(anchors[0].bone.matrixWorld);
    guideEnd.copy(dorsal).transformDirection(anchors.at(-1).bone.matrixWorld);
    for(let i=0;i<=rows;i++){
      const t=i/rows;
      shellY.subVectors(points[Math.min(rows,i+1)],points[Math.max(0,i-1)]).normalize();
      guide.lerpVectors(guideStart,guideEnd,t);
      shellX.crossVectors(shellY,guide);
      if(shellX.lengthSq()<.001){
        guide.copy(axisX).transformDirection(anchors[0].bone.matrixWorld);shellX.crossVectors(shellY,guide);
      }
      shellX.normalize();shellZ.crossVectors(shellX,shellY).normalize();
      const p=points[i];
      // A tapered fusiform belly proximally and a narrower distal attachment.
      const scale=muscle?.05+.95*Math.pow(Math.max(0,Math.sin(Math.PI*Math.pow(t,.82))),.77):.83+.17*Math.sin(t*Math.PI);
      for(let j=0;j<slices;j++){
        const fibre=muscle?1+.027*Math.cos(j*4.38+t*9):1;
        const a=width*scale*cos[j]*fibre, b=depth*scale*sin[j]*fibre, idx=i*slices+j;
        g.attributes.position.setXYZ(idx,p.x+a*shellX.x+b*shellZ.x,p.y+a*shellX.y+b*shellZ.y,p.z+a*shellX.z+b*shellZ.z);
        normal.copy(shellX).multiplyScalar(cos[j]*depth/width).addScaledVector(shellZ,sin[j]).normalize();
        g.attributes.normal.setXYZ(idx,normal.x,normal.y,normal.z);
      }
    }
    g.attributes.position.needsUpdate=g.attributes.normal.needsUpdate=true;
    // Bounds used by Mesh.raycast must follow the changing world-space path.
    g.boundingSphere=null;
    g.boundingBox=null;
    mesh.updateMatrixWorld(true);
  };
}

export function createAnatomy(rig,side){
  const group=new THREE.Group();group.name='Anatomía '+side;
  const bones=new THREE.Group(),tendons=new THREE.Group(),muscles=new THREE.Group();
  bones.name='Huesos';tendons.name='Tendones';muscles.name='Músculos';group.add(bones,tendons,muscles);
  const ivory=material('Hueso cortical',0xe7d4ac,.74);
  const wristIvory=material('Hueso del carpo',0xd1b78d,.82);
  const flexor=material('Tendón flexor',0xe3af61,.47);
  const extensor=material('Aparato extensor',0xe8c983,.48);
  const belly=material('Músculo intrínseco',0xa54237,.61);
  const belly2=material('Fascículo intrínseco',0xc65d48,.62);
  const sign=side==='left'?-1:1;
  const wrist=rig.bones.get('wrist');
  const chains=fingers.map(d=>chainFor(rig,d));
  const segments=chains.map(chain=>chain.slice(0,-1).map((b,i)=>makeSegment(b,chain[i+1])));
  const rigid=[],dynamic=[];
  const carpi=[
    ['Escafoides',-15,20,.4, 7.6,4.3,5.7,-20],
    ['Semilunar', 0,21.8,3.9, 7.1,3.9,5.7,-3],
    ['Piramidal',15,20.8,2.4, 7.1,3.9,5.6,13],
    ['Pisiforme',21,18.8,-6.4,4.0,3.8,3.8,-8],
    ['Trapecio',-23,27.1,-5.2, 5.9,4.5,5.4,-13],
    ['Trapezoide',-14.1,27.4,7.2, 5.0,4.3,5.0,-5],
    ['Grande',-2,29.2,5.7, 6.7,5.6,5.6,2],
    ['Ganchoso',13.5,28.5,3.8, 7.2,5.3,5.8,14]
  ];
  carpi.forEach(([name,x,y,z,rx,ry,rz,angle],i)=>{
    const mesh=meshFor(bones,carpalGeometry(rx/1000,ry/1000,rz/1000,i*.81),wristIvory,name);
    const local=new THREE.Matrix4().makeRotationZ(sign*toRad(angle));
    local.setPosition(sign*x/1000,y/1000,z/1000);mesh.matrixAutoUpdate=false;rigid.push([mesh,wrist,local]);
  });
  const jointKinds=['metacarpal','proximal','middle','distal'];
  segments.forEach((segs,i)=>{
    const factor=[1.10,.98,1.02,.92,.76][i], digit=fingerNames[i];
    segs.forEach((seg,k)=>{
      const kind=jointKinds[i===0&&k===2?3:k];
      const r=({metacarpal:.0073,proximal:.00615,middle:.0046,distal:.0040})[kind]*factor*(i===0&&kind==='distal'?.85:1);
      const mesh=meshFor(bones,shaftGeometry(kind,seg.length,r),ivory,(kind==='metacarpal'?'Metacarpiano':'Falange '+({proximal:'proximal',middle:'media',distal:'distal'})[kind])+' · '+digit);
      mesh.matrixAutoUpdate=false;rigid.push([mesh,seg.bone,seg.basis]);
    });
    const [meta,prox]=segs,dist=segs.at(-1);
    const radius=[.0075,.0071,.0074,.0067,.0058][i];
    const wristX=[-.016,-.010,-.002,.005,.012][i]*sign;
    const dSign=sign;
    const fore=fixed(wrist,wristX,.021,-.010);
    const flexAnchors=[fore,at(meta,.36,0,-radius*1.4),at(meta,.79,0,-radius*1.19)];
    for(let k=1;k<segs.length;k++){
      const depth=-radius*(i===4||i===0?.88:1)*Math.pow(.87,k-1);
      flexAnchors.push(at(segs[k],.06,0,depth));
      if(k!==segs.length-1)flexAnchors.push(at(segs[k],.79,0,depth*.83));
    }
    flexAnchors.push(at(dist,.24,0,-radius*.48));
    dynamic.push([tendons,tissueTube(tendons,flexor,(i?'Flexor profundo':'Flexor largo')+' · '+digit,flexAnchors,i?.0017:.0020,.00078)]);
    const dors=[fixed(wrist,wristX*1.5,.020,.013),at(meta,.35,0,.0086),at(meta,.83,0,.0083),at(prox,.06,0,radius*.93),at(prox,.66,0,radius*.49)];
    if(i===0){
      dors.push(at(dist,.04,0,.0056),at(dist,.20,0,.0037));
      dynamic.push([tendons,tissueTube(tendons,extensor,'Extensor largo · pulgar',dors,.0017,.00064)]);
    }else{
      const mid=segs[2];
      dors.push(at(mid,.05,0,radius*.45),at(mid,.23,0,radius*.34));
      dynamic.push([tendons,tissueTube(tendons,extensor,'Extensor y bandeleta central · '+digit,dors,.0020,.00066)]);
      for(const s of [-1,1]){
        const off=s*dSign*radius*(i===2?.74:.94);
        const lateral=[at(prox,.31,0,radius*.61),at(prox,.73,off*.54,radius*.30),at(mid,.06,off*.55,radius*.13),at(mid,.53,off*.43,radius*.17),at(dist,.045,off*.13,radius*.36),at(dist,.18,0,radius*.29)];
        dynamic.push([tendons,tissueTube(tendons,extensor,'Bandeleta lateral '+(s<0?'radial':'cubital')+' · '+digit,lateral,.00076,.00045)]);
        // A split superficial band passes on each side of the deep flexor toward P2.
        const slip=[at(prox,.22,off*.12,-radius*1.09),at(prox,.51,off*.45,-radius*.90),at(prox,.81,off*.63,-radius*.63),at(mid,.05,off*.76,-radius*.31),at(mid,.36,off*.56,-radius*.22)];
        dynamic.push([tendons,tissueTube(tendons,flexor,'Lengüeta '+(s<0?'radial':'cubital')+' del flexor superficial · '+digit,slip,.00095,.00054)]);
      }
    }
  });
  const then=segments[0],fifth=segments[4];
  const m=(name,refs,w,d,mat=belly)=>dynamic.push([muscles,tissueTube(muscles,mat,name,refs,w,d,true)]);
  // Palmar eminences. From the carpal region to the first and fifth rays.
  m('Abductor corto del pulgar',[fixed(wrist,sign*-.020,.019,-.012),at(then[0],.47,-.002*sign,-.0074),at(then[1],.075,-.002*sign,-.004)],.0061,.0039,belly2);
  m('Oponente del pulgar',[fixed(wrist,sign*-.021,.020,-.008),at(then[0],.49,.001*sign,-.003),at(then[0],.88,-.0037*sign,-.0033)],.0054,.0038);
  m('Flexor corto del pulgar',[fixed(wrist,sign*-.010,.024,-.0065),at(then[0],.53,.0068*sign,-.0031),at(then[1],.04,.003*sign,-.004)],.0055,.0038);
  m('Abductor del meñique',[fixed(wrist,sign*.022,.014,-.0067),at(fifth[0],.48,.0039*sign,-.0078),at(fifth[1],.04,.0033*sign,-.0032)],.0059,.0042,belly2);
  m('Oponente del meñique',[fixed(wrist,sign*.017,.023,-.005),at(fifth[0],.44,.001*sign,-.0061),at(fifth[0],.88,.003*sign,-.0023)],.0049,.0032);
  m('Flexor corto del meñique',[fixed(wrist,sign*.011,.025,-.006),at(fifth[0],.52,-.004*sign,-.0054),at(fifth[1],.04,-.003*sign,-.0038)],.0047,.0031);
  // Four dorsal interossei fill the intermetacarpal intervals with paired oblique heads.
  const insertRay=[1,2,2,3]; // Index radial, middle radial and ulnar, ring ulnar.
  const insertSide=[-1,-1,1,1];
  for(let i=0;i<4;i++){
    const name='Interóseo dorsal '+(i+1), a=segments[i][0],b=segments[i+1][0];
    const destination=at(segments[insertRay[i]][1],.046,sign*insertSide[i]*.0044,.001);
    for(const [idx,base] of [a,b].entries()){
      const toNeighbor=(idx===0?1:-1)*sign;
      const middle=at(base,.56,toNeighbor*(i===0?.0072:.0058),.0018);
      m(name+(idx?' · cabeza cubital':' · cabeza radial'),[at(base,.13,toNeighbor*.0025,.0008),middle,destination],i===0?.0067:.0047,.0034,idx?belly:belly2);
    }
  }
  // The slanting adductor belongs to the deeper palm between the middle metacarpal and thumb.
  m('Aductor del pulgar',[at(segments[2][0],.49,0,-.005),at(segments[1][0],.59,-sign*.002,-.0064),at(then[1],.035,sign*.004,-.0037)],.0063,.0035);
  const allBones=Array.from(rig.bones.values()), lastMatrices=new Float64Array(allBones.length*16);
  let dirty=true;
  function update(){
    let changed=dirty;
    for(let i=0;i<allBones.length;i++){
      const e=allBones[i].matrixWorld.elements;
      for(let j=0;j<16;j++){
        const index=16*i+j;
        if(lastMatrices[index]!==e[j]){lastMatrices[index]=e[j];changed=true}
      }
    }
    if(!changed)return;
    dirty=false;
    if(bones.visible)for(const [mesh,bone,local] of rigid)mesh.matrix.multiplyMatrices(bone.matrixWorld,local);
    for(const [layer,write] of dynamic)if(layer.visible)write();
    group.updateMatrixWorld(true);
  }
  function setLayers(layers){
    for(const [name,sub] of Object.entries({bones,tendons,muscles})){
      if(layers[name]!==undefined&&sub.visible!==Boolean(layers[name])){sub.visible=Boolean(layers[name]);dirty=true;}
    }
  }
  function dispose(){
    group.traverse(o=>{if(o.isMesh)o.geometry.dispose()});
    [ivory,wristIvory,flexor,extensor,belly,belly2].forEach(m=>m.dispose());
    group.removeFromParent();
  }
  update();
  return {group,update,setLayers,dispose};
}

// A short pointer tap identifies a visible anatomical surface. OrbitControls retains its
// normal pointer lifecycle, including dragging, two-finger pinch and pointer capture.
export function bindAnatomyInspection(canvas,camera,getAnatomy,onIdentify){
  const ray=new THREE.Raycaster(), ndc=new THREE.Vector2(), contacts=new Set();
  let tap=null;
  const down=e=>{
    contacts.add(e.pointerId);
    if(contacts.size!==1||e.button!==0||!getAnatomy()){tap=null;return}
    tap={id:e.pointerId,x:e.clientX,y:e.clientY,t:e.timeStamp};
  };
  const move=e=>{
    if(tap&&e.pointerId===tap.id&&Math.hypot(e.clientX-tap.x,e.clientY-tap.y)>5)tap=null;
  };
  const up=e=>{
    contacts.delete(e.pointerId);
    const start=tap;tap=null;
    if(!start||start.id!==e.pointerId||e.timeStamp-start.t>550||
       Math.hypot(e.clientX-start.x,e.clientY-start.y)>5)return;
    const anatomy=getAnatomy();
    if(!anatomy?.group?.visible)return;
    const rect=canvas.getBoundingClientRect();
    if(!rect.width||!rect.height)return;
    ndc.set(2*(e.clientX-rect.left)/rect.width-1,1-2*(e.clientY-rect.top)/rect.height);
    camera.updateMatrixWorld(true);
    anatomy.update();
    ray.setFromCamera(ndc,camera);
    const visible=[];
    anatomy.group.traverseVisible(mesh=>{if(mesh.isMesh)visible.push(mesh)});
    const hit=ray.intersectObjects(visible,false)[0];
    onIdentify?.(hit?{name:hit.object.name,category:hit.object.parent.name}:null);
  };
  const cancel=e=>{contacts.delete(e.pointerId);tap=null;};
  const listeners={pointerdown:down,pointermove:move,pointerup:up,pointercancel:cancel};
  for(const [type,listener] of Object.entries(listeners))canvas.addEventListener(type,listener);
  return ()=>{for(const [type,listener] of Object.entries(listeners))canvas.removeEventListener(type,listener);contacts.clear();tap=null;};
}
