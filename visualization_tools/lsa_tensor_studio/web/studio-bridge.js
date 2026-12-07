const views = {avatar:'Avatar completo / torso', face:'Rostro', pose:'Cuerpo',
  left:'Mano izquierda', right:'Mano derecha'};

export function normalizeAvatarRoute(url) {
  if (url.searchParams.get('view') === 'manus') url.searchParams.set('view','avatar');
  url.searchParams.delete('modo');
  return url;
}

export function packageQuery(item, fields = {}) {
  const query = { id: item.id, ...fields };
  if (item.tensor_index_sha256) query.tensor_sha256 = item.tensor_index_sha256;
  return query;
}

export function createAvatarWorkspace(root, bridge) {
  const doc=root.ownerDocument;
  const toolbar=doc.createElement('div');
  toolbar.className='avatar-workspace-bar';
  const title=doc.createElement('h3');
  title.className='avatar-workspace-title';
  title.textContent='Avatar 2.0';
  const framing=doc.createElement('div');
  framing.className='avatar-framing';
  const label=doc.createElement('label');
  const select=doc.createElement('select');
  select.id=`${root.id}-framing`;
  label.htmlFor=select.id;
  label.textContent='Encuadre';
  select.setAttribute('aria-controls',root.querySelector('section').id);
  for (const [value,text] of Object.entries(views)) {
    const option=doc.createElement('option');
    option.value=value;option.textContent=text;
    select.append(option);
  }
  bridge.watchFocus(view=>{select.value=view;});
  select.addEventListener('change',()=>bridge.setFocus(select.value));
  framing.append(label,select);
  toolbar.append(title,framing);
  root.prepend(toolbar);
}

const validSlot=slot=>slot===null || Number.isInteger(slot) && slot>=0 && slot<553;

export function createStudioBridge({mount, getModel, onPoint, initialFocus, onFocus}) {
  let focus=Object.hasOwn(views,initialFocus) ? initialFocus : 'avatar';
  let slot=null, source=null;
  const focusListeners=new Set();

  function setPoint(next) {
    if (!validSlot(next) || next===slot) return;
    slot=next;
    getModel()?.selectPoint(slot);
    onPoint?.(slot);
  }
  function setFocus(view) {
    if (!Object.hasOwn(views,view) || view===focus) return;
    focus=view;
    getModel()?.setView(focus);
    for (const listener of focusListeners) listener(focus);
    onFocus?.(focus);
  }
  mount.addEventListener('avatar-point',event=>setPoint(event.detail));
  mount.addEventListener('avatar-focus',event=>setFocus(event.detail));
  return {
    setPoint, setFocus,
    get focus(){return focus;},
    watchFocus(listener){
      listener(focus);
      focusListeners.add(listener);
      return ()=>focusListeners.delete(listener);
    },
    syncModel(angle){
      getModel()?.setView(focus,angle);
      if (slot!==null) getModel()?.selectPoint(slot);
    },
    updateSource(next){
      if (source!==null && source!==next) setPoint(null);
      source=next;
    },
  };
}
