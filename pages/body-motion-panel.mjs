import {validDigest} from './repos-train.mjs';

const pointCount = 553;
const motionTerms = ['image','origin','basis','scale'];
const signs = new Intl.NumberFormat('es-AR',{signDisplay:'exceptZero',maximumFractionDigits:6,useGrouping:false});
const milliseconds = new Intl.NumberFormat('es-AR',{maximumFractionDigits:6,useGrouping:false});
const count = new Intl.NumberFormat('es-AR');
const shortcuts = [
  ['Cuerpo', [[11,'Hombro izquierdo'],[12,'Hombro derecho'],[13,'Codo izquierdo'],[14,'Codo derecho'],
    [15,'Muñeca izquierda · pose'],[16,'Muñeca derecha · pose'],[25,'Rodilla izquierda'],[26,'Rodilla derecha']]],
  ['Mano izquierda', [[511,'Muñeca izquierda · mano'],[515,'Pulgar izquierdo · yema'],
    [519,'Índice izquierdo · yema'],[523,'Medio izquierdo · yema'],[527,'Anular izquierdo · yema'],[531,'Meñique izquierdo · yema']]],
  ['Mano derecha', [[532,'Muñeca derecha · mano'],[536,'Pulgar derecho · yema'],
    [540,'Índice derecho · yema'],[544,'Medio derecho · yema'],[548,'Anular derecho · yema'],[552,'Meñique derecho · yema']]],
  ['Rostro', [[34,'Punta de la nariz'],[46,'Centro del labio superior'],[47,'Centro del labio inferior'],
    [501,'Centro del iris derecho'],[506,'Centro del iris izquierdo']]],
];

export function setupBodyMotion(panel) {
  const find = suffix => panel.querySelector('#body-motion-'+suffix);
  const file = find('file'), status = find('status'), shortcut = find('shortcut'), pointField = find('point');
  const data = find('data'), support = find('support'), clock = find('clock');
  const frame = find('frame'), time = find('time'), interval = find('interval'), pts = find('pts');
  const cells = [...motionTerms,'sum'].map(term=>['x','y'].map(axis=>find(term+'-'+axis)));
  const shortcutIndexes=new Set(shortcuts.flatMap(([,points])=>points.map(([index])=>String(index))));
  shortcut.append(new Option('Otro índice H553',''));
  for (const [label,points] of shortcuts) {
    const group=document.createElement('optgroup');
    group.label=label;
    for (const [index,name] of points) group.append(new Option(name,String(index)));
    shortcut.append(group);
  }
  shortcut.value=pointField.value;

  let sequence = null, archive = null, operation = null, version = 0;
  let wantedSlot = null, row = null, reading = null;

  function setStatus(state,message) {
    status.dataset.state=state;
    status.textContent=message;
  }

  function setSupport(state,message) {
    if (support.dataset.state===state && support.textContent===message) return;
    support.dataset.state=state;
    support.textContent=message;
  }

  function setValue(cell,value) {
    if (value===undefined) {
      if (Object.hasOwn(cell.dataset,'value')) delete cell.dataset.value;
      if (cell.textContent!=='—') cell.textContent='—';
      return;
    }
    const raw=String(value);
    if (cell.dataset.value===raw) return;
    cell.dataset.value=raw;
    cell.textContent=signs.format(value);
  }

  function renderPoint() {
    const point=pointField.valueAsNumber;
    const validPoint=Number.isInteger(point) && point>=0 && point<pointCount;
    const observed=validPoint && Boolean(row?.valid[point]);
    const sums=[0,0];
    motionTerms.forEach((term,i)=>{
      const component=row?.components['point_motion_'+term];
      for (let axis=0;axis<2;axis++) {
        const value=observed ? component[2*point+axis] : undefined;
        if (observed) sums[axis]+=value;
        setValue(cells[i][axis],value);
      }
    });
    for (let axis=0;axis<2;axis++) setValue(cells.at(-1)[axis],observed ? sums[axis] : undefined);
    if (!validPoint) setSupport('missing','Ingresá un índice de 0 a 552.');
    else if (!row) setSupport('pending','Esperando el cuadro de la secuencia…');
    else if (observed) setSupport('valid','Punto con soporte en este intervalo.');
    else if (wantedSlot===0) setSupport('missing','La primera muestra no tiene intervalo anterior.');
    else setSupport('missing','Punto sin soporte verificado en este intervalo.');
  }

  function renderFrame() {
    frame.textContent=row ? count.format(row.frameIndex) : '—';
    time.textContent=row ? count.format(row.timestampUs)+' µs' : '—';
    interval.textContent=row?.deltaSeconds>0 ? milliseconds.format(1000*row.deltaSeconds)+' ms' : '—';
    if (!row) pts.textContent='—';
    else if (!row.ptsValid) pts.textContent='Sin PTS válido';
    else if ([row.pts,row.timeBaseNumerator,row.timeBaseDenominator].every(value=>typeof value==='string' && value.length)) {
      pts.textContent=row.pts+' · base '+row.timeBaseNumerator+'/'+row.timeBaseDenominator+' s';
    } else pts.textContent='PTS válido · valor no disponible';
    renderPoint();
  }

  function clearArchive() {
    operation?.abort();
    operation=null;
    archive=null;
    reading=null;
    row=null;
    data.hidden=true;
    clock.textContent='';
    renderFrame();
  }

  function setSequence(next) {
    if (next===sequence) return;
    sequence=next;
    version++;
    wantedSlot=null;
    clearArchive();
    file.value='';
    const eligible=next?.frames?.length && validDigest(next.points_sha256) && validDigest(next.tensor_index_sha256);
    file.disabled=!eligible;
    if (eligible) setStatus('waiting','Elegí el ZIP de movimiento corporal de esta generación de tensores.');
    else setStatus('unavailable','Abrí una secuencia H553 del Estudio con huellas de puntos y tensores.');
  }

  async function readLatest() {
    if (reading || !archive || !panel.open || wantedSlot===null || row) return;
    const request={archive,slot:wantedSlot};
    reading=request;
    try {
      const loaded=await request.archive.readFrame(request.slot);
      if (reading===request && request.slot===wantedSlot && panel.open) {
        row=loaded;
        renderFrame();
      }
    } catch (error) {
      if (reading===request) {
        clearArchive();
        file.value='';
        setStatus('error','No se pudo leer el cuadro del ZIP. '+error.message);
      }
    } finally {
      if (reading===request) {
        reading=null;
        if (wantedSlot!==request.slot) void readLatest();
      }
    }
  }

  function showFrame(slot) {
    const next=Number.isSafeInteger(slot) && slot>=0 && slot<(sequence?.frames?.length ?? 0) ? slot : null;
    if (next===wantedSlot) return;
    wantedSlot=next;
    const displayedRow=row;
    row=null;
    if (!archive || !panel.open) return;
    if (displayedRow) renderFrame();
    void readLatest();
  }

  shortcut.addEventListener('change',()=>{
    if (!shortcut.value) {
      pointField.focus();
      return;
    }
    pointField.value=shortcut.value;
    renderPoint();
  });
  pointField.addEventListener('input',()=>{
    shortcut.value=shortcutIndexes.has(pointField.value) ? pointField.value : '';
    renderPoint();
  });
  panel.addEventListener('toggle',()=>{
    if (panel.open && archive) {
      renderFrame();
      void readLatest();
    }
  });
  file.addEventListener('change',async()=>{
    const selected=file.files[0];
    if (file.disabled) {
      file.value='';
      return;
    }
    if (!selected) return;
    const current=++version, paired=sequence;
    clearArchive();
    const controller=new AbortController();
    operation=controller;
    setStatus('loading','Verificando la huella y el reloj del ZIP…');
    try {
      const {openBodyMotion}=await import('./body-motion-reader.mjs');
      if (current!==version) return;
      const opened=await openBodyMotion(selected,paired,{signal:controller.signal});
      if (current!==version) return;
      archive=opened;
      data.hidden=false;
      clock.textContent=opened.nativeClockMatched
        ? 'Los PTS nativos y su base de tiempo coinciden con la secuencia H553.'
        : 'Se cotejó el reloj disponible en la secuencia H553. El PTS nativo se muestra desde el ZIP.';
      setStatus('ready','ZIP verificado con esta secuencia.');
      renderFrame();
      void readLatest();
    } catch (error) {
      if (current!==version) return;
      clearArchive();
      file.value='';
      setStatus('error','No se pudo abrir el ZIP. '+error.message);
    }
  });
  return {setSequence,showFrame};
}
