import {readCues,captionAt} from './subtitulos.mjs';
const $=id=>document.getElementById(id);
const versions=['Video original','Avatar anterior','Avatar nuevo'];
const labels=['Configuración de los dedos','Orientación','Ubicación','Movimiento','Contacto','Rasgos no manuales'];
let files=[],order=[],responses=[],urls=[],started=0,viewed=false;
let cues=[],subtitleRequest=0;
function reviewCaption() {
  $('review-caption').textContent=captionAt(cues,$('review-video').currentTime);
}
$('review-video').addEventListener('timeupdate',reviewCaption);
$('review-subs').onchange=async()=>{
  const file=$('review-subs').files[0],request=++subtitleRequest;
  cues=[];reviewCaption();if(!file)return;
  try {
    const parsed=readCues(await file.text());
    if(request!==subtitleRequest)return;
    cues=parsed;reviewCaption();
    $('message').textContent=cues.length?cues.length+' intervalos de revisión.':'No se encontraron intervalos SRT o VTT.';
  } catch {if(request===subtitleRequest)$('message').textContent='No se pudo leer el archivo.';}
};
for(const label of labels) {
  const item=document.createElement('label'), box=document.createElement('input');
  box.type='checkbox';box.value=label;item.append(box,label);$('contrasts').append(item);
}
function shuffled() {
  const a=[0,1,2];
  for(let i=2;i>0;i--){
    const r=new Uint32Array(1),limit=2**32-2**32%(i+1);
    do{crypto.getRandomValues(r);}while(r[0]>=limit);
    const j=r[0]%(i+1);[a[i],a[j]]=[a[j],a[i]];
  }
  return a;
}
function show() {
  $('progress').textContent='Presentación '+(responses.length+1)+' de 3';
  $('stimulus').src=urls[order[responses.length]];
  $('respond').reset();$('message').textContent='';started=0;viewed=false;
}
$('stimulus').onplay=()=>{if(!started)started=performance.now();};
$('stimulus').ontimeupdate=()=>{if(started && $('stimulus').currentTime>0)viewed=true;};
$('stimulus').onerror=()=>{$('message').textContent='El navegador no puede reproducir este formato. Volvé a la preparación con otro video.';$('setup').hidden=false;$('trial').hidden=true;};
$('setup').onsubmit=e=>{
  e.preventDefault();files=[...$('setup').querySelectorAll('[type=file]')].map(el=>el.files[0]);
  urls.forEach(URL.revokeObjectURL);urls=files.map(f=>URL.createObjectURL(f));
  order=shuffled();responses=[];cues=[];subtitleRequest++;$('review-subs').value='';reviewCaption();
  $('setup').hidden=true;$('done').hidden=true;$('trial').hidden=false;show();
};
$('respond').onsubmit=e=>{
  e.preventDefault();
  if(!viewed && !(started && $('stimulus').played.length)){
    $('message').textContent='Reproducí el estímulo antes de responder.';return;
  }
  const answer=$('answer').value.trim();if(!answer)return;
  const index=order[responses.length];
  responses.push({presentation:responses.length+1,version:versions[index],response:answer,
    exact_text_match:answer.normalize('NFC').toLocaleLowerCase('es')===$('expected').value.trim().normalize('NFC').toLocaleLowerCase('es'),
    difficulty:[...$('contrasts').querySelectorAll(':checked')].map(el=>el.value),response_ms:Math.round(performance.now()-started)});
  $('stimulus').pause();
  if(responses.length<3){show();return;}
  $('trial').hidden=true;$('done').hidden=false;$('reference').textContent='Referencia de significado · '+$('expected').value;
  $('review').replaceChildren(...versions.map((v,i)=>new Option(v,String(i))));$('review-video').src=urls[0];
  $('message').textContent='Revisá las respuestas libres con la persona que evalúa la LSA. La coincidencia textual sólo compara la escritura.';
};
$('review').onchange=()=>{$('review-video').src=urls[Number($('review').value)];};
$('save').onclick=()=>{
  const result={schema:'lsa-blind-review/1',sample:$('sample').value,participant:$('participant').value||null,
    reference:$('expected').value,order:order.map(i=>versions[i]),responses};
  const a=document.createElement('a');a.download='lectura-lsa.json';a.href=URL.createObjectURL(new Blob([JSON.stringify(result,null,2)],{type:'application/json'}));a.click();setTimeout(()=>URL.revokeObjectURL(a.href),2000);
};
$('again').onclick=()=>{$('review-video').pause();$('done').hidden=true;$('setup').hidden=false;$('message').textContent='';};
window.addEventListener('pagehide',()=>urls.forEach(URL.revokeObjectURL));
