import {eligibleSign} from './signer-repertoire.mjs';

// One document per playable Train reference text. Fit smoothed inverse document
// frequencies on the current repertoire. Rank by TF-IDF cosine over boundary-
// marked character bigrams, trigrams and four-grams. Unseen grams contribute to
// query length, so a mostly unknown query cannot score like a known reference.
// Scores express spelling similarity. Every suggestion needs user confirmation.
const articles=new Set(['el','la','los','las']);
// The isolated corpus includes nouns ending in -er (e.g. mujer). Apply
// gerund morphology only to verb labels that occur in this repertoire.
const gerundVerbs=new Set('nacer aprender llamar aceptar apagar aparecer aterrizar atrapar ayudar bailar comprar copiar correr dar encontrar'.split(' '));
const protectedWord=/^(?:no|ni|sin|nunca|jamás|tampoco|nadie|nada|ning[uú]n[oa]?s?|sí|si|más|menos|izquierd[oa]s?|derech[oa]s?|amb[oa]s?|zurd[oa]s?|diestr[oa]s?|un[oa]?s?|dos|tres|cuatro|cinco|seis|siete|ocho|nueve|diez|once|doce|trece|catorce|quince|dieci.*|veint.*|treinta|cuarenta|cincuenta|sesenta|setenta|ochenta|noventa|cien.*|.*cient[oa]s?|mil.*|cero)$/u;
function tokens(text){
  // Question and exclamation marks retain their scope within the reference.
  // A declarative clip can have different non-manual movements.
  return text.normalize('NFC').toLowerCase().match(/[+−-]?\d+(?:[.,:/-]\d+)*|[\p{L}\p{M}]+|[¿?¡!\p{N}\p{S}/%‰-]/gu) || [];
}

function counts(words){
  const frequencies=new Map();
  for(const word of words){
    const padded='^'+word+'$';
    for(let length=2;length<=4;length++){
      for(let i=0;i+length<=padded.length;i++){
        const gram=padded.slice(i,i+length);
        frequencies.set(gram,(frequencies.get(gram)||0)+1);
      }
    }
  }
  return frequencies;
}

function regularVariant(query,word){
  if(gerundVerbs.has(word)){
    return query===word.slice(0,-2)+(word.endsWith('ar')?'ando':'iendo');
  }
  if(query===word+'s' && /[aeiouáéó]$/u.test(word))return true;
  if(query===word.replace(/z$/u,'c')+'es' && /[^aeiouáéó]$/u.test(word))return true;
  return word.endsWith('ón') && query===word.slice(0,-2)+'ones';
}

function likelyTypo(query,word){
  // Adjacent transpositions or an extra repeated letter in a longer word.
  // A single changed letter can name a different sign (barco/banco).
  if(word.length<5)return false;
  let i=0;
  while(i<word.length && query[i]===word[i])i++;
  if(query.length===word.length+1 && i>0 && query[i]===query[i-1]){
    if(i<word.length && 'rcln'.includes(query[i]))return false;
    return query.slice(i+1)===word.slice(i);
  }
  return query.length===word.length && /^[a-z]{2}$/.test(word.slice(i,i+2)) &&
    query[i]===word[i+1] && query[i+1]===word[i] && query.slice(i+2)===word.slice(i+2);
}

function compatible(query,words,isolated){
  if(query.length!==words.length)return false;
  let changes=0;
  for(let i=0;i<words.length;i++){
    const from=query[i],to=words[i];
    if(from===to)continue;
    if(++changes>1 || protectedWord.test(from) || protectedWord.test(to) ||
      !/^\p{L}+$/u.test(from) || !/^\p{L}+$/u.test(to))return false;
    if(!(isolated && i===0 && regularVariant(from,to)) && !likelyTypo(from,to))return false;
  }
  return true;
}

export function fitSignRetrieval(index){
  const docs=[],documentFrequency=new Map();
  for(const bank of [index.labels,index.phrases]){
    for(const entry of bank.values()){
      if(!eligibleSign(entry.row))continue;
      const words=tokens(entry.row.text), features=counts(words);
      if(!words.length)continue;
      for(const gram of features.keys()){
        documentFrequency.set(gram,(documentFrequency.get(gram)||0)+1);
      }
      docs.push({entry,words,features,isolated:entry.row.dataset==='lsa64'});
    }
  }
  function normalize(features){
    let squared=0;
    for(const [gram,count] of features){
      const idf=1+Math.log((docs.length+1)/(1+(documentFrequency.get(gram)||0)));
      const weight=(1+Math.log(count))*idf;
      features.set(gram,weight);squared+=weight*weight;
    }
    const norm=Math.sqrt(squared);
    for(const [gram,weight] of features)features.set(gram,weight/norm);
    return features;
  }
  for(const doc of docs)normalize(doc.features);
  function suggest(text){
    const whole=tokens(text);
    if(!whole.length)return null;
    const afterArticle=articles.has(whole[0]) && whole.length>1 ? whole.slice(1) : whole;
    let best=null,runnerUp=0;
    const vectors=new Map();
    for(const doc of docs){
      const query=doc.isolated && afterArticle.length===doc.words.length ? afterArticle : whole;
      if(!compatible(query,doc.words,doc.isolated))continue;
      if(!vectors.has(query))vectors.set(query,normalize(counts(query)));
      const vector=vectors.get(query);
      let score=0;
      for(const [gram,weight] of doc.features)score+=weight*(vector.get(gram)||0);
      if(!best || score>best.score){
        runnerUp=best?.score??0;
        best={entry:doc.entry,score:Math.min(score,1)};
      }else runnerUp=Math.max(runnerUp,score);
    }
    return best && best.score>=.28 && best.score-runnerUp>=.08 ? best : null;
  }
  return {suggest};
}
