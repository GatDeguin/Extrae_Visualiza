import {validDigest} from './repos-train.mjs';

export function predictionText(result, source) {
  if (result?.schema!=='lsa-h553-prediction/1' || !validDigest(result.checkpoint_sha256)
      || typeof result.text!=='string' || !['eos','token_limit'].includes(result.stop)
      || !['lsat','studio','lsa64'].includes(result.dataset)
      || result.task!==(result.dataset==='lsa64' ? 'isolated_sign' : 'translation'))
    throw Error('Elegí un resultado JSON del comando predict.');
  if (!validDigest(source.tensor_index_sha256) || result.tensor_index_sha256!==source.tensor_index_sha256
      || !validDigest(source.points_sha256) || result.points_sha256!==source.points_sha256
      || result.package_id!==source.package_id || result.frames!==source.frames)
    throw Error('La predicción corresponde a otra secuencia o versión de los tensores.');
  const label=result.task==='isolated_sign' ? 'Etiqueta generada' : 'Traducción generada';
  return label+' · '+(result.text || 'El modelo no generó texto.')+
    (result.stop==='token_limit' ? ' (Se alcanzó el límite de tokens.)' : '');
}

export function predictionPanel(panel) {
  const input=panel.querySelector('input'), output=panel.querySelector('[role=status]');
  let source, version=0;
  input.onchange=async()=>{
    const file=input.files[0], current=++version;
    input.value='';
    if (!file || !source) return;
    try {
      const result=JSON.parse(await file.text());
      if (current===version) output.textContent=predictionText(result,source);
    } catch (error) {if(current===version) output.textContent=error.message;}
  };
  return next=>{
    version++; source=next; input.value=''; output.textContent='';
    panel.open=false; panel.hidden=!next?.tensor_index_sha256;
  };
}
