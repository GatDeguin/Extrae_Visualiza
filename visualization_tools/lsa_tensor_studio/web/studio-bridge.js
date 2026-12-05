// Both viewers keep ownership of the clock, source and current frame.
const studioUrl = new URL('./manus-estudio/index.html?lsa=1', import.meta.url);

const modes = {personaje:'Personaje MANUS', puntos:'Reconstrucción 3D', comparar:'Comparar'};

export function avatarModeFromRoute(params) {
  const mode=params.get('modo');
  if (Object.hasOwn(modes,mode)) return mode;
  return params.get('view')==='avatar' || (!params.has('view') && ['vista','angulo','ejercicio'].some(k=>params.has(k)))
    ? 'puntos' : 'personaje';
}

// Both hosts use these same surfaces and transport modes. Each renderer is
// constructed lazily and keeps its inspector, camera and edited state.
export function createAvatarWorkspace(root, onChange) {
  const doc=root.ownerDocument;
  const toolbar=doc.createElement('div');
  toolbar.className='avatar-workspace-bar';
  toolbar.setAttribute('role','group');
  toolbar.setAttribute('aria-label','Representación del avatar');
  const surfaces=Array.from(root.querySelectorAll('[data-avatar-surface]'));
  const buttons=Object.entries(modes).map(([key,label])=>{
    const button=doc.createElement('button');
    button.type='button';button.textContent=label;button.dataset.avatarMode=key;
    button.setAttribute('aria-controls',surfaces.filter(el=>key==='comparar'||el.dataset.avatarSurface===key).map(el=>el.id).join(' '));
    button.addEventListener('click',()=>onChange(key));
    toolbar.append(button);return button;
  });
  root.prepend(toolbar);
  return function show(mode){
    root.dataset.mode=mode;
    for(const el of surfaces)el.hidden=mode!=='comparar' && mode!==el.dataset.avatarSurface;
    for(const button of buttons)button.setAttribute('aria-pressed',String(button.dataset.avatarMode===mode));
  };
}

const studioFocus={avatar:'torso',pose:'body',face:'face',left:'hand.L',right:'hand.R'};
const sourceFocus=Object.fromEntries(Object.entries(studioFocus).map(([view,focus])=>[focus,view]));
const validSlot=slot=>slot===null || Number.isInteger(slot) && slot>=0 && slot<553;

export function createStudioBridge(host, {mount, getModel, onPoint}={}) {
  const document = host.ownerDocument;
  const window = document.defaultView;
  const status = host.querySelector('[role="status"]');
  let iframe;
  let visible = false;
  let ready = false;
  let latest = {type: 'lsa:frame', frame: null, source: '', caption: ''};
  let focus=null, slot=null;

  function send(message) {
    iframe?.contentWindow?.postMessage(message, studioUrl.origin);
  }

  function synchronize() {
    send({type: 'lsa:visibility', visible});
    if (visible) {
      send(latest);
      if(focus)send({type:'lsa:focus',focus});
      if(slot!==null)send({type:'lsa:point',slot});
    }
  }

  function setPoint(next){
    if(!validSlot(next) || next===slot)return;
    slot=next;
    getModel?.()?.selectPoint?.(slot);
    onPoint?.(slot);
    if(ready && (visible || slot===null))send({type:'lsa:point',slot});
  }
  mount?.addEventListener('avatar-point',event=>setPoint(event.detail));
  mount?.addEventListener('avatar-focus',event=>{
    const next=studioFocus[event.detail];
    if(!next || next===focus)return;
    focus=next;
    if(visible && ready)send({type:'lsa:focus',focus});
  });
  window.addEventListener('message', event => {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== studioUrl.origin) return;
    if(event.data?.type==='lsa:point-changed' && ready && visible){
      setPoint(event.data.slot);
      return;
    }
    if(event.data?.type==='lsa:focus-changed' && ready && visible && sourceFocus[event.data.focus]){
      focus=event.data.focus;
      getModel?.()?.setView?.(sourceFocus[focus]);
      return;
    }
    if (event.data?.type !== 'lsa:ready') return;
    ready = true;
    status.hidden = true;
    synchronize();
  });

  return {
    setPoint,
    syncModel(){
      if(focus)getModel?.()?.setView?.(sourceFocus[focus]);
      if(slot!==null)getModel?.()?.selectPoint?.(slot);
    },
    setVisible(selected) {
      if (visible === selected) return;
      visible = selected;
      if (!iframe && visible) {
        iframe = document.createElement('iframe');
        iframe.className = 'manus-iframe';
        iframe.title = 'Estudio MANUS de avatares 3D';
        iframe.addEventListener('load', () => {
          if (!iframe.contentDocument?.getElementById('avCanvas')) {
            ready = false;
            status.textContent = 'No se pudo abrir el estudio MANUS.';
            status.hidden = false;
            return;
          }
          status.hidden = true;
          synchronize();
        });
        iframe.src = studioUrl.href;
        host.append(iframe);
      } else if (ready) synchronize();
    },
    update(frame, source, caption, playing = Boolean(frame?.playbackOnly), stream = source) {
      if (latest.frame === frame && latest.source === source && latest.caption === caption &&
          latest.playing === playing && latest.stream === stream) return;
      if(slot!==null && (!frame || (latest.frame && stream!==latest.stream)))setPoint(null);
      latest = {type: 'lsa:frame', frame, source, caption, playing, stream};
      if (visible && ready) send(latest);
    },
    recordingCanvas() {
      return visible && ready ? iframe.contentDocument?.defaultView?.manusRecordingCanvas?.() : null;
    },
    releaseRecordingCanvas() {
      iframe?.contentDocument?.defaultView?.manusReleaseRecordingCanvas?.();
    }
  };
}
