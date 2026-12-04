function seconds(value) {
  return value.replace(',','.').split(':').reduce((sum,part)=>sum*60+Number(part),0);
}

export function readCues(text) {
  return text.trim().split(/\r?\n[ \t]*\r?\n/).flatMap(block=>{
    const lines=block.split(/\r?\n/), index=lines.findIndex(line=>line.includes('-->'));
    const match=lines[index]?.match(/^\s*((?:\d+:)?\d{2}:\d{2}[.,]\d{3})\s+-->\s+((?:\d+:)?\d{2}:\d{2}[.,]\d{3})/);
    if(!match)return [];
    const start=seconds(match[1]),end=seconds(match[2]);
    return end>start?[{start,end,text:lines.slice(index+1).join('\n').replace(/<[^>]*>/g,'')}]:[];
  });
}

export function captionAt(cues,time) {
  return cues.filter(cue=>cue.start<=time && time<cue.end).map(cue=>cue.text).join('\n');
}
