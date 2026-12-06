// Keep only the static MediaPipe resources in memory. Each capture gets its own graph.
async function loadBytes(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('No se pudo cargar MediaPipe.');
  return response.arrayBuffer();
}

export async function loadLandmarkerFactory() {
  const { FilesetResolver, HolisticLandmarker } = await import('./vendor/mediapipe/vision_bundle.mjs');
  const assets = new URL('./vendor/mediapipe/', import.meta.url);
  const paths = await FilesetResolver.forVisionTasks(new URL('wasm', assets).href);
  const modelBytes = await loadBytes(new URL('holistic_landmarker.task', assets));
  const { wasmLoaderPath, wasmBinaryPath } = paths;
  const modelAssetBuffer = new Uint8Array(modelBytes);
  let tail = Promise.resolve();
  let disposed = false;

  function releaseCanvas(canvas) {
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.width = canvas.height = 0;
  }

  async function create() {
    if (disposed) throw new Error('MediaPipe ya se cerró.');
    const canvas = document.createElement('canvas');
    let tracker;
    try {
      tracker = await HolisticLandmarker.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
        baseOptions: { modelAssetBuffer, delegate: 'CPU' }, canvas, runningMode: 'VIDEO',
        outputFaceBlendshapes: true, outputPoseSegmentationMasks: false,
      });
    } catch (error) {
      releaseCanvas(canvas);
      throw error;
    } finally {
      for (const script of [...document.scripts]) {
        if (script.src === wasmLoaderPath) script.remove();
      }
    }
    let lastTimestamp = -1;
    return {
      detect(frame, timestamp) {
        lastTimestamp = Math.max(lastTimestamp + 1, Math.floor(timestamp));
        return tracker.detectForVideo(frame, lastTimestamp);
      },
      close() {
        if (!tracker) return;
        try { tracker.close(); } catch (error) {
          console.error('Cierre de MediaPipe', error);
        } finally {
          tracker = undefined;
          releaseCanvas(canvas);
        }
      },
    };
  }

  return {
    open() {
      // The bundled loader sets a global factory while creating the WASM instance.
      const next = tail.then(create);
      tail = next.then(() => {}, () => {});
      return next;
    },
    dispose() {
      disposed = true;
        },
  };
}
