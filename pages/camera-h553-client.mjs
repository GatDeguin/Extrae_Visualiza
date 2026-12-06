import {validateDetectorRecipe} from './browser-capture.mjs';

/** Owns each frame passed to detect(), including calls rejected before a transfer. */
export async function openCameraWorker({signal, timeoutMs=15000, WorkerClass=globalThis.Worker}={}) {
  signal?.throwIfAborted();
  if (typeof WorkerClass!=='function') throw Error('El navegador no ofrece Workers.');
  if (!Number.isFinite(timeoutMs) || timeoutMs<=0) throw Error('Tiempo de espera inválido.');
  const worker = new WorkerClass(new URL('./camera-h553-worker.js',import.meta.url), {type:'classic'});
  let nextId = 0;
  let pending;
  let closed = false;

  const abortReason = ()=>new DOMException('Se cerró el Worker de cámara.','AbortError');
  const abort = ()=>stop(signal.reason ?? abortReason());
  const error = event => stop(event.error || Error(event.message || 'Falló el Worker de cámara.'));
  const messageError = ()=>stop(Error('La respuesta del Worker de cámara no es legible.'));

  function stop(reason) {
    if (closed) return;
    closed = true;
    if (pending) {
      clearTimeout(pending.deadline);
      pending.reject(reason);
      pending = undefined;
    }
    signal?.removeEventListener('abort',abort);
    worker.removeEventListener('message',reply);
    worker.removeEventListener('error',error);
    worker.removeEventListener('messageerror',messageError);
    worker.terminate();
  }

  function reply({data}) {
    if (!pending || data?.id!==pending.id) return;
    if (data.error) {
      stop(Error(data.error));
      return;
    }
    const {resolve,deadline} = pending;
    pending = undefined;
    clearTimeout(deadline);
    resolve(data);
  }

  worker.addEventListener('message',reply);
  worker.addEventListener('error',error);
  worker.addEventListener('messageerror',messageError);
  signal?.addEventListener('abort',abort,{once:true});

  function exchange(operation, fields={}, frame) {
    return new Promise((resolve,reject)=>{
      const id = ++nextId;
      const deadline = setTimeout(()=>stop(new DOMException('MediaPipe excedió el tiempo de espera.','TimeoutError')),timeoutMs);
      pending = {id,resolve,reject,deadline};
      try {
        worker.postMessage({id,operation,...fields},frame ? [frame] : []);
      } catch (failure) {
        frame?.close();
        stop(failure);
      }
    });
  }

  try {
    const {recipe} = await exchange('open');
    signal?.throwIfAborted();
    validateDetectorRecipe(recipe);
    return {
      recipe:Object.freeze(recipe),
      async detect(frame,timestampMs) {
        if (closed || pending || !Number.isFinite(timestampMs) || timestampMs<0) {
          frame.close();
          throw new DOMException('El Worker no puede recibir este cuadro de cámara.','InvalidStateError');
        }
        const {result} = await exchange('detect',{frame,timestampMs},frame);
        return result;
      },
      close:()=>stop(abortReason()),
    };
  } catch (failure) {
    stop(failure);
    throw failure;
  }
}
