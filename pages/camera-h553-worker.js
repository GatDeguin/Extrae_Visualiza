// The vendored WASM loader uses importScripts to expose its factory in a classic Worker.
let tracker;
let raster;
let paint;

self.addEventListener('message', async ({data})=>{
  const {id,operation} = data;
  try {
    if (operation==='open') {
      if (typeof OffscreenCanvas!=='function' || typeof VideoFrame!=='function')
        throw Error('El navegador no ofrece los recursos de MediaPipe en el Worker.');
      const {loadLandmarkerFactory} = await import('../safari_prototype/site/landmarker.mjs');
      const factory = await loadLandmarkerFactory();
      tracker = await factory.open();
      raster = new OffscreenCanvas(1,1);
      paint = raster.getContext('2d');
      if (!paint) throw Error('El Worker no pudo preparar los cuadros de cámara.');
      self.postMessage({id,recipe:tracker.recipe});
      return;
    }
    const {frame,timestampMs} = data;
    try {
      if (operation!=='detect' || !tracker || !frame) throw Error('Operación inválida del Worker MediaPipe.');
      if (raster.width!==frame.displayWidth || raster.height!==frame.displayHeight) {
        raster.width = frame.displayWidth;
        raster.height = frame.displayHeight;
      }
      paint.drawImage(frame,0,0);
      self.postMessage({id,result:tracker.detect(raster,timestampMs)});
    } finally {
      frame?.close();
    }
  } catch (error) {
    self.postMessage({id,error:error.message || String(error)});
  }
});
