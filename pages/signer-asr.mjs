export const ASR_INFO = Object.freeze({
  name: 'Whisper tiny multilingüe', downloadMB: 55, maxSeconds: 30,
});

const sampleRate = 16000;
let worker;
let current;

function cancelled() {
  return new DOMException('Transcripción cancelada.', 'AbortError');
}

export function releaseASR() {
  worker?.terminate();
  worker = null;
  current?.finish(cancelled());
}

async function decodeAudio(blob) {
  if (!(blob instanceof Blob) || !blob.size) throw new Error('El audio está vacío.');
  if (blob.size > 16 * 1024 ** 2) throw new Error('Elegí un clip de audio de hasta 16 MB.');
  const Audio = globalThis.OfflineAudioContext || globalThis.webkitOfflineAudioContext;
  if (!Audio) throw new Error('Este navegador no permite decodificar audio localmente.');
  let audio;
  try {
    audio = await new Audio(1, 1, sampleRate).decodeAudioData(await blob.arrayBuffer());
  } catch {
    throw new Error('El navegador no pudo leer el audio. Probá con WAV, MP3 o una nueva grabación.');
  }
  if (audio.duration > ASR_INFO.maxSeconds) throw new Error('Elegí un clip de hasta 30 segundos.');
  const mono = new Float32Array(audio.length);
  for (let channel = 0; channel < audio.numberOfChannels; channel++) {
    const data = audio.getChannelData(channel);
    for (let i = 0; i < data.length; i++) mono[i] += data[i] / audio.numberOfChannels;
  }
  // Pure silence otherwise encourages Whisper to invent a closing phrase.
  if (!mono.some(value => Math.abs(value) > 0.0003)) throw new Error('El clip está en silencio.');
  return mono;
}

export function transcribeAudio(blob, { onProgress = () => {}, signal } = {}) {
  if (current) return Promise.reject(new Error('Ya hay una transcripción en curso.'));
  if (signal?.aborted) return Promise.reject(cancelled());
  return new Promise((resolve, reject) => {
    const job = {
      finish(error, text) {
        if (current !== job) return;
        signal?.removeEventListener('abort', releaseASR);
        current = null;
        if (error) reject(error);
        else resolve(text);
      },
    };
    current = job;
    signal?.addEventListener('abort', releaseASR, { once: true });
    (async () => {
      onProgress('Preparando el audio a 16 kHz…');
      const samples = await decodeAudio(blob);
      if (current !== job) return;
      if (!worker) worker = new Worker(new URL('./signer-asr-worker.mjs', import.meta.url), { type: 'module' });
      worker.onerror = () => {
        if (current !== job) return;
        job.finish(new Error('El motor de voz no pudo iniciarse. Volvé a intentarlo en un navegador con WebAssembly SIMD.'));
        releaseASR();
      };
      worker.onmessage = ({ data }) => {
        if (current !== job) return;
        if (data.status === 'progress') onProgress(data.message);
        if (data.status === 'done') job.finish(null, data.text);
        if (data.status === 'error') {
          job.finish(new Error(data.message));
          releaseASR();
        }
      };
      onProgress('Preparando Whisper en este dispositivo…');
      worker.postMessage(samples, [samples.buffer]);
    })().catch(error => job.finish(error));
  });
}

export async function startMicrophone({ onLimit, signal } = {}) {
  if (signal?.aborted) throw cancelled();
  if (!globalThis.isSecureContext || !navigator.mediaDevices?.getUserMedia) {
    throw new Error('El micrófono requiere HTTPS o localhost. También podés elegir un archivo de audio.');
  }
  if (!globalThis.MediaRecorder) throw new Error('Este navegador no puede grabar. Elegí un archivo de audio.');
  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({ audio: true, video: false });
  } catch (error) {
    if (signal?.aborted) throw cancelled();
    if (error.name === 'NotAllowedError') throw new Error('El permiso de micrófono está desactivado. Podés habilitarlo o elegir un archivo.');
    throw new Error('No se pudo abrir el micrófono. Comprobá que esté conectado y disponible.');
  }
  const releaseTracks = () => stream.getTracks().forEach(track => track.stop());
  let recorder;
  try {
    if (signal?.aborted) throw cancelled();
    recorder = new MediaRecorder(stream);
    recorder.start();
  } catch (error) {
    releaseTracks();
    throw error;
  }
  let discarded = false;
  let timer;
  const chunks = [];
  const finished = new Promise((resolve, reject) => {
    recorder.ondataavailable = ({ data }) => { if (!discarded && data.size) chunks.push(data); };
    recorder.onerror = () => reject(new Error('La grabación se interrumpió. Probá de nuevo.'));
    recorder.onstop = () => {
      if (discarded) reject(cancelled());
      else resolve(new Blob(chunks, { type: recorder.mimeType }));
    };
  }).finally(() => {
    clearTimeout(timer);
    releaseTracks();
    chunks.length = 0;
    signal?.removeEventListener('abort', cancel);
  });
  // Cancellation can happen before a caller awaits stop().
  finished.catch(() => {});
  function stop() {
    clearTimeout(timer);
    if (recorder.state !== 'inactive') recorder.stop();
    releaseTracks();
    return finished;
  }
  function cancel() {
    discarded = true;
    stop();
  }
  signal?.addEventListener('abort', cancel, { once: true });
  // Allow container padding below the maximum accepted file duration.
  timer = setTimeout(() => { stop(); onLimit?.(); }, (ASR_INFO.maxSeconds - 1) * 1000);
  return { stop, cancel };
}
