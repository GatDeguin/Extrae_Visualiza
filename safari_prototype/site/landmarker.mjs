// Keep only the static MediaPipe resources in memory. Each capture gets its own graph.
import {localDigest} from '../../pages/local-digest.mjs';

// Published runtime inventory, checked against the corresponding vendored files in CI.
export const MEDIAPIPE_RUNTIME = Object.freeze({
  "vision_bundle.mjs": "a2a949bbaaae3b3de25c12172f2bbd39a703482c8103399a15edebb09e3f72a3",
  "wasm/vision_wasm_internal.js": "2aa5fd3fdd3d8208cd7587df0bb19fb6925c4ea16a76dd025aedc1f64d6a6309",
  "wasm/vision_wasm_internal.wasm": "225bc06c0f51a9cf31fea0e9e0b0243e9e01fb5ef332cc1a7fa6656dbdfdaabf"
});

async function digest(bytes) {
  if (!globalThis.crypto?.subtle) return localDigest(bytes,'SHA-256');
  return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),
    byte => byte.toString(16).padStart(2,'0')).join('');
}

async function loadBytes(url) {
  const response = await fetch(url, { redirect: 'error' });
  if (!response.ok) throw new Error('No se pudo cargar MediaPipe.');
  return response.arrayBuffer();
}

export async function loadLandmarkerFactory() {
  const assets = new URL('./vendor/mediapipe/', import.meta.url);
  const [{FilesetResolver, HolisticLandmarker}, modelBytes] = await Promise.all([
    import('./vendor/mediapipe/vision_bundle.mjs'),
    loadBytes(new URL('holistic_landmarker.task', assets)),
  ]);
  const paths = await FilesetResolver.forVisionTasks(new URL('wasm', assets).href);
  const { wasmLoaderPath, wasmBinaryPath } = paths;
  const modelHash = await digest(modelBytes);
  const recipe = Object.freeze({
    schema:'lsa-mediapipe-web-recipe/1', model_sha256:modelHash,
    bundle_sha256:MEDIAPIPE_RUNTIME['vision_bundle.mjs'],
    wasm_loader_sha256:MEDIAPIPE_RUNTIME[wasmLoaderPath.slice(assets.href.length)],
    wasm_binary_sha256:MEDIAPIPE_RUNTIME[wasmBinaryPath.slice(assets.href.length)],
    delegate:'CPU', running_mode:'VIDEO', face_blendshapes:true, pose_segmentation:false, reflected_by_app:false,
  });
  if (![recipe.bundle_sha256, recipe.wasm_loader_sha256, recipe.wasm_binary_sha256].every(
    value => typeof value==='string' && /^[a-f0-9]{64}$/u.test(value))) {
    throw new Error('El runtime elegido de MediaPipe no figura en el inventario local.');
  }
  const modelAssetBuffer = new Uint8Array(modelBytes);
  let tail = Promise.resolve();
  let disposed = false;

  function releaseCanvas(canvas) {
    canvas.getContext('webgl2')?.getExtension('WEBGL_lose_context')?.loseContext();
    canvas.width = canvas.height = 0;
  }

  async function create() {
    if (disposed) throw new Error('MediaPipe ya se cerró.');
    const canvas = typeof document === 'undefined' ? new OffscreenCanvas(1,1) : document.createElement('canvas');
    let tracker;
    try {
      tracker = await HolisticLandmarker.createFromOptions({ wasmLoaderPath, wasmBinaryPath }, {
        baseOptions: { modelAssetBuffer, delegate:recipe.delegate }, canvas, runningMode:recipe.running_mode,
        outputFaceBlendshapes:recipe.face_blendshapes, outputPoseSegmentationMasks:recipe.pose_segmentation,
      });
    } catch (error) {
      releaseCanvas(canvas);
      throw error;
    } finally {
      if (typeof document !== 'undefined') {
        for (const script of [...document.scripts]) {
          if (script.src === wasmLoaderPath) script.remove();
        }
      }
    }
    let lastTimestamp = -1;
    return {
      recipe,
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
