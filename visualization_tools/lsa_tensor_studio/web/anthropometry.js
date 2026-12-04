// All learned lengths use shoulder span as a reference, keeping camera scale out of the profile.
const jointDiameter=[19.1,17.2,17.3,16.2,14.3].map(mm=>mm/64.05);
const depthRatio=[.864,.936,.954,.951,.958];
const clamp=(x,a,b)=>Math.max(a,Math.min(b,x));
const acceptable=x=>Number.isFinite(x) && x>1e-6;
function median(values) {
  const n=values.length;return n%2?values[n>>1]:(values[n/2]+values[n/2-1])/2;
}
export function scaleReference(first,second,width,height,mm) {
  const valid=p=>Array.isArray(p)&&p.length===2&&p.every(v=>Number.isFinite(v)&&v>=0&&v<=1);
  if(!valid(first)||!valid(second)||!acceptable(width)||!acceptable(height)||!acceptable(mm))return null;
  const px=Math.hypot((first[0]-second[0])*width,(first[1]-second[1])*height);
  if(px<4)return null;
  return {unit:'mm',scope:'capture_plane',reference_mm:mm,pixels:px,width,height,first:[...first],second:[...second],mm_per_image_height:mm*height/px};
}
export function createAnthropometry() {
  const samples=new Map();
  let segment, previousTime, snapshot=null;
  function reset() {samples.clear();previousTime=undefined;snapshot=null;}
  function read(key,fallback) {return samples.get(key)?.median??fallback;}
  function learn(key,value) {
    if(!acceptable(value))return;
    const stat=samples.get(key)||{values:[],median:value,n:0};
    if(stat.n>10 && (value<stat.median*.45 || value>stat.median*2.2))return;
    stat.values[stat.n++%45]=value;stat.median=median([...stat.values].sort((a,b)=>a-b));samples.set(key,stat);
  }
  function update(frame,p) {
    const t=frame.timestamp_us;
    if(frame.segment_id!==segment || t<previousTime)reset();
    if(t===previousTime && snapshot)return snapshot;
    segment=frame.segment_id;previousTime=t;
    const dist=(a,b)=>p[a]&&p[b]?p[a].distanceTo(p[b]):null;
    const shoulder=dist(11,12);
    if(!acceptable(shoulder))return null;
    const bodyMeasure=(key,length)=>{
      if(length)learn(key,length/shoulder);
      const ratio=read(key,null);
      return ratio===null?null:ratio*shoulder;
    };
    const torso=p[11]&&p[12]&&p[23]&&p[24]?
      p[11].clone().lerp(p[12],.5).distanceTo(p[23].clone().lerp(p[24],.5)):null;
    const body={shoulderSpan:shoulder,torsoLength:bodyMeasure('torso',torso),hipSpan:bodyMeasure('hips',dist(23,24)),
      upperArm:[0,1].map(s=>bodyMeasure('arm'+s,dist(11+s,13+s))),
      forearm:[0,1].map(s=>bodyMeasure('forearm'+s,dist(13+s,15+s)))};
    const hands=[511,532].map((k,s)=>{
      if(![0,5,9,13,17].every(i=>p[k+i]))return null;
      const along=p[k+9].clone().sub(p[k]).normalize();
      const across=p[k+5].clone().sub(p[k+17]);
      const normal=across.clone().cross(along).normalize();
      const width=[5,9,13].reduce((sum,i)=>{
        const delta=p[k+i+4].clone().sub(p[k+i]);
        return sum+delta.addScaledVector(along,-delta.dot(along)).length();
      },0);
      if(!acceptable(width))return null;
      const prefix='hand'+s+'.';
      const span=bodyMeasure(prefix+'width',width);
      const length=bodyMeasure(prefix+'length',dist(k,k+9));
      const frontal=Math.abs(normal.z)>.78, edge=Math.abs(normal.z)<.33;
      const profile=frame.optical_sections?.[s];
      const palm=profile?.palm?.[1];
      if(palm && palm[2]>.65 && (frontal||edge))learn(prefix+(frontal?'palmFront':'palmDepth'),palm[0]/width);
      const digitWidth=[],digitDepth=[],sections=[];
      for(let d=0;d<5;d++) {
        const optical=frame.hand_surface?.[s]?.[d];
        const root=k+1+4*d;
        const axis=p[root+2]&&p[root]?p[root+2].clone().sub(p[root]).normalize():null;
        const lateral=axis?.clone().cross(normal).normalize();
        const thickness=lateral&&axis?lateral.clone().cross(axis).normalize():null;
        const breadthView=lateral && Math.abs(lateral.z)<.31 && Math.abs(thickness.z)>.64;
        const depthView=lateral && Math.abs(thickness.z)<.31 && Math.abs(lateral.z)>.64;
        const name=prefix+'digit'+d;
        if(optical?.[4]>=.62 && (breadthView||depthView)){
          const factor=optical[0]/(width*jointDiameter[d]*(depthView?depthRatio[d]:1));
          if(factor>.56 && factor<1.65)learn(name+(depthView?'Depth':'Width'),factor);
        }
        digitWidth.push(clamp(read(name+'Width',1),.72,1.32));
        digitDepth.push(clamp(read(name+'Depth',1),.72,1.32));
        sections.push([0,1,2].map(j=>{
          const cut=profile?.digits?.[d]?.[j],key=name+'.'+j;
          if(cut && cut[2]>.6 && (breadthView||depthView)){
            learn(key+(depthView?'thickness':'breadth'),cut[0]/width);
            learn(key+'offset',1+cut[1]/width);
          }
          return {breadth:read(key+'breadth',null),thickness:read(key+'thickness',null),centerOffset:read(key+'offset',1)-1};
        }));
      }
      return {width:span,palmLength:length,palmDepth:span*clamp(read(prefix+'palmDepth',.40),.25,.58),
        palmBreadthRatio:read(prefix+'palmFront',null),digitWidth,digitDepth,sections,observations:samples.get(prefix+'width')?.n||0,
        depthSamples:samples.get(prefix+'palmDepth')?.n||0};
    });
    snapshot={units:'image_heights',body,hands};return snapshot;
  }
  return {update,reset};
}
