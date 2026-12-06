function seconds(value) {
  return value.replace(',','.').split(':').reduce((sum,part)=>sum*60+Number(part),0);
}

const hypothesisPrefix='[Hipótesis experimental]';
const hypothesisNote='NOTE Hipótesis experimental de una secuencia completa.';
export const hasAlphanumeric=text=>/[\p{L}\p{N}]/u.test(text);

export function readCues(text) {
  const cues=text.trim().split(/\r?\n[ \t]*\r?\n/).flatMap(block=>{
    const lines=block.split(/\r?\n/), index=lines.findIndex(line=>line.includes('-->'));
    const match=lines[index]?.match(/^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/);
    if(!match)return [];
    const start=seconds(match[1]),end=seconds(match[2]);
    return end>start?[{start,end,text:lines.slice(index+1).join('\n').replace(/<[^>]*>/g,'')}]:[];
  });
  const experimental=text.split(/\r?\n/).some(line=>line.trim()===hypothesisNote)
    || cues.some(cue=>cue.text.trimStart().startsWith(hypothesisPrefix));
  if(!experimental)return cues;
  return cues.flatMap(cue=>{
    const body=cue.text.trim().replace(/^\[Hipótesis experimental\]\s*/u,'');
    return hasAlphanumeric(body) ? [{...cue,text:hypothesisPrefix+' '+body}] : [];
  });
}

export function captionAt(cues,time) {
  return cues.filter(cue=>cue.start<=time && time<cue.end).map(cue=>cue.text).join('\n');
}
