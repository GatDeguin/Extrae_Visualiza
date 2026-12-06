import {validDigest} from './repos-train.mjs';

const familyNames={
  point_image_velocity:'Puntos en la imagen',
  point_signing_velocity:'Puntos en el marco corporal',
  hand_left_local_xyz_velocity:'Mano izquierda · XYZ local',
  hand_right_local_xyz_velocity:'Mano derecha · XYZ local',
  joint_hand_left_velocity:'Mano izquierda · ángulos',
  joint_hand_right_velocity:'Mano derecha · ángulos',
  hand_left_palm_turn_speed:'Giro de la palma izquierda',
  hand_right_palm_turn_speed:'Giro de la palma derecha',
  joint_pose_velocity:'Cuerpo · ángulos',
  region_face_velocity:'Rostro · puntos locales',
  region_mouth_velocity:'Boca · puntos locales',
  region_eye_left_velocity:'Ojo izquierdo · puntos locales',
  region_eye_right_velocity:'Ojo derecho · puntos locales',
  face_blendshapes_velocity:'Rostro · expresiones',
  relation_velocity:'Relaciones entre puntos',
};
const units={
  display_width:['anchos de imagen','anchos de imagen²/s'],
  shoulder_width:['anchos de hombros','anchos de hombros²/s'],
  hand_local_scale:['escalas locales de mano','escalas locales de mano²/s'],
  face_local_scale:['escalas locales de rostro','escalas locales de rostro²/s'],
  mouth_local_scale:['escalas locales de boca','escalas locales de boca²/s'],
  eye_local_scale:['escalas locales de ojo','escalas locales de ojo²/s'],
  blendshape_coefficient:['coeficientes de expresión','coeficientes de expresión²/s'],
  rad:['rad','rad²/s'],
};
const namedPoints={11:'Hombro izquierdo',12:'Hombro derecho',13:'Codo izquierdo',14:'Codo derecho',
  15:'Muñeca izquierda · pose',16:'Muñeca derecha · pose',33:'Rostro',34:'Punta de la nariz',
  46:'Centro del labio superior',47:'Centro del labio inferior',501:'Centro del iris derecho',506:'Centro del iris izquierdo'};
const fingers=['Pulgar','Índice','Medio','Anular','Meñique'];
const joints=['base','nudillo proximal','nudillo distal','yema'];
const thumbJoints=['base','nudillo metacarpofalángico','nudillo interfalángico','yema'];
const h553PointFamilies=new Set(['point_image_velocity','point_signing_velocity']);
const integerFormat=new Intl.NumberFormat('es-AR',{maximumFractionDigits:0});
const shortNumber=new Intl.NumberFormat('es-AR',{maximumSignificantDigits:6});
const durationFormat=new Intl.NumberFormat('es-AR',{maximumFractionDigits:3});

function pointName(index) {
  if (index>=511 && index<=552) {
    const right=index>=532, side=right ? 'derecha' : 'izquierda';
    const local=index-(right ? 532 : 511);
    if (!local) return 'Muñeca '+side+' · mano';
    const finger=Math.floor((local-1)/4), joint=(local-1)%4;
    return fingers[finger]+' · '+(finger ? joints : thumbJoints)[joint]+' · '+side;
  }
  return namedPoints[index] || 'Punto H553 '+index;
}

function pointOption(index) {
  const label=pointName(index);
  return label.startsWith('Punto H553 ') ? label : label+' · H553 '+index;
}

function channelLabel(family, index, channels) {
  const name=family.name;
  const region=name.match(/^region_(.*)_velocity$/)?.[1];
  if (region) {
    const point=channels.local_regions?.[region]?.slots?.[index];
    return point==null ? 'Punto local '+index : pointOption(point);
  }
  if (name==='hand_left_local_xyz_velocity') return pointOption(511+index);
  if (name==='hand_right_local_xyz_velocity') return pointOption(532+index);
  if (name==='face_blendshapes_velocity') return channels.face_blendshapes?.[index] || 'Expresión '+index;
  if (name==='relation_velocity') {
    const edge=channels.relation_edges?.[index];
    return edge ? pointOption(edge.source)+' → '+pointOption(edge.target) : 'Relación '+index;
  }
  return channels.kinematics?.[name.replace(/_velocity$/,'')]?.[index] || 'Canal '+index;
}

function axesFor(name) {
  if (name==='point_image_velocity') return ['X · derecha de la imagen','Y · abajo en la imagen'];
  if (name==='point_signing_velocity') return ['X · izquierda anatómica','Y · arriba'];
  if (name==='relation_velocity') return ['X relativo','Y relativo'];
  return ['X local','Y local','Z local'];
}

function ms(microseconds) {
  return durationFormat.format(Number(microseconds)/1000)+' ms';
}

export function setupPooledMotion(panel) {
  const find=suffix=>panel.querySelector('#pooled-motion-'+suffix);
  const file=find('file'), status=find('status'), data=find('data'), clock=find('clock'), provenance=find('provenance');
  const families=find('family'), channel=find('channel'), axis=find('axis'), shortcut=find('point-shortcut'), point=find('point');
  const pointFields=find('point-controls'), channelField=find('channel-label'), axisField=find('axis-label');
  const range=find('frame-range'), time=find('time'), pts=find('pts'), support=find('support'), metrics=find('metrics');
  const displacement=find('displacement'), displacementLabel=find('displacement-label'), energy=find('energy');
  const coverage=find('coverage'), meter=find('meter'), bits=find('bits');
  let sequence=null, operation=null, archive=null, revision=0, wantedSlot=null;
  let byFamily=new Map(), family=null, wantedGroup=null, key=null, loaded=null, reading=null;

  const points=[...Object.keys(namedPoints).map(Number),511,515,519,523,527,531,532,536,540,544,548,552].sort((a,b)=>a-b);
  const named=new Set(points.map(String));
  shortcut.replaceChildren(new Option('Otro índice H553',''),...points.map(i=>new Option(pointOption(i),String(i))));
  shortcut.value=point.value;

  function announce(element,state,message) {
    if (element.dataset.state!==state) element.dataset.state=state;
    if (element.textContent!==message) element.textContent=message;
  }

  function value(element,raw,label='—') {
    if (raw===undefined) delete element.dataset.value;
    else element.dataset.value=String(raw);
    element.textContent=label;
  }

  function clearValues() {
    value(displacement);
    value(energy);
    value(coverage);
    delete coverage.dataset.durationUs;
    meter.hidden=true;
    value(bits);
  }

  function clearArchive() {
    operation?.abort();
    operation=null;
    archive=null;
    family=null;
    byFamily.clear();
    loaded=null;
    reading=null;
    key=null;
    wantedGroup=null;
    data.hidden=true;
    clearValues();
    range.textContent=time.textContent=pts.textContent='—';
  }

  function setSequence(next) {
    if (next===sequence) return;
    revision++;
    sequence=next;
    wantedSlot=null;
    clearArchive();
    file.value='';
    const paired=next?.frames?.length && validDigest(next.points_sha256) && validDigest(next.tensor_index_sha256);
    file.disabled=!paired;
    announce(status,paired ? 'waiting' : 'unavailable',paired
      ? 'Elegí el ZIP de movimiento agrupado de esta generación de tensores.'
      : 'Abrí una secuencia H553 del Estudio con huellas de puntos y tensores.');
  }

  function componentIndex() {
    const pointFamily=h553PointFamilies.has(family.name);
    const item=family.shape.length ? pointFamily ? point.valueAsNumber : Number(channel.value) : 0;
    if (!Number.isInteger(item) || item<0 || item>=(family.shape[0] ?? 1)) return null;
    return family.shape.length===2 ? item*family.shape[1]+Number(axis.value) : item;
  }

  function renderComponent() {
    if (!panel.open || !wantedGroup || !family || loaded?.key!==key) return;
    const index=componentIndex();
    if (index===null) {
      clearValues();
      announce(support,'missing','Ingresá un índice H553 de 0 a '+(family.shape[0]-1)+'.');
      return;
    }
    const {row}=loaded;
    const observed=Number(row.observedUs[index]), total=Number(wantedGroup.durationUs);
    const intervalCount=wantedGroup.nativeIntervals;
    const bitOffset=index*Math.ceil(archive.groupSize/8);
    let mask='';
    for (let i=0;i<intervalCount;i++) mask+=String((row.observedBits[bitOffset+(i>>3)]>>(i&7))&1);
    const seen=mask.replaceAll('0','').length;
    value(bits,mask,mask.match(/.{1,8}/g)?.join(' ') || '—');
    const [lengthUnit,energyUnit]=units[family.unit] || [family.unit,family.unit+'²/s'];
    const amount=row.displacement[index], integral=row.energyIntegral[index];
    value(displacement,observed ? amount : undefined,observed ? shortNumber.format(amount)+' '+lengthUnit : '—');
    value(energy,observed ? integral : undefined,observed ? shortNumber.format(integral)+' '+energyUnit : '—');
    const percent=durationFormat.format(100*observed/total);
    value(coverage,observed,ms(observed)+' de '+ms(total)+' · '+percent+' %');
    coverage.dataset.durationUs=String(total);
    meter.value=observed/total;
    meter.setAttribute('aria-valuetext',percent+' por ciento');
    meter.hidden=false;
    announce(support,observed ? 'valid' : 'missing',observed
      ? seen+' de '+intervalCount+' intervalos con soporte en este componente.'
      : 'Sin observación de este componente en el grupo.');
  }

  function renderClock(group) {
    if (!group) {
      range.textContent=time.textContent=pts.textContent='—';
      return;
    }
    range.textContent=integerFormat.format(group.firstFrameIndex)+' → '+integerFormat.format(group.lastFrameIndex);
    time.textContent=ms(group.firstTimestampUs)+' → '+ms(group.lastTimestampUs);
    pts.textContent=group.ptsValid
      ? group.firstPts+' → '+group.lastPts+' · base '+group.timeBaseNumerator+'/'+group.timeBaseDenominator+' s'
      : 'Sin PTS nativo en este grupo';
  }

  async function readLatest() {
    if (reading || !panel.open || !archive || !wantedGroup || !family || loaded?.key===key) return;
    const request={archive,key,group:wantedGroup.index,name:family.name};
    reading=request;
    try {
      const row=await request.archive.readFamily(request.group,request.name);
      if (reading===request && request.key===key) {
        loaded={key:request.key,row};
        renderComponent();
      }
    } catch (error) {
      if (reading===request && request.key===key) {
        clearArchive();
        file.value='';
        announce(status,'error','No se pudo leer el grupo del ZIP. '+error.message);
      }
    } finally {
      if (reading===request) {
        reading=null;
        if (request.key!==key) void readLatest();
      }
    }
  }

  function refreshGroup() {
    if (!archive || !panel.open || !family) return;
    const group=wantedSlot===null ? null : archive.groupForFrame(wantedSlot);
    const next=group ? group.index+':'+family.name : null;
    if (next===key && group) {
      if (loaded?.key===key) renderComponent();
      else void readLatest();
      return;
    }
    if (next===null && !wantedGroup && support.dataset.state==='gap') return;
    if (wantedGroup?.index!==group?.index) renderClock(group);
    key=next;
    wantedGroup=group;
    loaded=null;
    metrics.hidden=!group;
    clearValues();
    if (group) {
      announce(support,'pending','Leyendo el soporte del grupo…');
      void readLatest();
    } else announce(support,'gap','Este cuadro no cierra un intervalo agrupado.');
  }

  function showFrame(slot) {
    const next=Number.isSafeInteger(slot) && slot>=0 && slot<(sequence?.frames?.length ?? 0) ? slot : null;
    if (next===wantedSlot) return;
    wantedSlot=next;
    if (panel.open && archive && next!==null && wantedGroup &&
        archive.groupForFrame(next)?.index===wantedGroup.index) return;
    refreshGroup();
  }

  function chooseFamily() {
    family=byFamily.get(families.value);
    if (!family) return;
    const isPoint=h553PointFamilies.has(family.name);
    pointFields.hidden=!isPoint;
    channelField.hidden=isPoint || !family.shape.length;
    axisField.hidden=family.shape.length!==2;
    if (!channelField.hidden) {
      channel.replaceChildren(...Array.from({length:family.shape[0]},(_,i)=>
        new Option(channelLabel(family,i,archive.channels),String(i))));
    }
    if (!axisField.hidden) {
      const previous=axis.value;
      axis.replaceChildren(...axesFor(family.name).slice(0,family.shape[1]).map((label,i)=>new Option(label,String(i))));
      if (previous!=='' && Number(previous)<family.shape[1]) axis.value=previous;
    }
    displacementLabel.textContent=family.name.endsWith('_palm_turn_speed') ? 'Ángulo recorrido' : 'Desplazamiento';
    refreshGroup();
  }

  families.addEventListener('change',chooseFamily);
  channel.addEventListener('change',renderComponent);
  axis.addEventListener('change',renderComponent);
  shortcut.addEventListener('change',()=>{
    if (!shortcut.value) {
      point.focus();
      return;
    }
    point.value=shortcut.value;
    renderComponent();
  });
  point.addEventListener('input',()=>{
    shortcut.value=named.has(point.value) ? point.value : '';
    renderComponent();
  });
  panel.addEventListener('toggle',refreshGroup);
  file.addEventListener('change',async()=>{
    const source=file.files[0];
    if (!source || file.disabled) return;
    const requested=++revision, paired=sequence;
    clearArchive();
    const controller=new AbortController();
    operation=controller;
    announce(status,'loading','Verificando el ZIP y su reloj con la secuencia…');
    try {
      const {openPooledMotion}=await import('./pooled-motion-reader.mjs');
      if (requested!==revision) return;
      const opened=await openPooledMotion(source,paired,{signal:controller.signal});
      if (requested!==revision) return;
      archive=opened;
      byFamily=new Map(archive.families.map(value=>[value.name,value]));
      const names=Object.keys(familyNames).filter(name=>byFamily.has(name));
      for (const name of byFamily.keys()) if (!Object.hasOwn(familyNames,name)) names.push(name);
      families.replaceChildren(...names.map(name=>new Option(familyNames[name] || name,name)));
      if (byFamily.has('point_image_velocity')) families.value='point_image_velocity';
      clock.textContent=integerFormat.format(archive.groups)+' grupos · '+integerFormat.format(archive.nativeIntervals)
        +' intervalos nativos · hasta '+integerFormat.format(archive.groupSize)+' por grupo.';
      provenance.textContent=archive.coverageMatched
        ? 'El reloj y la cobertura de intervalos coinciden con la secuencia H553.'
        : 'Se cotejaron el reloj y los intervalos presentes en el ZIP.';
      announce(status,'ready','ZIP verificado con esta secuencia.');
      data.hidden=false;
      chooseFamily();
    } catch (error) {
      if (requested!==revision) return;
      clearArchive();
      file.value='';
      announce(status,'error','No se pudo abrir el ZIP. '+error.message);
    }
  });
  return {setSequence,showFrame};
}
