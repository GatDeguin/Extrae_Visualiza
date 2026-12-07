import {validDigest} from './repos-train.mjs';

const schema = 'lsa-h553-rgb-hand-evidence/1';
const provenanceKinds = ['independent_automated_rgb_pair','bimanual_rgb_pair'];
const sides = ['left','right'];
const points = new Map([
  ['wrist',0], ['thumb_tip',4], ['index_tip',8], ['middle_tip',12], ['ring_tip',16], ['pinky_tip',20],
]);
const states = {
  accepted:'Coincidencia',
  none_visible:'Sin marcas en ambas',
  one_visible:'Una sola marca',
  disagreed:'Marcas dispares',
  shoulder_scale_unavailable:'Escala de hombros ausente',
  unreviewed:'Sin revisión',
};
const clockFields = ['pts','time_base_num','time_base_den'];
const integer = new Intl.NumberFormat('es-AR');
const decimals = new Intl.NumberFormat('es-AR',{maximumFractionDigits:2});
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const nonnegative = value => Number.isSafeInteger(value) && value>=0;
const positive = value => Number.isSafeInteger(value) && value>0;
const nativeInteger = (value,signed) => {
  if (typeof value !== 'string' || !(signed ? /^(?:0|-?[1-9][0-9]{0,18})$/ : /^[1-9][0-9]{0,18}$/).test(value)) return false;
  const number=BigInt(value);
  return number>=-(1n<<63n) && number<(1n<<63n);
};
const nativeClock = frame => nativeInteger(frame.pts,true)
  && nativeInteger(frame.time_base_num,false) && nativeInteger(frame.time_base_den,false);
const eligible = sequence => Array.isArray(sequence?.frames) && positive(sequence.width) && positive(sequence.height)
  && typeof sequence.package_id==='string' && sequence.package_id.trim()!=='' && validDigest(sequence.points_sha256)
  && validDigest(sequence.source_video_sha256) && sequence.frames.some(frame=>frame?.pts_valid===true && nativeClock(frame));

function require(condition,message) {
  if (!condition) throw Error(message);
}

export function readRgbHandEvidence(data,sequence) {
  require(eligible(sequence),'Abrí una secuencia H553 con video de origen, huellas y PTS nativos verificables.');
  require(object(data) && data.schema===schema,'El JSON de evidencia RGB tiene un formato desconocido.');
  require(data.package_id===sequence.package_id && data.points_sha256===sequence.points_sha256
    && data.source_video_sha256===sequence.source_video_sha256,'La evidencia RGB difiere en el paquete o las huellas de origen.');
  require(data.width===sequence.width && data.height===sequence.height,
    'Las dimensiones de la evidencia RGB difieren del video de la secuencia.');
  const provenance=data.provenance;
  require(object(provenance) && provenanceKinds.includes(provenance.kind)
    && validDigest(provenance.panel_sha256) && Array.isArray(provenance.review_sha256)
    && provenance.review_sha256.length===2 && provenance.review_sha256.every(validDigest)
    && new Set(provenance.review_sha256).size===2,'Se requieren las huellas de dos revisiones RGB distintas.');
  require(Array.isArray(data.frames) && data.frames.length>0 && data.frames.length<=sequence.frames.length,
    'La evidencia RGB no contiene una selección válida de cuadros.');

  const slots=new Map(), reviewed=new Map();
  sequence.frames.forEach((frame,slot)=>{
    require(object(frame) && nonnegative(frame.index) && !slots.has(frame.index),
      'La secuencia H553 contiene un índice inválido o duplicado.');
    slots.set(frame.index,slot);
  });

  let previous;
  for (const row of data.frames) {
    require(object(row) && nonnegative(row.frame_index) && nonnegative(row.timestamp_us) && nativeClock(row)
      && validDigest(row.image_sha256),'Faltan el reloj nativo, el índice o la huella de un cuadro RGB.');
    const slot=slots.get(row.frame_index);
    require(slot!==undefined && !reviewed.has(slot),'La evidencia RGB contiene un cuadro duplicado o ajeno a la secuencia.');
    require(!previous || (row.frame_index>previous.frame_index && row.timestamp_us>previous.timestamp_us),
      'Los cuadros de evidencia RGB no están en orden temporal.');
    const source=sequence.frames[slot];
    require(source.pts_valid===true && source.timestamp_us===row.timestamp_us && clockFields.every(key=>source[key]===row[key]),
      'El reloj nativo de la evidencia RGB no coincide con el cuadro H553.');

    const hands=row.hands;
    require(object(hands) && Object.keys(hands).length>0 && Object.keys(hands).every(side=>sides.includes(side)),
      'La evidencia RGB debe indicar la lateralidad anatómica de cada mano revisada.');
    const acceptedHands={};
    for (const [side,hand] of Object.entries(hands)) {
      require(object(hand) && Object.keys(hand).length===points.size && [...points.keys()].every(name=>Object.hasOwn(hand,name)),
        'Cada mano revisada debe contener una muñeca y cinco yemas.');
      const marks={};
      for (const name of points.keys()) {
        const mark=hand[name];
        require(object(mark) && typeof mark.status==='string' && Object.hasOwn(states,mark.status),
          'La evidencia RGB contiene un estado de revisión desconocido.');
        const {status,xy}=mark;
        if (status==='accepted') {
          require(Array.isArray(xy) && xy.length===2 && xy.every(Number.isFinite) && xy[0]>=0 && xy[0]<data.width
            && Math.fround(xy[0])<data.width && xy[1]>=0 && xy[1]<data.height && Math.fround(xy[1])<data.height,
          'Una marca concordante debe quedar dentro del ráster RGB de origen.');
        } else {
          require(xy===null,'Un punto sin coincidencia RGB debe tener coordenadas nulas.');
        }
        marks[name]={status,xy:xy?.slice() ?? null};
      }
      require(Object.values(marks).some(mark=>mark.status!=='unreviewed'),
        'Cada mano de la evidencia RGB requiere al menos un punto revisado.');
      acceptedHands[side]=marks;
    }
    reviewed.set(slot,{frame_index:row.frame_index,timestamp_us:row.timestamp_us,pts:row.pts,
      time_base_num:row.time_base_num,time_base_den:row.time_base_den,image_sha256:row.image_sha256,hands:acceptedHands});
    previous=row;
  }
  return reviewed;
}

function setText(element,text) {
  if (element.textContent!==text) element.textContent=text;
}

function setState(element,state,text) {
  if (element.dataset.state!==state) element.dataset.state=state;
  setText(element,text);
}

export function setupRgbHandEvidence(panel) {
  const find = suffix => panel.querySelector('#rgb-hand-evidence-'+suffix);
  const file=find('file'), status=find('status'), data=find('data'), side=find('side');
  const frameState=find('frame-status'), sourceIndex=find('frame'), time=find('time'), pts=find('pts');
  const rows=Array.from(points,([name,offset])=>{
    const row=panel.querySelector('[data-point="'+name+'"]');
    return {name,offset,h553:row.querySelector('[data-source=h553]'),
      rgb:row.querySelector('[data-source=rgb]'), distance:row.querySelector('[data-source=distance]')};
  });
  let sequence=null, frame=null, evidence=null, version=0;

  function render() {
    const source=frame && sequence.frames[frame.index];
    const reviewed=frame && evidence?.get(frame.index);
    const hand=reviewed?.hands[side.value];
    setText(sourceIndex,source ? integer.format(source.index) : '—');
    setText(time,source ? integer.format(source.timestamp_us)+' µs' : '—');
    setText(pts,source?.pts_valid && nativeClock(source) ? source.pts+' · base '+source.time_base_num+'/'+source.time_base_den+' s' : '—');
    if (!frame) setState(frameState,'pending','Esperando un cuadro de la secuencia.');
    else if (hand) setState(frameState,'reviewed','Hay revisión RGB de esta mano en este cuadro.');
    else setState(frameState,'unreviewed',reviewed ? 'La revisión de este cuadro corresponde a la otra mano.' : 'Este cuadro no tiene revisión RGB.');
    const base=side.value==='left' ? 511 : 532;
    for (const row of rows) {
      const slot=base+row.offset;
      const mark=hand?.[row.name], xy=frame?.xy[slot];
      const observed=Boolean(frame?.usable[slot] && Array.isArray(xy) && xy.length===2 && xy.every(Number.isFinite));
      setState(row.h553,observed ? 'available' : 'missing',observed ? 'Disponible' : 'Ausente');
      const state=mark?.status ?? 'unreviewed';
      setState(row.rgb,state,states[state]);
      if (observed && mark?.status==='accepted') {
        const distance=Math.hypot(xy[0]*sequence.width-mark.xy[0],xy[1]*sequence.height-mark.xy[1]);
        const exact=String(distance);
        if (row.distance.dataset.value!==exact) row.distance.dataset.value=exact;
        setText(row.distance,decimals.format(distance)+' px');
      } else {
        if (Object.hasOwn(row.distance.dataset,'value')) delete row.distance.dataset.value;
        setText(row.distance,'—');
      }
    }
  }

  function setSequence(next) {
    if (next===sequence) return;
    version++;
    sequence=next;
    evidence=null;
    frame=null;
    data.hidden=true;
    render();
    file.value='';
    file.disabled=!eligible(next);
    if (file.disabled) setState(status,'unavailable','Abrí una secuencia H553 del Estudio con video de origen, huellas y PTS nativos.');
    else setState(status,'waiting','Abrí el JSON de evidencia RGB de esta secuencia.');
  }

  function showFrame(next) {
    const source=nonnegative(next?.index) ? sequence?.frames[next.index] : null;
    const original=source && !next.interpolated && next.frame_index===source.index && next.timestamp_us===source.timestamp_us
      && Array.isArray(next.xy) && Array.isArray(next.usable) ? next : null;
    if (original?.index===frame?.index) return;
    frame=original;
    if (panel.open && evidence) render();
  }

  file.addEventListener('change',async()=>{
    const selected=file.files[0];
    if (file.disabled) {
      file.value='';
      return;
    }
    if (!selected) return;
    const current=++version;
    evidence=null;
    data.hidden=true;
    render();
    setState(status,'loading','Verificando las huellas y los cuadros del JSON…');
    try {
      const text=await selected.text();
      if (current!==version) return;
      let raw;
      try {raw=JSON.parse(text);} catch {throw Error('El archivo no contiene JSON válido.');}
      evidence=readRgbHandEvidence(raw,sequence);
      data.hidden=false;
      setState(status,'ready','Evidencia RGB vinculada con esta secuencia.');
      if (panel.open) render();
    } catch (error) {
      if (current!==version) return;
      file.value='';
      setState(status,'error','No se pudo abrir la evidencia RGB. '+error.message);
    }
  });

  side.addEventListener('change',render);
  panel.addEventListener('toggle',()=>{ if (panel.open && evidence) render(); });
  return {setSequence,showFrame};
}
