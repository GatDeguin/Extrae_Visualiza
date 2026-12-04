import {BufferAttribute, DynamicDrawUsage} from './vendor/three/three.module.min.js';

// The two MANUS assets store each subdivision as four contiguous child blocks.
// Recover their actual parent triangles without moving vertices, UVs or skin weights.
function subdivision(child) {
  if (child.length%12) return null;
  const block=child.length/4, faces=block/3;
  const parent=new Uint16Array(block), mids=new Uint16Array(block);
  for(let i=0;i<block;i+=3) {
    const a=child[i], ab=child[i+1], ca=child[i+2];
    const b=child[i+block+1], bc=child[i+block+2], c=child[i+2*block+2];
    if(child[i+block]!==ab || child[i+2*block]!==ca || child[i+2*block+1]!==bc ||
      child[i+3*block]!==ab || child[i+3*block+1]!==bc || child[i+3*block+2]!==ca)return null;
    parent.set([a,b,c],i);mids.set([ab,bc,ca],i);
  }
  return {parent,mids,faces};
}

// Equal positions can have different vertex indices on an atlas seam. Both
// sides must choose the same edge subdivision while retaining their own UVs.
function weldedIds(position) {
  const ids=new Uint32Array(position.count), points=new Map();
  for(let i=0;i<ids.length;i++) {
    const key=[position.getX(i),position.getY(i),position.getZ(i)].map(v=>Math.round(v*1e7)).join(',');
    if(!points.has(key))points.set(key,points.size);
    ids[i]=points.get(key);
  }
  return ids;
}

function edgeTable(level,welded) {
  const {parent}=level,edges=new Uint32Array(parent.length), ids=new Map();
  for(let start=0;start<parent.length;start+=3) for(let j=0;j<3;j++) {
    const a=welded[parent[start+j]], b=welded[parent[start+(j+1)%3]];
    const key=Math.min(a,b)*65536+Math.max(a,b);
    if(!ids.has(key))ids.set(key,ids.size);
    edges[start+j]=ids.get(key);
  }
  return {...level,edges,edgeCount:ids.size};
}

const digits=['thumb','index-finger','middle-finger','ring-finger','pinky-finger'];
function triangleRegions(full,geometry,skeleton,count) {
  const {position,skinIndex,skinWeight}=geometry.attributes;
  const bones=skeleton.bones.map(bone=>{
    const d=digits.findIndex(name=>bone.name.startsWith(name+'-'));
    return d<0 || bone.name.endsWith('metacarpal') ? null :
      {digit:1<<d,distal:/distal|tip/.test(bone.name)};
  });
  const vertex=new Uint8Array(position.count), regions=new Uint8Array(count);
  for(let i=0;i<vertex.length;i++) {
    // Retain the original wrist attachment and distal skin, including every nail.
    let bits=position.getY(i)<.017 ? 32 : 0;
    for(let j=0;j<4;j++) {
      if(skinWeight.getComponent(i,j)<.12)continue;
      const b=bones[skinIndex.getComponent(i,j)];
      if(b) bits|=b.digit|(b.distal ? 32 : 0);
    }
    vertex[i]=bits;
  }
  for(let i=0;i<full.length;i+=3)
    regions[(i/3)%count]|=vertex[full[i]]|vertex[full[i+1]]|vertex[full[i+2]];
  return regions;
}

// Green subdivision templates split only the requested edges. Adjacent red
// (four-child) and unrefined patches meet at exactly the same vertices.
const templates=[
  [0,1,2], [0,3,2,3,1,2], [0,1,4,0,4,2], [1,4,3,0,3,2,3,4,2],
  [0,1,5,5,1,2], [0,3,5,3,1,2,3,2,5], [2,5,4,0,1,5,1,4,5],
  [0,3,5,3,1,4,5,4,2,3,4,5],
];

export function manusIndexBuilder(asset) {
  const full=asset.fullIndex.array;
  if(!(full instanceof Uint16Array))return null;
  const midParents=subdivision(full), baseParents=midParents && subdivision(midParents.parent);
  if(!baseParents)return null;
  const geom=asset.mesh.geometry, welded=weldedIds(geom.attributes.position);
  const base=edgeTable(baseParents,welded), mid=edgeTable(midParents,welded), count=base.faces;
  const regions=triangleRegions(full,geom,asset.mesh.skeleton,count);
  return (tier,activeMask=0)=>{
    const target=new Uint8Array(count), coarseEdges=new Uint8Array(base.edgeCount), fineEdges=new Uint8Array(mid.edgeCount);
    for(let face=0;face<count;face++) {
      const flags=regions[face];
      target[face]=(flags&32)||(flags&activeMask) ? 2 : tier;
      if(target[face]===2) for(let j=0;j<3;j++)coarseEdges[base.edges[3*face+j]]=2;
    }
    // A fine and a coarse face must differ by at most one level along an edge.
    for(let face=0;face<count;face++) {
      const i=face*3;
      if(!target[face] && (coarseEdges[base.edges[i]]===2 || coarseEdges[base.edges[i+1]]===2 ||
        coarseEdges[base.edges[i+2]]===2))target[face]=1;
    }
    for(let face=0;face<count;face++) if(target[face]) {
      const i=face*3;
      for(let j=0;j<3;j++)coarseEdges[base.edges[i+j]]=1;
      if(target[face]===2)for(let k=0;k<4;k++) {
        const tri=(face+k*count)*3;
        for(let j=0;j<3;j++)fineEdges[mid.edges[tri+j]]=1;
      }
    }
    const out=new Uint16Array(full.length);let length=0;
    const corners=new Uint16Array(6);
    function emit(level,face,marks) {
      const i=3*face;
      const mask=marks[level.edges[i]] | (marks[level.edges[i+1]]<<1) | (marks[level.edges[i+2]]<<2);
      for(let j=0;j<3;j++){corners[j]=level.parent[i+j];corners[j+3]=level.mids[i+j];}
      for(const k of templates[mask])out[length++]=corners[k];
    }
    for(let face=0;face<count;face++) {
      if(!target[face])emit(base,face,coarseEdges);
      else for(let child=0;child<4;child++)emit(mid,face+child*count,fineEdges);
    }
    return out.slice(0,length);
  };
}

export function manusDetailChoice(pixels,quality,motion,previous={}) {
  const q=Number.isFinite(quality)?Math.max(0,Math.min(1,quality)):1;
  const high=100+24*(1-q)+(previous.tier===2 ? -6 : 6);
  const middle=40+12*(1-q)+(previous.tier>=1 ? -3 : 3);
  const tier=pixels>=high ? 2 : pixels>=middle ? 1 : 0;
  const activity=motion?.activity || [], common=activity.length===5 ? Math.min(...activity) : 0;
  let mask=0;
  for(let d=0;d<5;d++) {
    const wasActive=(previous.mask || 0)&(1<<d);
    // Rigid translation of the whole hand is already captured in the skeleton.
    const active=(activity[d] || 0)-common*.85>(wasActive ? .22 : .40);
    if(active || motion?.pressure?.[d]>.025)mask|=1<<d;
  }
  return {tier,mask};
}

export function manusProjectedBreadth(asset,camera,pixelsPerUnit) {
  const p=asset.joints[5].matrixWorld.elements,q=asset.joints[17].matrixWorld.elements;
  const wrist=asset.joints[0].matrixWorld.elements,middle=asset.joints[9].matrixWorld.elements;
  const view=camera.matrixWorldInverse.elements;
  function projected(a,b) {
    const x=a[12]-b[12],y=a[13]-b[13],z=a[14]-b[14];
    return Math.hypot(x*view[0]+y*view[4]+z*view[8],x*view[1]+y*view[5]+z*view[9]);
  }
  // Edge-on palms retain useful detail according to the visible palm length.
  return pixelsPerUnit*Math.max(projected(p,q),projected(wrist,middle)*.72);
}

function silhouetteDigits(joints,camera,palmWidth,xy) {
  let mask=0;
  const view=camera.matrixWorldInverse.elements;
  for(let i=0;i<joints.length;i++) {
    const e=joints[i].matrixWorld.elements;
    xy[2*i]=e[12]*view[0]+e[13]*view[4]+e[14]*view[8];
    xy[2*i+1]=e[12]*view[1]+e[13]*view[5]+e[14]*view[9];
  }
  const threshold=(.245*palmWidth)**2;
  for(let d=0;d<5;d++) {
    const root=1+4*d, a=joints[root].matrixWorld.elements,b=joints[root+1].matrixWorld.elements;
    const c=joints[root+2].matrixWorld.elements,e=joints[root+3].matrixWorld.elements;
    const x=b[12]-a[12],y=b[13]-a[13],z=b[14]-a[14],u=e[12]-c[12],v=e[13]-c[13],w=e[14]-c[14];
    const denom=Math.hypot(x,y,z)*Math.hypot(u,v,w);
    // Preserve narrow projected openings between a folded finger and its neighbour.
    if(denom>1e-12 && (x*u+y*v+z*w)/denom<.90)mask|=1<<d;
    const tip=(root+3)*2;
    for(let other=0;other<5;other++) {
      if(other===d)continue;
      for(let j=0;j<3;j++) {
        const k=2*(1+4*other+j), dx=xy[k+2]-xy[k],dy=xy[k+3]-xy[k+1];
        const x=xy[tip]-xy[k],y=xy[tip+1]-xy[k+1];
        const t=Math.max(0,Math.min(1,(x*dx+y*dy)/(dx*dx+dy*dy || 1)));
        if((x-t*dx)**2+(y-t*dy)**2<threshold){mask|=(1<<d)|(1<<other);break;}
      }
    }
  }
  return mask;
}

export function createManusLOD(asset) {
  let build=manusIndexBuilder(asset);
  if(!build)return null;
  const cache=new Map(),capacity=asset.fullIndex.count;
  const buffers=[0,1].map(()=>new BufferAttribute(new Uint16Array(capacity),1).setUsage(DynamicDrawUsage));
  const xy=new Float64Array(42);
  let previous={},key=-1,buffer=0;
  return {
    update(camera,pixelsPerUnit,quality,motion) {
      if(!asset.object.visible)return;
      const pixels=manusProjectedBreadth(asset,camera,pixelsPerUnit);
      const choice=manusDetailChoice(pixels,quality,motion,previous);previous=choice;
      const mask=choice.mask|(choice.tier===1 ? silhouetteDigits(asset.joints,camera,pixels/pixelsPerUnit,xy) : 0);
      const next=choice.tier===2 ? 64 : choice.tier*32+mask;
      if(key===next)return;
      key=next;
      if(next===64){asset.setPresentation(null);return;}
      let reduced=cache.get(key);
      if(!reduced) {
        reduced=build(choice.tier,mask);
        if(cache.size>=8)cache.delete(cache.keys().next().value);
        cache.set(key,reduced);
      }
      const dst=buffers[buffer^=1];
      dst.array.set(reduced);dst.count=reduced.length;
      dst.clearUpdateRanges();dst.addUpdateRange(0,dst.count);dst.needsUpdate=true;
      asset.setPresentation(dst);
    },
    dispose(){asset.setPresentation(null);cache.clear();build=null;},
  };
}
