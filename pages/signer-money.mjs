// This signature is for suggestions only. It never grants a match for playback.
const whole=String.raw`(?:[1-9]\d{0,2}(?:\.\d{3})+|0|[1-9]\d{0,14})`;
const amount=String.raw`${whole}(?:,\d{1,2})?`;
const literal=new RegExp(`^(${whole})(?:,(\\d{1,2}))?$`,'u');
const withSymbol=new RegExp(String.raw`(?<![\p{L}\p{M}\p{N}$+−-])\$ *(${amount})(?![\p{L}\p{M}\p{N}]|[.,] *\d)(?: pesos(?: argentinos)?(?![\p{L}\p{M}]))?`,'gu');
const otherCurrency=/[€£¥]|\b(?:usd|eur|mxn|uyu|clp|brl|d[oó]lar(?:es)?|euros?|reales|libras?|yen(?:es)?|pesos (?:mexicanos|uruguayos|chilenos|colombianos))\b/iu;

const small=new Map([
  ...'cero uno dos tres cuatro cinco seis siete ocho nueve diez once doce trece catorce quince dieciséis diecisiete dieciocho diecinueve veinte veintiuno veintidós veintitrés veinticuatro veinticinco veintiséis veintisiete veintiocho veintinueve'.split(' ').map((word,value)=>[word,value]),
  ['un',1],['una',1],['veintiún',21],['veintiuna',21],
]);
const tens=new Map('treinta cuarenta cincuenta sesenta setenta ochenta noventa'.split(' ').map((word,index)=>[word,(index+3)*10]));
const hundreds=new Map('ciento doscientos trescientos cuatrocientos quinientos seiscientos setecientos ochocientos novecientos'.split(' ').map((word,index)=>[word,(index+1)*100]));
const scaleWords=new Set(['y','cien','mil','millón','millones']);

function centsFromLiteral(text) {
  const match=literal.exec(text);
  if (!match) return null;
  const [,integer,decimal='']=match;
  return (100n*BigInt(integer.replaceAll('.',''))+BigInt(decimal.padEnd(2,'0'))).toString();
}

function belowHundred(words) {
  const [head,and,unit]=words;
  if (words.length===1) return small.get(head) ?? tens.get(head);
  const value=small.get(unit);
  return words.length===3 && and==='y' && tens.has(head) && value>0 && value<10 ? tens.get(head)+value : undefined;
}

function belowThousand(words) {
  const head=words[0];
  if (words.length===1 && /^(?:0|[1-9]\d{0,2})$/u.test(head)) return Number(head);
  if (words.length===1 && head==='cien') return 100;
  if (!hundreds.has(head)) return belowHundred(words);
  const tail=words.slice(1);
  const rest=tail.length ? belowHundred(tail) : 0;
  return head==='ciento' && !rest ? undefined : hundreds.get(head)+rest;
}

function belowMillion(words) {
  const boundary=words.indexOf('mil');
  if (boundary<0) return belowThousand(words);
  const high=boundary ? belowThousand(words.slice(0,boundary)) : 1;
  const tail=words.slice(boundary+1);
  const low=tail.length ? belowThousand(tail) : 0;
  return high>0 ? 1000*high+low : undefined;
}

function centsFromWords(words) {
  if (words.length===1 && /^\d/u.test(words[0])) return centsFromLiteral(words[0]);
  const boundary=words.findIndex(word=>word==='millón' || word==='millones');
  let value=belowMillion(words);
  if (boundary>=0) {
    const high=belowThousand(words.slice(0,boundary)), tail=words.slice(boundary+1);
    const low=tail.length ? belowMillion(tail) : 0;
    value=high>0 && (high===1)===(words[boundary]==='millón') ? 1e6*high+low : undefined;
  }
  return Number.isSafeInteger(value) ? (BigInt(value)*100n).toString() : null;
}

const spokenToken=token=>/^\d/u.test(token) || small.has(token) || tens.has(token) || hundreds.has(token) || scaleWords.has(token);
const signed=(text,start)=>/[+−-]$/u.test(text.slice(0,start).trimEnd());

export function moneyNotationSignature(text) {
  if ((!text.includes('$') && !text.includes('pesos')) || otherCurrency.test(text)) return null;
  const spans=[];
  for (const match of text.matchAll(withSymbol)) {
    if (signed(text,match.index)) return null;
    spans.push({start:match.index,end:match.index+match[0].length,value:centsFromLiteral(match[1])});
  }
  const tokens=[...text.matchAll(/[\p{L}\p{M}]+|\d[\d.,]*|[^\s]/gu)];
  for (const [i,token] of tokens.entries()) {
    if (token[0]!=='pesos' || spans.some(({start,end})=>token.index>=start && token.index<end)) continue;
    let first=i;
    while (first>0 && spokenToken(tokens[first-1][0]) &&
           text.slice(tokens[first-1].index+tokens[first-1][0].length,tokens[first].index)===' ') first--;
    // A leading conjunction connects phrases. A conjunction inside a numeral
    // stays in the amount, as in "treinta y nueve".
    if (tokens[first][0]==='y') first++;
    if (first===i) continue;
    const value=centsFromWords(tokens.slice(first,i).map(word=>word[0]));
    const start=tokens[first].index;
    if (value===null || signed(text,start)) return null;
    const last=tokens[i+1]?.[0]==='argentinos' && tokens[i+1].index===token.index+6 ? tokens[i+1] : token;
    spans.push({start,end:last.index+last[0].length,value});
  }
  if (!spans.length) return null;
  const signature=[];
  let end=0;
  for (const span of spans.sort((a,b)=>a.start-b.start)) {
    if (span.start<end) return null;
    signature.push(text.slice(end,span.start),span.value);
    end=span.end;
  }
  signature.push(text.slice(end));
  return JSON.stringify(signature);
}
