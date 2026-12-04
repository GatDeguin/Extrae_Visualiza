// Both viewers keep ownership of the clock, source and current frame.
const studioUrl = new URL('./manus-estudio/index.html?lsa=1', import.meta.url);

export function createStudioBridge(host) {
  const document = host.ownerDocument;
  const window = document.defaultView;
  const status = host.querySelector('[role="status"]');
  let iframe;
  let visible = false;
  let ready = false;
  let latest = {type: 'lsa:frame', frame: null, source: '', caption: ''};

  function send(message) {
    iframe?.contentWindow?.postMessage(message, studioUrl.origin);
  }

  function synchronize() {
    send({type: 'lsa:visibility', visible});
    if (visible) send(latest);
  }

  window.addEventListener('message', event => {
    if (!iframe || event.source !== iframe.contentWindow || event.origin !== studioUrl.origin) return;
    if (event.data?.type !== 'lsa:ready') return;
    ready = true;
    status.hidden = true;
    synchronize();
  });

  return {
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
