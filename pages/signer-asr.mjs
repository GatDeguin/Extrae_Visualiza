export const ASR_INFO = Object.freeze({
  name: 'Whisper tiny multilingüe', downloadMB: 55, maxSeconds: 30, maxBytes: 16 * 1024 ** 2,
});

const sampleRate = 16000;
const windowSamples = sampleRate / 100;
const activityFloor = 0.0003 ** 2;
let worker;
let current;

function cancelled() {
  return new DOMException('Transcripción cancelada.', 'AbortError');
}

function hasRepeatedFragment(text) {
  const tokens = text.normalize('NFC').toLocaleLowerCase('es').match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];
  // Flag dominant decoder loops, while allowing ordinary repetitions like "no, no".
  for (let period = 1; period * 8 <= tokens.length; period++) {
    const minimum = Math.max(period * 8, Math.ceil(tokens.length / 2));
    let repeated = 0;
    for (let index = period; index < tokens.length; index++) {
      repeated = tokens[index] === tokens[index - period] ? repeated + 1 : 0;
      if (repeated + period >= minimum) return true;
    }
  }
  return false;
}

export function releaseASR() {
  worker?.terminate();
  worker = null;
  current?.finish(cancelled());
}

function sustainedEnergy(samples) {
  let energy = 0, consecutive = 0, sustained = false;
  for (let start = 0; start + windowSamples <= samples.length; start += windowSamples) {
    let sum = 0, power = 0;
    for (let i = start; i < start + windowSamples; i++) {
      sum += samples[i];
      power += samples[i] ** 2;
    }
    const variance = Math.max(0, power / windowSamples - (sum / windowSamples) ** 2);
    energy += variance;
    consecutive = variance >= activityFloor ? consecutive + 1 : 0;
    sustained ||= consecutive >= 3;
  }
  return sustained ? energy : 0;
}

async function decodeAudio(blob) {
  if (!(blob instanceof Blob) || !blob.size) throw new Error('El audio está vacío.');
  if (blob.size > ASR_INFO.maxBytes) throw new Error('Elegí un clip de audio de hasta 16 MB.');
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
  // Whisper can emit text for silence or an isolated click. Require three
  // consecutive 10 ms windows of AC activity before invoking the model.
  if (sustainedEnergy(mono)) return mono;
  if (audio.numberOfChannels > 1) {
    // Opposite polarity across channels can cancel an otherwise audible clip.
    let strongest, highestEnergy = 0;
    for (let channel = 0; channel < audio.numberOfChannels; channel++) {
      const data = audio.getChannelData(channel);
      const energy = sustainedEnergy(data);
      if (energy > highestEnergy) {
        strongest = data;
        highestEnergy = energy;
      }
    }
    if (strongest) return new Float32Array(strongest);
  }
  throw new Error('El clip está en silencio o no tiene una señal sostenida.');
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
        if (data.status === 'done') {
          if (hasRepeatedFragment(data.text)) {
            job.finish(new Error('La transcripción repitió un fragmento del dictado. Volvé a grabar o escribí el enunciado.'));
          } else {
            job.finish(null, data.text);
          }
        }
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

export async function transcribeOnStudio(blob, signal) {
  signal.throwIfAborted();
  const samples = await decodeAudio(blob);
  signal.throwIfAborted();
  const bytes = new DataView(new ArrayBuffer(samples.length * 4));
  for (let i = 0; i < samples.length; i++) {
    bytes.setFloat32(i * 4, Math.max(-1, Math.min(1, samples[i])), true);
  }
  const response = await fetch('/api/signer-transcription', {method: 'POST', signal, credentials: 'same-origin',
    headers: {'Content-Type': 'application/octet-stream'}, body: bytes});
  const result = await response.json();
  if (!response.ok || typeof result.text !== 'string') {
    throw new Error(result.error || 'La PC del Estudio no devolvió una transcripción.');
  }
  if (hasRepeatedFragment(result.text)) throw new Error('Whisper Small repitió un fragmento del dictado.');
  return result.text;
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
