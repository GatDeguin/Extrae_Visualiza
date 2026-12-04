// Sample transverse sections of the captured image. All distances are in image heights.
const linear = Array.from({length:256}, (_,i) => {
  const c=i/255;
  return c<=.04045 ? c/12.92 : ((c+.055)/1.055)**2.4;
});
const labF = x => x>.008856 ? Math.cbrt(x) : 7.787*x+16/116;
function lab(data, index) {
  const r=linear[data[index]], g=linear[data[index+1]], b=linear[data[index+2]];
  const x=labF((.412456*r+.357576*g+.180438*b)/.95047);
  const y=labF(.212673*r+.715152*g+.072175*b);
  const z=labF((.019334*r+.119192*g+.950304*b)/1.08883);
  return [(116*y-16)*2.55,500*(x-y),200*(y-z)];
}
function median(values) {return values.sort((a,b)=>a-b)[Math.floor(values.length/2)];}
function medianColor(strip) {return [0,1,2].map(k=>median(strip.map(color=>color[k])));}
export function sectionEdges(strip) {
  const mid=24, center=medianColor(strip.slice(mid-2,mid+3));
  const boundaries=[],confidence=[];
  for(const samples of [strip.slice(0,mid+1).reverse(),strip.slice(mid)]) {
    const outside=medianColor(samples.slice(-4));
    const weights=Math.hypot(outside[1]-center[1],outside[2]-center[2])>7?[.1,1,1]:[.46,.75,.75];
    const step=outside.map((v,k)=>(v-center[k])*weights[k]);
    const strength=Math.hypot(...step);
    if(strength<9)return null;
    const fractions=samples.map(pixel=>step.reduce((sum,v,k)=>sum+v*(pixel[k]-center[k])*weights[k],0)/strength**2);
    const j=fractions.findIndex((v,i)=>i>=2 && v>=.49 && fractions[i+1]>=.49);
    if(j<4 || j>mid-2)return null;
    const edge=j-1+Math.min(1,Math.max(0,(.49-fractions[j-1])/Math.max(.001,fractions[j]-fractions[j-1])));
    const spread=median(fractions.slice(-4).map(v=>Math.abs(v-1)))+median(fractions.slice(0,4).map(Math.abs));
    confidence.push(Math.min(1,strength/17)/(1+2*spread));boundaries.push(edge);
  }
  if(Math.min(...boundaries)<.35*Math.max(...boundaries))return null;
  return {lo:mid-boundaries[0],hi:mid+boundaries[1],quality:Math.min(...confidence)};
}
function transverse(image, a,b,t,radius) {
  if(!a||!b)return null;
  const dx=b[0]-a[0],dy=b[1]-a[1],length=Math.hypot(dx,dy);
  if(length<3)return null;
  const cx=a[0]+t*dx,cy=a[1]+t*dy,nx=-dy/length,ny=dx/length;
  if(cx<Math.abs(radius*nx)+1 || cy<Math.abs(radius*ny)+1 ||
    cx>image.width-2-Math.abs(radius*nx) || cy>image.height-2-Math.abs(radius*ny))return null;
  const strip=Array.from({length:49},(_,i)=>{
    const offset=(i-24)*radius/24;
    const x=Math.round(cx+nx*offset),y=Math.round(cy+ny*offset);
    return lab(image.data,4*(y*image.width+x));
  });
  const edges=sectionEdges(strip);
  if(!edges || edges.quality<.30)return null;
  const {lo,hi,quality}=edges;
  return {width:(hi-lo)*radius/(24*image.height),offset:((hi+lo)/2-24)*radius/(24*image.height),quality,lo,hi,strip};
}
function nailCue(s) {
  const bed=s.strip.slice(Math.ceil(s.lo)+1, Math.floor(s.hi));
  if(bed.length<6)return [0,0];
  const skin=medianColor([...bed.slice(0,2),...bed.slice(-2)]);
  const signal=bed.map(c=>c[0]<241 ? .55*(c[0]-skin[0])+.50*(skin[1]-c[1])+.45*(skin[2]-c[2]):0);
  const active=signal.map((v,i)=>v>5?i:-1).filter(i=>i>=0);
  if(active.length<3 || active.length>bed.length*.85 || active.at(-1)-active[0]+1!==active.length)return [0,0];
  const sum=active.reduce((n,i)=>n+signal[i],0);
  const shift=active.reduce((n,i)=>n+i*signal[i],0)/sum+Math.ceil(s.lo)+1-(s.hi+s.lo)/2;
  return [Math.max(-1,Math.min(1,2*shift/(s.hi-s.lo))),s.quality*Math.min(.8,sum/(active.length*25))];
}
export function measureHands(image,frame) {
  const surface=[], profiles=[];
  for(const start of [511,532]) {
    const xy=frame.xy.slice(start,start+21).map((p,i)=>p && frame.usable[start+i]?[p[0]*image.width,p[1]*image.height]:null);
    const span=xy[5]&&xy[17]?Math.hypot(xy[5][0]-xy[17][0],xy[5][1]-xy[17][1]):0;
    const digits=[],sections=[];
    for(let d=0;d<5;d++) {
      const root=1+d*4, radius=Math.min(105,Math.max(7,span*(d===0?.38:.34)));
      const cuts=span<16?[]:[0,1,2].map(j=>transverse(image,xy[root+j],xy[root+j+1],.65,radius));
      const valid=cuts.map(s=>s && s.width*image.height<span*(d===0?.48:.43)?s:null);
      const joint=valid[d===0?1:0], pad=valid[2];
      const cue=pad && pad.width*image.height>=10?nailCue(pad):[0,0];
      digits.push([joint?.width||0,...cue,pad?.width||0,Math.max(joint?.quality||0,pad?.quality||0)]);
      sections.push(valid.map(s=>s && [s.width,s.offset,s.quality]));
    }
    const palm=span>=16?[.38,.59,.78].map(t=>transverse(image,xy[0],xy[9],t,Math.max(12,span*1.1))):[];
    surface.push(digits);profiles.push({digits:sections,palm:palm.map(s=>s && [s.width,s.offset,s.quality])});
  }
  return {surface,profiles};
}
export function createOpticalSampler() {
  const canvas=document.createElement('canvas'),ctx=canvas.getContext('2d',{willReadFrequently:true});
  return (video,frame)=>{
    const width=video.videoWidth ?? video.width, height=video.videoHeight ?? video.height;
    if(!ctx || !width || !height || ![511,532].some(k=>frame.usable[k+5] && frame.usable[k+17]))return null;
    const scale=Math.min(1,800/Math.max(width,height));
    const w=Math.round(width*scale),h=Math.round(height*scale);
    if(canvas.width!==w||canvas.height!==h){canvas.width=w;canvas.height=h;}
    ctx.drawImage(video,0,0,w,h);
    return measureHands(ctx.getImageData(0,0,w,h),frame);
  };
}
