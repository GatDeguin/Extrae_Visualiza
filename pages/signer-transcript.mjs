const tokenPattern=/[+−-]?\p{Sc}?\p{Nd}+(?:[.,]\p{Nd}+)*[%‰]?|[\p{L}\p{M}]+|[^\s]/gu;
const tokenLimit=256;

function tokens(text) {
  const result=[];
  for (const match of text.matchAll(tokenPattern)) {
    if (result.length===tokenLimit) return null;
    result.push({key:match[0].normalize('NFC'),start:match.index,end:match.index+match[0].length});
  }
  return result;
}

function markedSegments(text, tokens, changed) {
  const segments=[];
  let cursor=0;
  for (let index=0; index<tokens.length; index++) {
    if (!changed[index]) continue;
    const start=tokens[index].start;
    while (changed[index+1]) index++;
    const end=tokens[index].end;
    if (cursor<start) segments.push({text:text.slice(cursor,start),changed:false});
    segments.push({text:text.slice(start,end),changed:true});
    cursor=end;
  }
  if (cursor<text.length) segments.push({text:text.slice(cursor),changed:false});
  return segments;
}

// Match the common token sequence while keeping each version's original spelling.
export function compareTranscripts(current, alternative) {
  const texts=[current,alternative];
  const asBlocks=changed=>texts.map(text=>text ? [{text,changed}] : []);
  if (current.normalize('NFC')===alternative.normalize('NFC')) return asBlocks(false);
  const [left,right]=texts.map(tokens);
  // Dictation is bounded. The editable text can also contain a much longer paste.
  if (!left || !right) return asBlocks(true);
  const width=right.length+1;
  const lengths=new Uint16Array((left.length+1)*width);
  for (let row=left.length-1; row>=0; row--) {
    for (let column=right.length-1; column>=0; column--) {
      const index=row*width+column;
      lengths[index]=left[row].key===right[column].key ? 1+lengths[index+width+1] :
        Math.max(lengths[index+width],lengths[index+1]);
    }
  }
  const leftChanged=new Uint8Array(left.length).fill(1), rightChanged=new Uint8Array(right.length).fill(1);
  let row=0, column=0;
  while (row<left.length && column<right.length) {
    if (left[row].key===right[column].key) {
      leftChanged[row++]=0;
      rightChanged[column++]=0;
    } else if (lengths[(row+1)*width+column]>=lengths[row*width+column+1]) row++;
    else column++;
  }
  return [markedSegments(current,left,leftChanged),markedSegments(alternative,right,rightChanged)];
}
