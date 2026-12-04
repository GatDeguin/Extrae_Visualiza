import {scaleReference} from '../visualization_tools/lsa_tensor_studio/web/anthropometry.js';

export function setupCalibration(canvas, getFrame, redraw) {
  const button=document.getElementById('set-scale'), clear=document.getElementById('clear-scale');
  const output=document.getElementById('scale-status'), mm=document.getElementById('reference-mm');
  let points=[], recording=false, reference=null, pendingMM=null;
  function stop() {
    recording=false;canvas.classList.remove('is-measuring');button.setAttribute('aria-pressed','false');
  }
  function reset() {
    points=[]; reference=null; stop();output.textContent='Medidas relativas a la altura de la imagen.';
  }
  button.onclick=()=>{
    if(!getFrame())return;
    if(recording){points=[];stop();redraw();return;}
    pendingMM=mm.valueAsNumber;
    if(!Number.isFinite(pendingMM)||pendingMM<=0){mm.reportValidity();return;}
    points=[];recording=true;canvas.classList.add('is-measuring');
    button.setAttribute('aria-pressed','true');
    canvas.scrollIntoView({block:'nearest'});canvas.focus({preventScroll:true});
    output.textContent='Elegí los dos extremos de la referencia en la imagen.';
  };
  function selectPoint(point) {
    if(!recording)return;
    points.push(point);
    if(points.length===2) {
      const f=getFrame();reference=scaleReference(...points,f.width,f.height,pendingMM);stop();
      output.textContent=reference?'Escala del plano de referencia guardada.':'Puntos demasiado próximos. Volvé a medir.';
      if(!reference)points=[];
    }else output.textContent='Elegí el segundo extremo.';
    redraw();
  }
  canvas.addEventListener('pointerdown',e=>{
    if(!recording)return;
    const box=canvas.getBoundingClientRect(),scale=Math.min(box.width/canvas.width,box.height/canvas.height);
    const width=scale*canvas.width,height=scale*canvas.height;
    const x=(e.clientX-box.left-(box.width-width)/2)/width, y=(e.clientY-box.top-(box.height-height)/2)/height;
    if(x>=0&&x<=1&&y>=0&&y<=1)selectPoint([x,y]);
  });
  let cursor=[.5,.5];
  canvas.addEventListener('keydown',e=>{
    if(!recording)return;
    const move={ArrowLeft:[-1,0],ArrowRight:[1,0],ArrowUp:[0,-1],ArrowDown:[0,1]}[e.key];
    if(move) {e.preventDefault();cursor=cursor.map((v,i)=>Math.max(0,Math.min(1,v+move[i]*(e.shiftKey?.04:.005))));redraw();}
    else if(e.key==='Enter'){e.preventDefault();selectPoint([...cursor]);}
    else if(e.key==='Escape'){reset();redraw();}
  });
  clear.onclick=()=>{reset();redraw();};
  reset();
  return {reset,get reference(){return reference;},paint(ctx){
    const w=canvas.width,h=canvas.height;
    ctx.save();ctx.strokeStyle='#ffdf70';ctx.fillStyle='#ffdf70';ctx.lineWidth=2;ctx.beginPath();
    points.forEach(([x,y],i)=>{if(i===0)ctx.moveTo(x*w,y*h);else ctx.lineTo(x*w,y*h);});ctx.stroke();
    for(const [x,y] of points){ctx.beginPath();ctx.arc(x*w,y*h,4,0,2*Math.PI);ctx.fill();}
    if(recording){const x=cursor[0]*w,y=cursor[1]*h;ctx.beginPath();ctx.moveTo(x-5,y);ctx.lineTo(x+5,y);ctx.moveTo(x,y-5);ctx.lineTo(x,y+5);ctx.stroke();}
    ctx.restore();
  }};
}
