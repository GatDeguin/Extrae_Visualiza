import {drawIcons} from './icons.js';
import {JOINTS,POSES,FACE_CONTROLS,getJointControls} from './avatar-rig.js';
import {createAvatarViewer} from './avatar-viewer.js';
import {attachHandPanel,getHandJoint} from './studio-hands.js';
import {actors,native,regions,frames,commonClips,initialState,matchClip,poseDocument,parsePoseFile,fold} from './studio-session.js';
import {capturePose} from './lsa-capture.js';
import {captureForPosture,createCapturePlayback} from './capture-playback.js';
import {observedSlotForJoint} from './h553-inspection.js';

drawIcons();
const $=id=>document.getElementById(id);
const nodes=s=>Array.from(document.querySelectorAll(s));
const fmt=n=>Number(n).toLocaleString('es-AR',{maximumFractionDigits:1,minimumFractionDigits:1});
const handsId=s=>s==='left'?'hand.L':'hand.R';
const rawAxes=['x','y','z'].map(k=>({id:k,label:'Rotación local '+k.toUpperCase(),min:-90,max:90,step:1}));
const route=new URLSearchParams(location.search);
const linked=route.get('lsa')==='1' && window.parent!==window;
let following=linked,latest=null,displayed=null,activeSurface=true;
let selectedH553=null;
const capturePlayback=createCapturePlayback();
let presentation=null,measuredCapture=null,exportingPose=false;
const firstId=actors.some(a=>a.id===route.get('actor'))?route.get('actor'):'female';
let state=initialState(),appearance={variant:firstId,outfit:native(firstId)?'studio':'original',color:null};
let info={},viewer,handPanel,importFile=null,activeTab='pose',activeFocus='body',activeMode='skin',activeSide=route.get('side')==='left'?'left':'right';
let joints=[],activeJoint='upperArm.R',clips=commonClips,currentClip=clips[0],playing=false,rate=1,selectedStructure=null,isolated=false;
let toastTimer=0,pending=0,queueTail=Promise.resolve(),ready=false,lastHandRefresh=0;
const wardrobes=new Map(),layers={bones:true,muscles:true,tendons:true};
const studio={detail:1,cloth:.75,environment:1,shadows:true,background:null,quality:'high',pants:'black'};
let light='studio',exposure=1,finish='natural';
const facialPresets={neutral:{},smile:{smile:.72},joy:{smile:.93,jaw:.32,brow:.24},surprise:{brow:.95,jaw:.65},serious:{blink:.14}};
function tell(message){const n=$('toast');n.textContent=message;n.classList.add('show');clearTimeout(toastTimer);toastTimer=setTimeout(()=>n.classList.remove('show'),3900);}
function pressed(selector,key,value){for(const el of nodes(selector))el.setAttribute('aria-pressed',String(el.dataset[key]===value));}
function options(el,rows){el.replaceChildren(...rows.map(r=>new Option(r.label,r.id)));}
function fill(el){el.style.setProperty('--fill',(100*(el.value-el.min)/(el.max-el.min||1))+'%');}
function download(blob,name){const a=document.createElement('a');a.href=URL.createObjectURL(blob);a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);}
function slug(text){return fold(text).replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'')||'avatar';}
function busy(label){
  $('loading').hidden=ready&&!pending;$('loadText').textContent=label||'Cargando el personaje…';
  document.querySelector('main').inert=!ready;
  $('avCanvas').setAttribute('aria-busy',String(!ready||!!pending));
  $('export').disabled=!ready||!!pending;$('characterPicker').disabled=!ready||!!pending;
}
function run(label,work){
  pending++;busy(label);
  const next=queueTail.then(async()=>{busy(label);try{await work();}catch(error){console.error(error);tell(error?.message||'No se pudo completar el cambio.');}
    finally{pending--;busy();}});
  queueTail=next;return next;
}
function slider(node,id,row,value,format,change){
  const div=document.createElement('div');div.className='av-slider';
  const label=document.createElement('label'),input=document.createElement('input'),out=document.createElement('output');
  input.type='range';input.id=id;label.htmlFor=id;out.htmlFor=id;label.textContent=row.label;
  Object.assign(input,{min:row.min,max:row.max,step:row.step,value});div.append(label,out,input);node.append(div);
  const update=()=>{fill(input);out.value=format(+input.value);};
  input.oninput=()=>{update();change(+input.value);};update();return input;
}
// The linked character normally needs only the reconstructed pose. Resolve
// the original landmark pose on demand for inspection, editing and export.
function observation(){
  if(!following || !state.capture || !displayed?.frame?.avatar_derivative)return state.capture;
  return measuredCapture??=capturePose(displayed.frame,displayed.source,displayed.caption);
}
function runtimeState(useDisplay=true){
  const capture=useDisplay && following && state.capture
    ? captureForPosture(presentation?.capture ?? state.capture,$('capturePosture').value)
    : useDisplay ? state.capture : observation();
  return {...state,capture,face:capture && capture.face!==state.capture?.face?{...state.face,...capture.face}:state.face,
    sampleIndex:state.capture?.frame_index,sampleTime:state.capture?.timestamp_us,followingCapture:following,
    sampleNotice:useDisplay && following ? presentation?.notice ?? '' : '',
    avoidIntersections:!!(useDisplay&&following&&capture),contactVariant:appearance.variant,
    contactPlaying:displayed?.playing??!!displayed?.frame?.playbackOnly,
    contactStream:displayed?.stream??displayed?.source,
    handSurfaceFrame:useDisplay&&following&&state.capture?displayed?.frame:null,
    faceSurface:useDisplay,
    rawBones:state.rawByActor[appearance.variant]||{},waitingForCapture:following&&!capture};
}
function surfaceStatus(){$('hdSurfaceStatus').textContent=following?viewer?.handSurfaceStatus()||'':'';}
function update(){if(!exportingPose){viewer?.applyState(runtimeState());surfaceStatus();}}
function syncInspection(){
  const available=Boolean(following&&activeSurface&&displayed?.frame&&state.capture);
  const enabled=available&&$('h553Inspection').checked;
  $('h553Tools').hidden=!available;
  for(const id of ['h553Options','h553Legend','h553Readout'])$(id).hidden=!enabled;
  if(!enabled)$('h553Readout').textContent='';
  viewer?.setInspection(enabled?{frame:displayed.frame,capture:observation(),region:$('h553Region').value,slot:selectedH553}:null);
}
function selectH553(slot){
  selectedH553=slot;
  if(slot!==null){
    $('h553Inspection').checked=true;
    const r=slot<33?'pose':slot<511?'face':slot<532?'left':'right';
    if(!['all',r].includes($('h553Region').value))$('h553Region').value=r;
  }
  syncInspection();
}
function shareH553(slot){
  selectH553(slot);
  window.parent.postMessage({type:'lsa:point-changed',slot},location.origin);
}
function captureStatus() {
  const c=state.capture;
  $('capturePostureControl').hidden=!following;
  $('visualExport').hidden=!(following && c?.support.some(Boolean));
  $('captureStatus').textContent=c?[(following?'':'Copia · ')+c.source,
    c.frame_index==null?'':'Cuadro '+c.frame_index,c.time_valid===false?'Tiempo sin validar':c.timestamp_us==null?'':fmt(c.timestamp_us/1e6)+' s',
    c.segment_id==null?'':'Segmento '+c.segment_id].filter(Boolean).join(' · '):
    following?'Esperando el cuadro H553…':'Edición manual';
  $('captureCaption').textContent=c?.caption||'';
  $('captureNotice').textContent=following ? presentation?.notice||'' : '';
  $('captureSupport').textContent=c?['Cuerpo','Rostro','Mano izq.','Mano der.'].map((label,i)=>
    label+' '+(c.support[i]?c.support[i]+'/'+[33,478,21,21][i]:'sin observación')).join(' · '):'';
  syncInspection();
}
function applyCapture(){
  if(!ready||!following||!activeSurface)return;
  displayed=latest;measuredCapture=null;
  const capture=latest?capturePose(latest.frame,latest.source,latest.caption,latest.frame?.avatar_derivative):null;
  presentation=capturePlayback.update(capture,latest?.playing??!!latest?.frame?.playbackOnly,latest?.stream??latest?.source);
  state=initialState();state.autoBlink=false;
  if(capture){state.capture=capture;state.face={...state.face,...capture.face};}
  update();captureStatus();
  if(activeTab==='face')syncCapturedFace();
  if(activeTab==='hands' && performance.now()-lastHandRefresh>125){handPanel.refresh();lastHandRefresh=performance.now();}
}
function setFollowing(next,refreshInspector=true){
  if(!linked||following===next)return;
  if(!next && state.capture)state.capture=observation();
  playback(false);following=next;capturePlayback.reset();presentation=null;
  document.body.classList.toggle('is-following',next);
  $('followCapture').setAttribute('aria-pressed',String(next));
  $('editCapture').setAttribute('aria-pressed',String(!next));
  if(next)applyCapture();else{update();captureStatus();}
  if(refreshInspector){refreshTime();syncFace();chooseJoint(activeJoint);handPanel?.refresh();}
}
if(linked){
  document.body.classList.add('lsa-linked','is-following');$('capturePanel').hidden=false;
  $('followCapture').onclick=()=>setFollowing(true);$('editCapture').onclick=()=>setFollowing(false);
  $('capturePosture').onchange=()=>{update();syncInspection();};
  $('h553Inspection').onchange=syncInspection;$('h553Region').onchange=syncInspection;
  window.addEventListener('message',e=>{
    if(e.source!==window.parent || e.origin!==location.origin)return;
    const data=e.data;
    if(data?.type==='lsa:visibility' && typeof data.visible==='boolean'){
      activeSurface=data.visible;viewer?.setVisible(activeSurface);
      if(!activeSurface){capturePlayback.reset();displayed=null;presentation=null;syncInspection();}
      if(activeSurface&&displayed!==latest)applyCapture();
    }else if(data?.type==='lsa:focus' && ready && activeSurface &&
      ['torso','body','face','hand.L','hand.R'].includes(data.focus) && activeFocus!==data.focus){
      const target=data.focus;
      run('Encuadrando la región…',async()=>{
        if(target==='face')showPage('face');
        else if(!target.startsWith('hand.') && ['hands','face'].includes(activeTab))showPage('pose');
        await focus(target);
      });
    }else if(data?.type==='lsa:frame'){
      latest=data.frame?data:null;applyCapture();
    }else if(data?.type==='lsa:point' && (data.slot===null || Number.isInteger(data.slot)&&data.slot>=0&&data.slot<553)){
      selectH553(data.slot);
    }
  });
  // An edit starts a local copy. Orbit, layers, model changes, HD and exports
  // continue following the source until a pose control is actually changed.
  const edits='#pose,#angles input,#expression,#expressions input,#autoBlink,#reset,#faceReset,#openPose,#hf-gesture,#hf-tone,#handPanel input[type=range],#handPanel .hf-cards button';
  for(const type of ['input','change','click','submit'])document.addEventListener(type,e=>{
    if(following && (e.target.closest(edits) || type==='submit'&&e.target.closest('#handPanel')))setFollowing(false,false);
  },true);
}
function refreshTime(){
  const t=$('time');t.value=currentClip?Math.round(1000*state.time/currentClip.duration):0;fill(t);
  $('timeCode').value=fmt(state.time)+' s';
}
function tick(delta){
  if(!currentClip)return;
  state.time=(state.time+delta*rate)%currentClip.duration;update();refreshTime();
  if(activeTab==='hands'&&performance.now()-lastHandRefresh>100){handPanel?.refresh();lastHandRefresh=performance.now();}
}
function playback(on){
  playing=!!(on&&viewer&&currentClip);$('play').setAttribute('aria-label',playing?'Pausar movimiento':'Reproducir movimiento');
  $('play').firstElementChild.textContent=playing?'Ⅱ':'▶';viewer?.play(playing,tick);
}
function rebuildClips(previous=currentClip,hadMotion=state.movement!=='none'){
  const originals=(info.clips||[]).filter(c=>!commonClips.some(p=>p.id===c.id));
  const common=commonClips.filter(c=>info.clips?.some(k=>k.id===c.id));
  clips=[...common,...originals];
  const node=$('clip');node.replaceChildren();
  for(const [label,items] of [['Del estudio',common],['Del personaje',originals]]){
    if(!items.length)continue;const group=document.createElement('optgroup');group.label=label;
    group.append(...items.map(c=>new Option(c.label,c.id)));node.append(group);
  }
  const matched=matchClip(previous,clips);
  const phase=previous?.duration?state.time/previous.duration:0;
  currentClip=matched||clips[0]||null;
  if(currentClip)node.value=currentClip.id;else node.add(new Option('Sin movimientos',''));
  state.time=matched?Math.min(1,Math.max(0,phase))*matched.duration:0;
  state.movement=hadMotion&&matched?matched.id:'none';
  if(!matched)playback(false);
  for(const id of ['clip','play','time','speed'])$(id).disabled=!currentClip;
  refreshTime();
}
function selectClip(id){
  const clip=clips.find(c=>c.id===id);if(!clip)return;
  delete state.capture;captureStatus();
  currentClip=clip;state.movement=id;state.time=0;update();refreshTime();
}
$('clip').onchange=e=>selectClip(e.target.value);
$('play').onclick=()=>{if(!viewer||!currentClip)return;if(!playing){delete state.capture;captureStatus();state.movement=currentClip.id;update();}playback(!playing);};
$('time').oninput=e=>{if(!currentClip)return;playback(false);delete state.capture;captureStatus();state.movement=currentClip.id;state.time=currentClip.duration*Number(e.target.value)/1000;update();refreshTime();handPanel?.refresh();};
$('speed').onchange=e=>rate=Number(e.target.value);

function chooseJoint(id){
  const row=joints.find(j=>j.id===id);if(!row)return;
  activeJoint=id;$('region').value=row.region;options($('joint'),joints.filter(j=>j.region===row.region));$('joint').value=id;
  viewer?.select(id);const fields=$('angles');fields.replaceChildren();
  for(const axis of row.axes){
    const rawAxis=['x','y','z'].indexOf(axis.id);
    const rawKey=info.originalBoneNames?.[id]||row.label;
    const byName=state.rawByActor[appearance.variant]||{};
    const rawValue=row.raw?(byName[rawKey]||byName[row.label])?.[rawAxis]:null;
    const prior=rawValue??getHandJoint(state.hands,id,axis.id)??state.adjustments[id]?.[axis.id]??0;
    slider(fields,'av-angle-'+axis.id,axis,prior,v=>Math.round(v)+'°',v=>{
      playback(false);
      if(row.raw){
        const bones=state.rawByActor[appearance.variant]??=Object.create(null);
        const angles=(bones[rawKey]||bones[row.label]||[0,0,0]).slice();
        if(rawKey!==row.label)delete bones[row.label];
        angles[rawAxis]=v;bones[rawKey]=angles;update();return;
      }
      if(handPanel?.setJoint(id,axis.id,v))return;
      (state.adjustments[id]??={})[axis.id]=v;update();handPanel?.refresh();
    });
  }
}
function buildJoints(){
  const valid=new Set(info.joints||JOINTS.map(x=>x.id));
  joints=JOINTS.filter(j=>valid.has(j.id)&&getJointControls(j.id).length).map(j=>({...j,axes:getJointControls(j.id)}));
  for(const row of info.jointRows||[])if(row.raw&&!joints.some(j=>j.id===row.id))joints.push({...row,region:'extra',axes:rawAxes});
  const groups=Object.entries(regions).filter(([id])=>joints.some(j=>j.region===id));
  options($('region'),groups.map(([id,label])=>({id,label})));
  $('jointsSection').hidden=!joints.length;
  const next=joints.some(j=>j.id===activeJoint)?activeJoint:joints[0]?.id;
  if(next)chooseJoint(next);else activeJoint=null;
  $('pose').disabled=!native(appearance.variant)&&!valid.has('pelvis');
}
$('region').onchange=e=>chooseJoint(joints.find(j=>j.region===e.target.value)?.id);
$('joint').onchange=e=>chooseJoint(e.target.value);
$('jointFocus').onclick=()=>{if(activeJoint)run('Encuadrando la articulación…',()=>focus('joint'));};
$('reset').onclick=()=>{playback(false);state.adjustments={};delete state.rawByActor[appearance.variant];chooseJoint(activeJoint);update();handPanel?.refresh();tell('Ajustes articulares restablecidos.');};
options($('pose'),POSES);
$('pose').onchange=e=>{playback(false);delete state.capture;captureStatus();state.pose=e.target.value;state.time=0;state.movement='none';state.adjustments={};update();refreshTime();chooseJoint(activeJoint);handPanel?.refresh();if(activeFocus==='body')viewer?.frame('body',false);};

function syncFace(){
  const enabled=info.faceControls||FACE_CONTROLS.map(x=>x.id);
  $('noFace').hidden=!!enabled.length;$('facialPresets').hidden=!enabled.length;
  $('autoBlink').checked=state.autoBlink;$('expression').value=state.face.expression||'neutral';
  const fields=$('expressions');fields.replaceChildren();
  for(const row of FACE_CONTROLS.filter(x=>enabled.includes(x.id))){
    slider(fields,'av-face-'+row.id,row,state.face[row.id]||0,v=>Math.round(v*100)+' %',v=>{playback(false);state.face[row.id]=v;update();});
  }
}
function syncCapturedFace(){
  if(!following)return;
  const values=presentation?.capture?.face??state.capture?.face??{};
  for(const {id} of FACE_CONTROLS){
    const field=$('av-face-'+id);
    if(!field)continue;
    const percent=Math.round(100*(values[id]??0));
    if(Math.round(100*field.value)===percent)continue;
    field.value=percent/100;fill(field);
    field.previousElementSibling.value=percent+' %';
  }
}
$('expression').onchange=e=>{playback(false);const name=e.target.value;
  state.face={lookX:state.face.lookX||0,lookY:state.face.lookY||0,expression:name,strength:1,followExpression:false,...facialPresets[name]};syncFace();update();};
$('faceReset').onclick=()=>{playback(false);state.face={expression:'neutral',strength:1,followExpression:false};syncFace();update();};
$('autoBlink').onchange=e=>{state.autoBlink=e.target.checked;update();};
function handAvailable(side){return info.joints?.includes(handsId(side))??native(appearance.variant);}
function actorName(){return actors.find(a=>a.id===appearance.variant)?.label||info.name||'Modelo importado';}
function drawModelInfo(){
  $('activeName').textContent=actorName();const portrait=actors.find(a=>a.id===appearance.variant)?.portrait;
  const stats=info.stats;
  $('modelFacts').textContent=stats?actorName()+' · '+stats.bones+' huesos · '+Math.round(stats.triangles).toLocaleString('es-AR')+' triángulos visibles':'';
  $('activePortrait').src=portrait||'mark.svg';pressed('[data-actor]','actor',appearance.variant);
  options($('outfit'),info.outfits?.length?info.outfits:[{id:'original',label:'Original'}]);
  if(!Array.from($('outfit').options).some(o=>o.value===appearance.outfit))appearance.outfit=$('outfit').options[0]?.value||'original';
  $('outfit').value=appearance.outfit;$('outfit').disabled=$('outfit').options.length<2;
  $('colorRow').hidden=native(appearance.variant)?appearance.outfit==='base':appearance.variant==='import'&&$('outfit').disabled;
  $('fabric').value=appearance.color||'#ffffff';$('pantsRow').hidden=native(appearance.variant)||!['tee','shirt'].includes(appearance.outfit);
  const any=handAvailable('left')||handAvailable('right');
  $('noHands').hidden=any;$('handPanel').hidden=!any;
  for(const b of nodes('[data-focus^="hand."]'))b.disabled=!handAvailable(b.dataset.focus==='hand.L'?'left':'right');
  const skeleton=!!info.joints?.length;for(const b of nodes('[data-mode]'))b.disabled=!skeleton&&b.dataset.mode!=='skin';
  const faceExists=!!info.faceControls?.length||info.joints?.includes('head');
  document.querySelector('[data-focus="face"]').disabled=!faceExists;
  $('completeExport').querySelector('span').textContent=native(appearance.variant)?'Personaje, atlas y 4 animaciones (.glb)':'Personaje y animaciones (.glb)';
}
function changeAppearance(patch){
  return run('Cargando el personaje…',async()=>{
    const changed=patch.variant&&patch.variant!==appearance.variant||!!patch.file;
    const old=appearance.variant,wasPlaying=playing,hadMotion=state.movement!=='none',oldClip=currentClip;
    const next=changed?{variant:patch.variant,...(wardrobes.get(patch.variant)||{outfit:native(patch.variant)?'studio':'original',color:null}),...patch}:{...appearance,...patch};
    playback(false);
    if(changed)wardrobes.set(old,{outfit:appearance.outfit,color:appearance.color});
    try{
      await viewer.setAppearance(next);
    }catch(error){
      drawModelInfo();handPanel.refresh();if(wasPlaying)playback(true);throw error;
    }
    if(next.file&&next.file!==importFile){delete state.rawByActor.import;importFile=next.file;}
    const {file,...look}=next;appearance=look;info=viewer.actorInfo();drawModelInfo();
    if(changed){
      if(viewer.handDetailSide()&&!handAvailable(activeSide))await viewer.setHandDetail(null);
      rebuildClips(oldClip,hadMotion);buildJoints();syncFace();clearSelection();update();
      if(activeMode!=='skin'&&!info.joints?.length)await mode('skin');
      if(activeFocus==='part'||activeFocus==='joint'&&!activeJoint||activeFocus.startsWith('hand.')&&!handAvailable(activeSide))await focus('body');
      else if(activeTab==='hands'&&handAvailable(activeSide))await focus(handsId(activeSide),false);
      if(wasPlaying&&state.movement!=='none')playback(true);
    }else if(wasPlaying)playback(true);
    if(activeMode==='anatomy')atlasOptions();handPanel.refresh();syncExports();syncURL();
  });
}
const grid=$('modelGrid');
for(const a of actors){const b=document.createElement('button');b.dataset.actor=a.id;
  const img=document.createElement('img');img.src=a.portrait;img.alt='';const name=document.createElement('strong');name.textContent=a.label;
  b.append(img,name);b.onclick=()=>{$('characters').close();if(a.id!==appearance.variant)changeAppearance({variant:a.id});};grid.append(b);}
$('characterPicker').onclick=()=>$('characters').showModal();
$('openModel').onclick=()=>$('modelFile').click();
$('modelFile').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  const bytes=await f.slice(0,12).arrayBuffer();if(bytes.byteLength<12||new DataView(bytes).getUint32(0,true)!==0x46546c67){tell('Elegí un archivo GLB válido.');return;}
  $('characters').close();await changeAppearance({variant:'import',file:f,outfit:'original',color:null});
  if(importFile===f&&!grid.querySelector('[data-actor="import"]')){
    const b=document.createElement('button');b.dataset.actor='import';const name=document.createElement('strong');name.textContent='Modelo importado';b.append(name);
    b.onclick=()=>{$('characters').close();if(appearance.variant!=='import')changeAppearance({variant:'import',file:importFile});};grid.append(b);drawModelInfo();
  }
};
$('outfit').onchange=e=>changeAppearance({outfit:e.target.value});
$('fabric').onchange=e=>changeAppearance({color:e.target.value});$('resetTint').onclick=()=>changeAppearance({color:null});
function applyStudio(){viewer?.setStudio(studio);}
$('pants').onchange=e=>{studio.pants=e.target.value;applyStudio();};
$('quality').onchange=e=>{studio.quality=e.target.checked?'high':'standard';applyStudio();};
$('shadows').onchange=e=>{studio.shadows=e.target.checked;applyStudio();};
$('background').oninput=e=>{studio.background=e.target.value;applyStudio();};
$('resetBackground').onclick=()=>{studio.background=null;$('background').value='#485051';applyStudio();};
$('finish').onchange=e=>{finish=e.target.value;viewer?.setFinish(finish);};
for(const b of nodes('[data-light]'))b.onclick=()=>{light=b.dataset.light;pressed('[data-light]','light',light);viewer?.setLight(light);};
for(const [host,id,label,min,max,value] of [
  ['lightSliders','exposure','Exposición',.5,1.8,1],['lightSliders','environment','Luz de entorno',0,1.5,1],
  ['surfaceSliders','detail','Microdetalle',0,1.7,1],['surfaceSliders','cloth','Rugosidad de la tela',.25,1,.75]]){
  slider($(host),id,{label,min,max,step:.01},value,v=>Math.round(v*100)+' %',v=>{
    if(id==='exposure'){exposure=v;viewer?.setExposure(v);}else{studio[id]=v;applyStudio();}
  });
}

function syncURL(){
  if(!ready)return;const url=new URL(location.href);url.search='';
  if(linked)url.searchParams.set('lsa','1');
  if(appearance.variant!=='female'&&appearance.variant!=='import')url.searchParams.set('actor',appearance.variant);
  if(activeTab!=='pose')url.searchParams.set('panel',activeTab);
  if(activeTab==='hands')url.searchParams.set('side',activeSide);
  if(url.href!==location.href)history.replaceState(null,'',url);
}
function syncExports(){
  const hd=!!viewer?.handDetailSide();
  $('atlasExport').hidden=activeMode!=='anatomy'||hd;$('handExport').hidden=!hd;$('handAtlasExport').hidden=!hd||activeMode!=='anatomy';
}
function showPage(tab){
  activeTab=tab;pressed('[data-tab]','tab',tab);nodes('[data-page]').forEach(p=>p.hidden=p.dataset.page!==tab);syncURL();
  if(tab==='face')syncCapturedFace();
}
function markFocus(key){
  surfaceStatus();
  activeFocus=key;pressed('[data-focus]','focus',key);
  if(linked && activeSurface)window.parent.postMessage({type:'lsa:focus-changed',focus:key},location.origin);
  const base=key==='part'&&selectedStructure?selectedStructure.name:frames[key]||'Cuerpo completo';
  $('frameTitle').textContent=base+(viewer?.handDetailSide()&&key.startsWith('hand.')?' · HD':'');
}
async function focus(key,reorient=true){
  const isHand=key.startsWith('hand.');let switchedDetail=false;
  if(viewer.handDetailSide()&&!isHand){await viewer.setHandDetail(null);clearSelection();if(activeMode==='anatomy')atlasOptions();}
  if(isHand){const side=key==='hand.L'?'left':'right';if(!handAvailable(side))return;
    if(viewer.handDetailSide()&&viewer.handDetailSide()!==side){await viewer.setHandDetail(side);switchedDetail=true;clearSelection();if(activeMode==='anatomy')atlasOptions();}
    activeSide=side;showPage('hands');handPanel.refresh();
  }
  if(!switchedDetail)viewer.frame(key,reorient);markFocus(key);syncExports();syncURL();
}
async function switchTab(tab){
  const previousTab=activeTab;showPage(tab);
  if(tab==='hands'){
    if(!handAvailable(activeSide))activeSide=activeSide==='left'?'right':'left';
    if(handAvailable(activeSide))await focus(handsId(activeSide));
  }else if(tab==='face'&&(info.joints?.includes('head')||info.faceControls?.length)){
    if(activeMode!=='skin')await mode('skin');await focus('face');
  }else if(tab==='pose'){
    chooseJoint(activeJoint);
    if(viewer.handDetailSide()||previousTab==='face'||previousTab==='hands')await focus('body');
  }
}
for(const b of nodes('[data-tab]'))b.onclick=()=>run('Actualizando el inspector…',()=>switchTab(b.dataset.tab));
for(const b of nodes('[data-focus]'))b.onclick=()=>run('Encuadrando…',async()=>{
  const key=b.dataset.focus;if(key==='face')showPage('face');else if(!key.startsWith('hand.')&&['hands','face'].includes(activeTab))showPage('pose');
  await focus(key);
});
function makeHands(){
  handPanel=attachHandPanel($('handPanel'),{
    getState:()=>state.hands,getBodyState:runtimeState,getJointChannels:()=>viewer?.handChannels(),
    getSide:()=>activeSide,getDetail:()=>!!viewer?.handDetailSide(),notify:tell,
    onChange:h=>{state.hands=h;playback(false);update();},
    onSide:side=>run('Encuadrando la mano…',async()=>{if(!handAvailable(side)){tell('Esta mano no está articulada en el modelo.');return;}await focus(handsId(side));}),
    onDetail:on=>run(on?'Cargando la mano de detalle…':'Volviendo al personaje…',async()=>{
      await viewer.setHandDetail(on?activeSide:null);clearSelection();markFocus(handsId(activeSide));
      if(activeMode==='anatomy')atlasOptions();handPanel.refresh();syncExports();
    })
  });
}
function showStructure(s){
  selectedStructure=s;$('structure').textContent=s?.name||'Tocá una estructura para identificarla.';$('isolate').disabled=!s;
}
function clearSelection(){isolated=false;viewer?.releaseStructure();showStructure(null);$('atlasSearch').value='';$('showAll').hidden=true;}
function atlasOptions(){
  const entries=viewer.structures();$('atlasNames').replaceChildren(...entries.map(s=>new Option(s.name,s.name)));
  $('atlasDescription').textContent=viewer.handDetailSide()?'Anatomía de la mano de detalle.':info.anatomyLabel||(native(appearance.variant)?'Atlas registrado de BodyParts3D.':'Referencia anatómica del rig.');
}
async function mode(next){
  if(next!=='skin'&&!info.joints?.length&&!viewer.handDetailSide())return;
  await viewer.showMode(next);activeMode=next;pressed('[data-mode]','mode',next);$('layersPanel').hidden=next!=='anatomy';
  $('viewStatus').textContent=next==='rig'?'Tocá una articulación':'';if(next==='anatomy')atlasOptions();syncExports();
}
for(const b of nodes('[data-mode]'))b.onclick=()=>run('Cambiando la visualización…',()=>mode(b.dataset.mode));
for(const b of nodes('[data-layer]'))b.onclick=()=>{
  const key=b.dataset.layer;if(isolated){clearSelection();markFocus(viewer.handDetailSide()?handsId(activeSide):'body');}
  layers[key]=!layers[key];b.setAttribute('aria-pressed',String(layers[key]));viewer?.showLayer(key,layers[key]);showStructure(null);
};
$('atlasSearch').oninput=e=>{
  const q=fold(e.target.value),entries=viewer?.structures()||[];
  showStructure(q?(entries.find(x=>fold(x.name)===q)||entries.find(x=>fold(x.name).includes(q))):null);
};
$('isolate').onclick=()=>{if(selectedStructure){viewer.isolateStructure(selectedStructure.id);isolated=true;$('showAll').hidden=false;markFocus('part');}};
$('showAll').onclick=()=>{clearSelection();const key=viewer.handDetailSide()?handsId(activeSide):'body';viewer.frame(key,false);markFocus(key);};
function pickedJoint(id){
  if(linked&&following){
    const filter=$('h553Region').value,handFocus={'hand.L':'left','hand.R':'right'}[activeFocus];
    const slot=observedSlotForJoint(id,displayed?.frame,viewer.handDetailSide(),filter==='all'?handFocus:filter);
    if(slot!==null)shareH553(slot);
  }
  const finger=/^(thumb|index|middle|ring|pinky)([123])\.([LR])$/.exec(id);
  if(finger&&(activeTab==='hands'||viewer.handDetailSide())){
    activeSide=finger[3]==='L'?'left':'right';showPage('hands');handPanel.selectJoint(['thumb','index','middle','ring','pinky'].indexOf(finger[1]),+finger[2]-1);viewer.select(id);
  }else{showPage('pose');chooseJoint(id);}
  $('viewStatus').textContent=joints.find(j=>j.id===id)?.label||id;
}
$('zoomIn').onclick=()=>viewer?.zoom(.8);$('zoomOut').onclick=()=>viewer?.zoom(1.24);$('flip').onclick=()=>viewer?.flip();$('frame').onclick=()=>viewer?.frame();
const closeMenu=()=>{$('exportMenu').hidden=true;$('export').setAttribute('aria-expanded','false');};
$('export').onclick=e=>{e.stopPropagation();const m=$('exportMenu');m.hidden=!m.hidden;$('export').setAttribute('aria-expanded',String(!m.hidden));};
document.addEventListener('click',e=>{if(!e.target.closest('#exportMenu'))closeMenu();});
document.addEventListener('keydown',e=>{if(e.key==='Escape')closeMenu();else if(e.key.toLowerCase()==='f'&&!e.target.closest('input,select,textarea,button,dialog'))viewer?.frame();});
$('help').onclick=()=>$('guide').showModal();for(const b of nodes('[data-close]'))b.onclick=()=>b.closest('dialog').close();
for(const dialog of nodes('dialog'))dialog.onclick=e=>{if(e.target!==dialog)return;const r=dialog.getBoundingClientRect();if(e.clientX<r.left||e.clientX>r.right||e.clientY<r.top||e.clientY>r.bottom)dialog.close();};
async function save(kind){
  closeMenu();if(!viewer)return;playback(false);
  const base='manus-'+slug(actorName());
  if(following&&!state.capture?.support.some(Boolean)){tell('Esperá un cuadro con puntos observados para exportar.');return;}
  if(kind==='pose'){
    const pose=state.capture?{...state,capture:observation()}:state;
    download(new Blob([JSON.stringify(poseDocument(pose,appearance.variant,state.capture?null:currentClip),null,2)],{type:'application/json'}),base+'-pose.json');
    return;
  }
  if(['anatomy','handAnatomy'].includes(kind)&&!isolated&&Object.values(layers).every(v=>!v)){tell('Activá una capa para exportarla.');return;}
  const visual=kind==='visual';
  const exportState=runtimeState(visual);
  const modelKind=visual?(viewer.handDetailSide()?'hand':'skin'):kind;
  await run('Preparando la descarga…',async()=>{
    if(kind==='image')download(await viewer.image(),base+'.png');
    else{const suffix={complete:'completo',skin:'en-pose',anatomy:'anatomia',hand:'mano-'+activeSide,handAnatomy:'anatomia-mano-'+activeSide};
      exportingPose=true;
      try{
        viewer.applyState(exportState);
        const name=visual?suffix[modelKind]+'-ajuste-visual-'+exportState.sampleIndex:suffix[kind];
        download(await viewer.exportModel(modelKind,exportState.movement==='none'?null:exportState.movement,currentClip?.duration),base+'-'+name+'.glb');
      }finally{exportingPose=false;update();}}
    tell('Descarga preparada.');
  });
}
for(const [id,kind] of Object.entries({completeExport:'complete',modelExport:'skin',visualExport:'visual',atlasExport:'anatomy',pngExport:'image',poseExport:'pose',savePose:'pose',handExport:'hand',handAtlasExport:'handAnatomy'}))$(id).onclick=()=>save(kind);
$('openPose').onclick=()=>$('poseFile').click();
$('poseFile').onchange=async e=>{
  const f=e.target.files[0];e.target.value='';if(!f)return;
  await run('Cargando pose…',async()=>{
    const doc=JSON.parse(await f.text());const p=parsePoseFile(doc,state,appearance.variant);
    playback(false);state=p.state;
    if(p.full){
      const prevClip=p.clip,mapped=matchClip(prevClip,clips);currentClip=mapped||clips[0]||null;
      state.time=mapped?Math.min(1,state.time/prevClip.duration)*mapped.duration:0;
      state.movement=p.movingPose&&mapped?mapped.id:'none';$('clip').value=currentClip?.id||'';
    }
    $('pose').value=state.pose;update();captureStatus();refreshTime();syncFace();chooseJoint(activeJoint);handPanel.refresh();
    if(p.side&&handAvailable(p.side))await focus(handsId(p.side));tell('Pose aplicada a '+actorName()+'.');
  });
};
async function start(){
  busy();makeHands();
  viewer=await createAvatarViewer($('avCanvas'),{joint:pickedJoint,point:shareH553,structure:showStructure,message:tell,signing:linked,
    inspection(readout){$('h553Readout').textContent=readout;}},appearance);
  info=viewer.actorInfo();$('engine').textContent=viewer.engine;drawModelInfo();buildJoints();syncFace();rebuildClips();
  update();viewer.setLight(light);viewer.setExposure(exposure);viewer.setFinish(finish);applyStudio();
  ready=true;handPanel.refresh();clearSelection();syncExports();
  const panel=route.get('panel');
  if(['hands','face','studio'].includes(panel))await switchTab(panel);
  else if(linked)await focus('torso');
  else viewer.frame('body');
  if(route.get('selector')==='1')$('characters').showModal();syncURL();busy();
  if(linked){
    window.manusRecordingCanvas=()=>viewer.recordingCanvas();
    window.manusReleaseRecordingCanvas=()=>viewer.releaseRecordingCanvas();
    viewer.setVisible(activeSurface);applyCapture();
    window.parent.postMessage({type:'lsa:ready'},location.origin);
  }
}
try{await start();}catch(error){
  console.error(error);ready=false;$('loading').hidden=false;$('loadText').textContent='No se pudo iniciar el estudio.';
  const b=document.createElement('button');b.textContent='Reintentar';b.onclick=()=>location.reload();$('loading').append(b);
}
