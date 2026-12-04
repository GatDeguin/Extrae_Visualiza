import {HAND_CALIBRATION} from './hand-calibration.js';
import {evaluatePose} from './avatar-poses.js';

const digits=['thumb','index','middle','ring','pinky'];
const digitNames=['Pulgar','Índice','Medio','Anular','Meñique'];
const libraryKey='manus.savedPoses.v1';
const gestures={
  rest:'Reposo',grip:'Puño',ok:'Pinza',peace:'Victoria',point:'Señalar',
  straight:'Abierta',cup:'Ahuecada',hold:'Sujetar',thumb:'Pulgar arriba',five:'Dedos separados',
  pinch:'Pinza lateral','pinch-flat':'Pinza plana',grip1:'Agarre suave',grip5:'Agarre pleno'
};
const cards={rest:'rest',grip:'grip',ok:'pinch',peace:'peace'};
const limit=(n,a,b)=>Math.max(a,Math.min(b,n));
const emptyOverrides=()=>Array.from({length:5},()=>[null,null,null]);
const newSide=()=>({enabled:false,preset:'rest',overrides:emptyOverrides(),spread:[0,0,0,0,0],tone:null});
export function createHandState(){return {right:newSide(),left:newSide()};}
const canon=(side,d,j)=>digits[d]+(j+1)+(side==='left'?'.L':'.R');
const axes=(d,j)=>j===0?d===0?[-19,44]:[-21,88]:j===1?d===0?[-8,57]:[-8,95]:d===0?[-12,78]:[-12,64];
const spreadLimits=d=>d===0?[-18,46]:[-16,20];
function safePose(value){
  return value&&Object.hasOwn(gestures,value.preset)&&Array.isArray(value.overrides)&&value.overrides.length===5&&
    value.overrides.every(r=>Array.isArray(r)&&r.length===3&&r.every(v=>v===null||Number.isFinite(v)&&v>=0&&v<=100))&&
    (!value.spread||(Array.isArray(value.spread)&&value.spread.length===5&&value.spread.every(v=>Number.isFinite(v)&&Math.abs(v)<=22)));
}
function settings(hands,side){const v=hands?.[side];return safePose(v)?v:newSide();}
function copyHand(h){return {...h,overrides:h.overrides.map(row=>row.slice()),spread:[...(h.spread||[0,0,0,0,0])]};}
function scalarFlex(cal,h,d,j,amount){
  const reference=cal.percent[h.preset][d][j],rest=cal.targets[h.preset][d][j];
  if(amount===null||amount===undefined||Math.abs(amount-reference)<.0001)return rest;
  const open=cal.targets.straight[d][j],closed=cal.targets.grip[d][j];
  // Preserve the authored swing at the preset and move the joint along the
  // signed curl arc. Flexion of the thumb base has the opposite sign here.
  const arc=closed-open;
  return limit(rest+arc*(amount-reference)/100,...axes(d,j));
}
function inverseFlex(cal,h,d,j,degrees){
  const reference=cal.percent[h.preset][d][j],rest=cal.targets[h.preset][d][j];
  const arc=cal.targets.grip[d][j]-cal.targets.straight[d][j];
  return limit(reference+(arc?(degrees-rest)*100/arc:0),0,100);
}
function sideAngle(cal,h,d){return limit(cal.targets[h.preset][d][3]+(h.spread?.[d]||0),...spreadLimits(d));}
function splitId(id){const m=/^(thumb|index|middle|ring|pinky)([123])\.([LR])$/.exec(id);return m&&[m[3]==='L'?'left':'right',digits.indexOf(m[1]),Number(m[2])-1];}
export function getHandJoint(hands,id,axis){
  const item=splitId(id);if(!item)return null;
  const [side,d,j]=item,h=settings(hands,side),cal=HAND_CALIBRATION[side];
  if(!h.enabled)return null;
  if(axis==='side'&&j===0)return sideAngle(cal,h,d);
  if(axis==='flex')return scalarFlex(cal,h,d,j,h.overrides[d][j]);
  return null;
}
// The two source skeletons have different bind poses, phalanx lengths and axes.
// The calibration was fitted to corresponding joint directions on the real rigs.
export function withHandEdits(state={}){
  const hands=state.hands;if(!hands||(!hands.left?.enabled&&!hands.right?.enabled))return state;
  const targets={},adjustments={...state.adjustments},baseline=evaluatePose({...state,adjustments:{},handTargets:null}).channels;
  for(const side of ['right','left']){
    const h=settings(hands,side),cal=HAND_CALIBRATION[side];
    if(!h.enabled)continue;
    for(let d=0;d<5;d++)for(let j=0;j<3;j++){
      const id=canon(side,d,j),t={flex:scalarFlex(cal,h,d,j,h.overrides[d][j])};
      if(j===0)t.side=sideAngle(cal,h,d);
      targets[id]=t;adjustments[id]={...adjustments[id]};
      for(const [axis,value] of Object.entries(t))adjustments[id][axis]=value-(baseline[id]?.[axis]||0);
    }
  }
  return {...state,handTargets:targets,adjustments};
}
export function resolvedHand(hands,side,body={},channels=null){
  const h=copyHand(settings(hands,side));if(h.enabled)return h;
  const live=channels||evaluatePose(body||{}).channels,cal=HAND_CALIBRATION[side];
  for(let d=0;d<5;d++){
    for(let j=0;j<3;j++)h.overrides[d][j]=inverseFlex(cal,h,d,j,live[canon(side,d,j)]?.flex||0);
    h.spread[d]=limit((live[canon(side,d,0)]?.side||0)-cal.targets[h.preset][d][3],-22,22);
  }
  return h;
}
export function legacyHandPose(data){
  if(data?.format!=='manus-pose'||data.version!==1||!['right','left'].includes(data.hand))return null;
  const h={...newSide(),enabled:true,preset:data.preset,overrides:data.flexionPercent,spread:data.abductionDegrees||[0,0,0,0,0],tone:Number.isInteger(data.tone)?limit(data.tone,0,3):null};
  return safePose(h)?{side:data.hand,hand:h}:null;
}
export function attachHandPanel(host,opts){
  let digit=0,saved=[];const presetButtons=[];
  const make=(tag,cls,label)=>{const e=document.createElement(tag);if(cls)e.className=cls;if(label)e.textContent=label;return e;};
  const add=(parent,...children)=>{parent.append(...children);return parent;};
  const button=(label,action,cls)=>{const e=make('button',cls,label);e.type='button';e.onclick=action;return e;};
  const group=(label)=>{const g=make('div','hf-group');g.setAttribute('role','group');g.setAttribute('aria-label',label);return g;};
  const notify=message=>opts.notify?.(message);
  const readSide=()=>opts.getSide()==='left'?'left':'right';
  const read=()=>settings(opts.getState(),readSide());
  const resolved=()=>resolvedHand(opts.getState(),readSide(),opts.getBodyState?.(),opts.getJointChannels?.());
  function write(h,side=readSide()){opts.onChange({...opts.getState(),[side]:h});refresh();}
  function edit(fn){const h=resolved();h.enabled=true;h.savedId='';fn(h);write(h);}
  function preset(key){const current=read();write({...newSide(),enabled:true,preset:key,tone:current.tone});}
  const panel=make('section','hf-panel'),sideRow=group('Lado de la mano'),viewRow=group('Modelo de la mano');
  const sideOptions=[['left','Izquierda'],['right','Derecha']].map(([id,label])=>[id,button(label,()=>opts.onSide(id))]);
  const viewOptions=[[false,'En el cuerpo'],[true,'Detalle HD']].map(([v,label])=>[v,button(label,()=>opts.onDetail(v))]);
  add(sideRow,...sideOptions.map(x=>x[1]));add(viewRow,...viewOptions.map(x=>x[1]));
  const activeLabel=make('h3',null,'Mano'),edge=make('div','hf-field'),select=make('select','wide');select.id='hf-gesture';select.setAttribute('aria-label','Gesto de la mano');
  const imageRow=group('Gestos de mano');imageRow.classList.add('hf-cards');
  for(const [key,file] of Object.entries(cards)){
    const b=button('',()=>preset(key));const img=make('img');img.alt='';img.src=new URL('./assets/'+file+'.png',import.meta.url).href;add(b,img,make('span',null,gestures[key]));imageRow.append(b);presetButtons.push([key,b]);
  }
  function loadCustom(){
    try{const raw=JSON.parse(localStorage.getItem(libraryKey)||'[]');saved=Array.isArray(raw)?raw.filter(x=>safePose(x)&&typeof x.id==='string'&&typeof x.name==='string'):[];}catch{saved=[];}
    select.replaceChildren(new Option('Seguir al personaje','follow'));
    for(const [key,label] of Object.entries(gestures))select.add(new Option(label,key));
    const custom=make('optgroup');custom.label='Gestos guardados';for(const entry of saved)custom.append(new Option(entry.name,entry.id));
    if(custom.childElementCount)select.append(custom);const manual=new Option('Personalizada','manual');manual.hidden=true;select.add(manual);
  }
  select.onchange=()=>{if(select.value==='follow'){write({...newSide(),tone:read().tone});return;}if(Object.hasOwn(gestures,select.value)){preset(select.value);return;}const entry=saved.find(i=>i.id===select.value);if(entry)write({...copyHand(entry),savedId:entry.id,tone:read().tone,enabled:true});};
  function slider(container,id,title,min,max,callback){
    const row=make('div','av-slider'),label=make('label',null,title),out=make('output'),input=make('input');
    input.type='range';input.min=min;input.max=max;input.step=1;input.id='hf-'+id;label.htmlFor=input.id;out.htmlFor=input.id;
    input.oninput=()=>callback(Number(input.value));add(row,label,out,input);container.append(row);return {label,input,out};
  }
  function value(r,v,suffix,hi){
    if(hi!==undefined)r.input.max=Math.round(hi);
    r.input.value=Math.round(v);r.out.textContent=r.input.value+suffix;
    r.input.style.setProperty('--fill',(100*(+r.input.value- +r.input.min)/(+r.input.max- +r.input.min))+'%');
    r.input.setAttribute('aria-valuetext',r.out.textContent);
  }
  const controls=make('div','hf-sliders'),master=digits.map((_,i)=>slider(controls,'finger-'+i,digitNames[i],0,100,v=>edit(h=>h.overrides[i]=[v,v,v])));
  const fine=make('details','hf-fine');fine.append(make('summary',null,'Editar falanges'));
  const finger=make('select','wide');finger.setAttribute('aria-label','Dedo');digitNames.forEach((n,i)=>finger.add(new Option(n,i)));finger.onchange=()=>{digit=+finger.value;refresh();};
  const rows=make('div','hf-sliders'),joints=[0,1,2].map(j=>slider(rows,'joint-'+j,'',0,90,v=>edit(h=>{h.overrides[digit][j]=limit(v/HAND_CALIBRATION[readSide()].limits[digit][j]*100,0,100);})));
  const spread=slider(rows,'spread','Separación lateral',-22,22,v=>edit(h=>h.spread[digit]=v));add(fine,finger,rows);
  const toneLabel=make('label',null,'Tono de la mano de detalle'),tone=make('select','wide');tone.id='hf-tone';toneLabel.htmlFor=tone.id;
  ['Del personaje','Claro','Natural','Oliva','Profundo'].forEach((name,i)=>tone.add(new Option(name,i-1)));tone.onchange=()=>write({...read(),tone:+tone.value===-1?null:+tone.value});
  const toneField=add(make('div','hf-field'),toneLabel,tone);
  const saveForm=make('form','hf-save');const text=make('input');text.placeholder='Nombre del gesto';text.setAttribute('aria-label','Nombre del gesto');text.required=true;text.maxLength=60;
  const save=make('button',null,'Guardar gesto');save.type='submit';add(saveForm,text,save);
  saveForm.onsubmit=e=>{e.preventDefault();const name=text.value.trim();if(!name)return;const h=resolved(),id='pose-'+Date.now().toString(36);const entry={id,name,preset:h.preset,overrides:h.overrides.map(r=>[...r]),spread:[...h.spread]};try{loadCustom();localStorage.setItem(libraryKey,JSON.stringify([...saved,entry]));}catch{notify('No se pudo guardar el gesto en este navegador.');return;}loadCustom();text.value='';write({...h,enabled:true,savedId:id});notify('Gesto guardado');};
  const label=make('label',null,'Gesto');label.htmlFor=select.id;add(edge,label,select);
  add(panel,activeLabel,sideRow,viewRow,edge,imageRow,controls,fine,toneField,saveForm);
  host.replaceChildren(panel);loadCustom();
  function refresh(){
    const side=readSide(),h=resolved(),cal=HAND_CALIBRATION[side],detail=!!opts.getDetail();
    activeLabel.textContent='Mano '+(side==='right'?'derecha':'izquierda');toneField.hidden=!detail;
    for(const [key,b] of sideOptions)b.setAttribute('aria-pressed',key===side);
    for(const [key,b] of viewOptions)b.setAttribute('aria-pressed',key===detail);
    const manual=h.overrides.some(r=>r.some(v=>v!==null))||h.spread.some(v=>v!==0);
    select.value=!h.enabled?'follow':saved.some(x=>x.id===h.savedId)?h.savedId:manual?'manual':h.preset;
    for(const [key,b] of presetButtons)b.setAttribute('aria-pressed',h.enabled&&!manual&&key===h.preset);
    tone.value=h.tone??-1;finger.value=digit;
    const values=h.overrides.map((r,d)=>r.map((v,j)=>v??cal.percent[h.preset][d][j]));
    master.forEach((r,d)=>value(r,values[d].reduce((a,b)=>a+b,0)/3,' %'));
    joints.forEach((r,j)=>{r.label.textContent=(digit===0?['Base del pulgar','Falange proximal','Falange distal']:['Falange proximal','Falange media','Falange distal'])[j];const max=cal.limits[digit][j];value(r,values[digit][j]*max/100,'°',max);});
    value(spread,h.spread[digit],'°');
  }
  function setJoint(id,axis,v){
    const parts=splitId(id);if(!parts)return false;
    const [side,d,j]=parts,h=copyHand(settings(opts.getState(),side)),cal=HAND_CALIBRATION[side];if(!h.enabled)return false;
    if(axis==='flex')h.overrides[d][j]=inverseFlex(cal,h,d,j,v);
    else if(axis==='side'&&j===0)h.spread[d]=limit(v-cal.targets[h.preset][d][3],-22,22);
    else return false;
    h.savedId='';write(h,side);return true;
  }
  refresh();
  return {refresh,setJoint,selectJoint(d,j){if(!Number.isInteger(d)||d<0||d>4)return;digit=d;fine.open=true;refresh();if(Number.isInteger(j)&&joints[j])joints[j].input.focus({preventScroll:true});},dispose(){panel.remove();}};
}
