import * as T from 'three';

// Paired attachment offsets are in metres in the neutral 1.75 m studio space.
// Length and cross-section follow the two moving endpoints at every evaluation.
const muscles=[
 ['Deltoides','clavicle','forearm',[.027,.03,.015],[-.015,.015,.016],.041],
 ['Bíceps braquial','upperArm','forearm',[0,-.012,.038],[0,.04,.031],.025],
 ['Tríceps braquial','upperArm','forearm',[0,-.025,-.038],[0,.035,-.028],.030],
 ['Braquiorradial','forearm','hand',[.019,-.005,.02],[.005,.012,.01],.018],
 ['Flexores del antebrazo','forearm','hand',[-.018,-.02,.027],[-.007,.015,.012],.018],
 ['Extensores del antebrazo','forearm','hand',[.017,-.024,-.028],[.006,.012,-.028],.017],
 ['Pectoral mayor','chest','upperArm',[.046,.005,.08],[-.025,0,.035],.041],
 ['Dorsal ancho','spine','upperArm',[.07,.02,-.067],[-.02,-.015,-.027],.035],
 ['Trapecio','neck','clavicle',[.018,-.02,-.04],[-.02,.01,-.035],.023],
 ['Recto abdominal','chest','pelvis',[.04,-.005,.07],[.036,.06,.06],.029],
 ['Glúteo mayor','pelvis','thigh',[.05,.018,-.068],[.015,-.095,-.027],.044],
 ['Recto femoral','thigh','shin',[0,-.05,.044],[0,.04,.034],.035],
 ['Vasto lateral','thigh','shin',[.045,-.065,.021],[.028,.045,.017],.036],
 ['Isquiotibiales','thigh','shin',[0,-.035,-.048],[0,.045,-.028],.035],
 ['Gastrocnemio','shin','foot',[0,-.06,-.045],[0,.09,-.025],.030],
 ['Tibial anterior','shin','foot',[0,-.045,.025],[0,.025,.026],.018]
];
const v=(x=0,y=0,z=0)=>new T.Vector3(x,y,z);
export function createCharacterAnatomy(model,byId,rows){
  const group=new T.Group();group.name='Anatomía de referencia';group.visible=false;
  const entries=[],colors={bones:0xe2d4b7,muscles:0x9a4239,tendons:0xd7c6a8};
  const materials=Object.fromEntries(Object.entries(colors).map(([key,color])=>[key,new T.MeshStandardMaterial({color,roughness:.72})]));
  const rod=new T.CylinderGeometry(1,1,1,9),spindle=new T.LatheGeometry(Array.from({length:19},(_,i)=>{
    const t=i/18;return new T.Vector2(.04+.96*Math.sin(Math.PI*t)**.83,t-.5);
  }),14);
  const labels=new Map(rows.map(r=>[r.id,r.label])),axis=v(0,1,0),tmpA=v(),tmpB=v(),d=v();
  const anchor=(bone,offset=v())=>({bone,local:bone.worldToLocal(bone.getWorldPosition(v()).add(offset))});
  const onSegment=(bone,at)=>({bone,local:bone.worldToLocal(at.clone())});
  const sample=(point,out)=>out.copy(point.local).applyMatrix4(point.bone.matrixWorld);
  function segment(name,layer,a,b,r){
    const rest=sample(a,tmpA).distanceTo(sample(b,tmpB));if(rest<.002)return;
    const mesh=new T.Mesh(layer==='muscles'?spindle:rod,materials[layer]);
    mesh.name=name;mesh.userData={layer,structure:entries.length,representation:'esquema articular'};mesh.frustumCulled=false;
    group.add(mesh);entries.push({id:entries.length,name,layer,mesh,a,b,r,rest});
  }
  for(const row of rows){
    if(!row.parent)continue;
    const bone=byId.get(row.id),parent=byId.get(row.parent);
    const length=bone.getWorldPosition(tmpA).distanceTo(parent.getWorldPosition(tmpB));
    const radius=Math.min(.018,length*(row.raw?.09:.13));
    segment(labels.get(row.parent)+' · '+row.label,'bones',anchor(parent),anchor(bone),radius);
  }
  for(const side of ['L','R']){
    const sign=side==='L'?1:-1,label=side==='L'?' izq.':' der.';
    const get=id=>byId.get(id+'.'+side)||byId.get(id);
    for(const [name,origin,insertion,start,end,radius] of muscles){
      const proximal=get(origin),distal=get(insertion);if(!proximal||!distal)continue;
      const a=anchor(proximal,v(sign*start[0],start[1],start[2])),b=anchor(distal,v(sign*end[0],end[1],end[2]));
      const aw=sample(a,v()),bw=sample(b,v());
      const c=onSegment(proximal,aw.clone().lerp(bw,.14)),e=onSegment(distal,bw.clone().lerp(aw,.17));
      segment(name+label,'muscles',c,e,radius);segment(name+label+' · tendón proximal','tendons',a,c,.20*radius);
      segment(name+label+' · tendón distal','tendons',e,b,.19*radius);
    }
    const wrist=get('hand');
    for(const [id,name] of [['thumb','pulgar'],['index','índice'],['middle','medio'],['ring','anular'],['pinky','meñique']]){
      const digit=get(id+'1');if(wrist&&digit)segment('Trayecto extensor del '+name+label,'tendons',anchor(wrist,v(0,.006,-.009)),anchor(digit,v(0,.002,-.006)),.0026);
    }
    const shin=get('shin'),foot=get('foot');
    if(shin&&foot)segment('Tendón de Aquiles'+label,'tendons',anchor(shin,v(0,-.25,-.024)),anchor(foot,v(0,.02,-.035)),.007);
  }
  function update(layers,selected){
    if(!group.visible)return;
    group.updateWorldMatrix(true,false);const inverse=group.matrixWorld.clone().invert();
    for(const e of entries){
      const m=e.mesh;m.visible=selected!=null?e.id===selected:layers[e.layer]!==false;if(!m.visible)continue;
      sample(e.a,tmpA).applyMatrix4(inverse);sample(e.b,tmpB).applyMatrix4(inverse);
      d.subVectors(tmpB,tmpA);const len=d.length();if(len<.001){m.visible=false;continue;}
      m.position.copy(tmpA).addScaledVector(d,.5);m.quaternion.setFromUnitVectors(axis,d.multiplyScalar(1/len));
      const radius=e.r*(e.layer==='muscles'?T.MathUtils.clamp(Math.sqrt(e.rest/len),.7,1.45):1);
      m.scale.set(radius,len,radius);
    }
    group.updateMatrixWorld(true);
  }
  function dispose(){rod.dispose();spindle.dispose();for(const m of Object.values(materials))m.dispose();}
  return {group,entries,update,dispose};
}
