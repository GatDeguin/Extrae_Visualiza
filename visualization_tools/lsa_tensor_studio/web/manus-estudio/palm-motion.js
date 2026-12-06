// Wrist-local shape controls shared by the reconstructed and rigged hands.
// Accept Vector3-compatible points so each renderer keeps its own Three build.
const clamp=x=>Math.max(0,Math.min(1,x));
function smooth(x,a,b){const t=clamp((x-a)/(b-a));return t*t*(3-2*t);}
export function palmMotion(points,axes,motion) {
  const [wrist,,,,,index,,,,middle,,,,ring,,,,pinky]=points;
  let cup=0;
  if(index && pinky && middle && ring){
    const bridge=index.clone().lerp(pinky,.5);
    const arch=middle.clone().lerp(ring,.5).sub(bridge);
    cup=clamp(Math.abs(arch.dot(axes.normal))/axes.width*3.25);
  }
  const reach=wrist&&points[4]&&pinky?points[4].distanceTo(pinky)/axes.width:2;
  const opposition=clamp(motion?.opposition??1-smooth(reach,.45,1.65));
  const thumb=points[1]&&points[2]&&points[2].clone().sub(points[1]).normalize();
  const forward=thumb?smooth(Math.abs(thumb.dot(axes.normal)),.08,.82):0;
  const abduct=thumb?smooth(thumb.dot(axes.across),.25,.96)*(1-.75*opposition):0;
  const rays=[5,9,13,17].map(i=>points[i]&&points[i+1]&&points[i+1].clone().sub(points[i]).normalize());
  const extension=rays.map((ray,j)=>{
    const i=5+j*4;
    if(!ray||!points[i+2])return 0;
    const next=points[i+2].clone().sub(points[i+1]).normalize();
    return smooth(ray.dot(axes.along),.18,.98)*smooth(ray.dot(next),.16,.97);
  });
  const spread=rays.slice(1).map((ray,j)=>ray&&rays[j]?
    smooth(Math.abs(ray.dot(axes.across)-rays[j].dot(axes.across)),.045,.51):0);
  return {cup,opposition,forward,abduct,extension,spread};
}
