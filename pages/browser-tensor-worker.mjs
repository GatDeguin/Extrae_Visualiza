import {verifyNativeCaptureSource} from './offline-video.mjs';
import {MAX_BROWSER_IMPORT_BYTES} from './browser-capture.mjs';

const runtimeUrl=new URL('./vendor/pyodide-314.0.8/',import.meta.url);
const studioUrl=new URL('../visualization_tools/lsa_tensor_studio/',import.meta.url);
const modules=['__init__.py','browser_capture.py','browser_tensor_export.py','capture_geometry.py','packages.py',
  'tensor_generation.py','tensor_topology.py','tensors.py','mediapipe_edges.json'];
const packagePath='/lsa-web/lsa_tensor_studio';
const inputPath='/lsa-web/h553.json', outputPath='/lsa-web/paquete.zip';
let runtime, busy=false;

async function loadRuntime() {
  const [{loadPyodide},python]=await Promise.all([
    import(new URL('pyodide.mjs',runtimeUrl)),
    Promise.all(modules.map(async name=>{
      const response=await fetch(new URL(name,studioUrl));
      if (!response.ok) throw Error(`No se pudo cargar el módulo tensorial ${name}.`);
      return new Uint8Array(await response.arrayBuffer());
    })),
  ]);
  const py=await loadPyodide({indexURL:runtimeUrl.href});
  await py.loadPackage('numpy');
  py.FS.mkdirTree(packagePath);
  for (const [index,name] of modules.entries()) py.FS.writeFile(`${packagePath}/${name}`,python[index]);
  py.runPython(`
import json, sys
sys.path.insert(0, '/lsa-web')
from lsa_tensor_studio.browser_tensor_export import archive_browser_capture
def convert_web_capture(proof_json, emit):
    return json.dumps(archive_browser_capture('/lsa-web/h553.json', '/lsa-web/paquete.zip',
        proof=json.loads(proof_json), progress=emit), ensure_ascii=False)
`);
  return py;
}

self.onmessage=async ({data})=>{
  if (busy) return;
  busy=true;
  const post=(message,transfer)=>self.postMessage(message,transfer ?? []);
  const status=(stage,count=0,total=null)=>post({type:'progress',stage,count,total});
  let py, convert;
  try {
    if (!(data?.capture instanceof ArrayBuffer) || data.capture.byteLength<1 || data.capture.byteLength>MAX_BROWSER_IMPORT_BYTES)
      throw Error('La captura H553 debe pesar entre 1 byte y 128 MiB.');
    const proof=data.original ? await verifyNativeCaptureSource(data.original,{
      expectedSha256:data.sourceSha256,onProgress:(count,total)=>status('verify',count,total),
    }) : null;
    if (!runtime) {
      status('runtime');
      runtime=await loadRuntime();
    }
    py=runtime;
    py.FS.writeFile(inputPath,new Uint8Array(data.capture));
    data.capture=null;
    status('points');
    convert=py.globals.get('convert_web_capture');
    const summary=JSON.parse(convert(JSON.stringify(proof),(stage,count)=>status(stage,count)));
    const bytes=py.FS.readFile(outputPath);
    const zip=bytes.byteOffset===0 && bytes.byteLength===bytes.buffer.byteLength ? bytes.buffer : bytes.slice().buffer;
    post({type:'complete',summary,zip},[zip]);
  } catch (error) {
    const full=error.message || String(error);
    const message=error.type ? full.trim().split('\n').at(-1) : full;
    post({type:'error',message});
  } finally {
    convert?.destroy();
    if (py) for (const file of [inputPath,outputPath]) {
      if (py.FS.analyzePath(file).exists) py.FS.unlink(file);
    }
    busy=false;
  }
};
