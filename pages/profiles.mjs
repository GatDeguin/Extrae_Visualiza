const number=(v,lo,hi)=>typeof v==='number' && Number.isFinite(v) && v>=lo && v<=hi?v:null;
const bounded=(xs,lo,hi,n)=>Array.from({length:n},(_,i)=>number(xs?.[i],lo,hi));
export function profileFromFrame(frame) {
  const derived=frame?.avatar_derivative,a=derived?.anthropometry,span=a?.body?.shoulderSpan;
  if(!span || !derived.hands.some(h=>h?.width))throw Error('Se necesita un cuadro con hombros y una mano visible.');
  const ratios=xs=>xs.map(v=>v>0?v/span:null);
  return {schema:'lsa-morphology/1',basis:'shoulder_span',torso:ratios([a.body.torsoLength,a.body.hipSpan]),
    upperArm:ratios(a.body.upperArm),forearm:ratios(a.body.forearm),hands:derived.hands.map((h,s)=>{
      if(!h)return null;
      const measured=a.hands[s];
      return {width:h.width/span,palmLength:h.palmLength/span,palmDepth:h.palmDepth/span,
        lengths:h.lengths?.map(r=>r.map(v=>v/span)),digitWidth:h.digitWidth,digitDepth:h.digitDepth,
        sections:measured?.sections,observations:measured?.observations||0,depthSamples:measured?.depthSamples||0};
    })};
}
export function validateProfile(data) {
  if(data?.schema!=='lsa-morphology/1' || data.basis!=='shoulder_span'|| !Array.isArray(data.hands)||data.hands.length!==2)throw Error('Formato de perfil incompatible.');
  const cleaned={schema:data.schema,basis:data.basis,torso:bounded(data.torso,.05,4,2),upperArm:bounded(data.upperArm,.05,3,2),
    forearm:bounded(data.forearm,.05,3,2),hands:data.hands.map(h=>{
      if(!h || !number(h.width,.01,1))return null;
      const sections=Array.from({length:5},(_,d)=>Array.from({length:3},(_,j)=>{
        const cut=h.sections?.[d]?.[j];
        return {breadth:number(cut?.breadth,.01,1),thickness:number(cut?.thickness,.01,1),centerOffset:number(cut?.centerOffset,-.2,.2)??0};
      }));
      return {width:h.width,palmLength:number(h.palmLength,.01,1.6),palmDepth:number(h.palmDepth,.003,.8),
        lengths:Array.from({length:5},(_,d)=>bounded(h.lengths?.[d],.003,.8,3)),
        digitWidth:bounded(h.digitWidth,.65,1.45,5).map(v=>v??1),digitDepth:bounded(h.digitDepth,.65,1.45,5).map(v=>v??1),
        observations:number(h.observations,0,1e8)||0,depthSamples:number(h.depthSamples,0,1e8)||0,sections};
    })};
  if(!cleaned.hands.some(Boolean))throw Error('El perfil carece de medidas de mano utilizables.');
  return cleaned;
}
export function applyProfile(profile,measured) {
  if(!profile || !measured)return measured;
  const span=measured.body.shoulderSpan;
  const length=(v,fallback)=>v>0?v*span:fallback;
  const body={...measured.body,torsoLength:length(profile.torso[0],measured.body.torsoLength),hipSpan:length(profile.torso[1],measured.body.hipSpan)};
  for(const key of ['forearm','upperArm'])body[key]=profile[key].map((v,s)=>length(v,body[key][s]));
  const hands=measured.hands.map((h,s)=>{
    const prior=profile.hands[s];
    if(!h||!prior)return h;
    return {...h,...prior,width:span*prior.width,palmLength:length(prior.palmLength,h.palmLength),palmDepth:length(prior.palmDepth,h.palmDepth),
      lengths:prior.lengths.map(row=>row.map(v=>length(v,null)))};
  });
  return {...measured,body,hands,profile_source:'imported'};
}
