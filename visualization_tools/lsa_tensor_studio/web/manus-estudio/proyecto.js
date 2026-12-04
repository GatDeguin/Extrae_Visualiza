// Build a portable ZIP from the files of the installed release. Stored entries
// need no additional dependency and also work when the project is served locally.
const encoder=new TextEncoder();
const crcTable=Uint32Array.from({length:256},(_,value)=>{let c=value;for(let i=0;i<8;i++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0});
function crc32(bytes){let c=0xffffffff;for(let i=0;i<bytes.length;i++)c=crcTable[(c^bytes[i])&255]^(c>>>8);return (c^0xffffffff)>>>0}
function header(signature,length){const data=new Uint8Array(length),v=new DataView(data.buffer);v.setUint32(0,signature,true);return {data,u16:(offset,value)=>v.setUint16(offset,value,true),u32:(offset,value)=>v.setUint32(offset,value,true)}}
async function projectZip(){
  const release=await fetch('./proyecto.json');if(!release.ok)throw Error('Falta el índice del proyecto');
  const {files}=await release.json(),entries=[],directory=[];let offset=0,centralSize=0;
  for(const path of files){
    const response=await fetch(new URL(path,location.href));if(!response.ok)throw Error('No se pudo leer '+path);
    const data=new Uint8Array(await response.arrayBuffer()),name=encoder.encode(path),crc=crc32(data);
    const local=header(0x04034b50,30);local.u16(4,20);local.u16(6,0x0800);local.u16(12,0x21);local.u32(14,crc);local.u32(18,data.length);local.u32(22,data.length);local.u16(26,name.length);
    const central=header(0x02014b50,46);central.u16(4,20);central.u16(6,20);central.u16(8,0x0800);central.u16(14,0x21);central.u32(16,crc);central.u32(20,data.length);central.u32(24,data.length);central.u16(28,name.length);central.u32(42,offset);
    entries.push(local.data,name,data);directory.push(central.data,name);offset+=30+name.length+data.length;centralSize+=46+name.length;
  }
  const end=header(0x06054b50,22);end.u16(8,files.length);end.u16(10,files.length);end.u32(12,centralSize);end.u32(16,offset);
  return new Blob([...entries,...directory,end.data],{type:'application/zip'});
}
for(const el of document.querySelectorAll('[data-project]'))el.addEventListener('click',async e=>{
  e.preventDefault();if(el.disabled)return;el.disabled=true;const text=el.innerHTML;el.textContent='Preparando el ZIP…';
  try{const zip=await projectZip(),a=document.createElement('a');a.href=URL.createObjectURL(zip);a.download='manus-estudio-three.zip';a.click();setTimeout(()=>URL.revokeObjectURL(a.href),15000);el.innerHTML=text}
  catch{el.textContent='Reintentar descarga del proyecto'}
  finally{el.disabled=false}
});
