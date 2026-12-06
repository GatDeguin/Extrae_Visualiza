import { env, pipeline } from './vendor/asr/transformers.min.js';

const assets = new URL('./vendor/asr/', import.meta.url);
env.allowLocalModels = true;
env.allowRemoteModels = false;
env.localModelPath = assets.href;
env.backends.onnx.wasm.wasmPaths = assets.href;
env.backends.onnx.wasm.numThreads = 1;

let recognizer;
const progress = message => self.postMessage({ status: 'progress', message });

self.onmessage = async ({ data: audio }) => {
  try {
    if (!recognizer) {
      progress('Cargando Whisper tiny multilingüe…');
      const reported = new Map();
      recognizer = await pipeline('automatic-speech-recognition', 'whisper-tiny', {
        quantized: true,
        progress_callback(event) {
          if (event.status !== 'progress' || !event.file?.endsWith('.onnx') || !event.total) return;
          const percent = Math.min(100, 10 * Math.floor(10 * event.loaded / event.total));
          if (reported.get(event.file) === percent) return;
          reported.set(event.file, percent);
          const part = event.file.includes('encoder') ? 'codificador' : 'decodificador';
          progress(`Cargando el ${part} de voz · ${percent}%`);
        },
      });
    }
    progress('Transcribiendo en español en este dispositivo…');
    const { text } = await recognizer(audio, { language: 'spanish', task: 'transcribe', max_new_tokens: 192 });
    if (!text.trim()) throw new Error('No se reconoció voz en el clip.');
    self.postMessage({ status: 'done', text: text.trim() });
  } catch (error) {
    const message = recognizer
      ? `No se pudo transcribir el audio. ${error.message}`
      : 'No se pudo cargar Whisper. Comprobá la conexión con el Estudio y volvé a intentar. Mientras tanto, podés escribir el texto.';
    self.postMessage({ status: 'error', message });
  }
};
