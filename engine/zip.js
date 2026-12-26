// SPDX-License-Identifier: GPL-3.0-or-later
// Lettore e scrittore ZIP locale: il lettore è portato da web/import-files.js della v1. Ogni voce si decomprime solo quando la si legge.
import {ignored} from './philips.js';
const table=Uint32Array.from({length:256},(_,i)=>{let c=i;for(let j=0;j<8;j++)c=c&1?0xedb88320^(c>>>1):c>>>1;return c>>>0;});
function crc32(bytes){let c=0xffffffff;for(const b of bytes)c=table[(c^b)&255]^(c>>>8);return (c^0xffffffff)>>>0;}
async function zipEntries(file,options){
 // Read central directory only. Each compressed entry is inflated on demand.
 if(file.size>(options.maxFile||1024**3))throw Error('ZIP exceeds 1 GiB. Extract it and choose the SD folder.');
 const tail=new Uint8Array(await file.slice(Math.max(0,file.size-65557)).arrayBuffer()),view=new DataView(tail.buffer);
 let e=-1;for(let p=tail.length-22;p>=0;p--)if(view.getUint32(p,true)===0x06054b50&&p+22+view.getUint16(p+20,true)===tail.length){e=p;break;}
 if(e<0)throw Error('Invalid ZIP: end of directory not found');
 const count=view.getUint16(e+10,true),size=view.getUint32(e+12,true),offset=view.getUint32(e+16,true);
 if(view.getUint16(e+4,true)||view.getUint16(e+6,true)||view.getUint16(e+8,true)!==count||count===65535||offset===0xffffffff||size===0xffffffff)throw Error('ZIP64 and multi-volume ZIP are unsupported. Extract the SD folder first.');
 if(offset+size>file.size-tail.length+e||size>(options.maxDirectory||32*1024**2))throw Error('Invalid ZIP directory bounds');
 const b=new Uint8Array(await file.slice(offset,offset+size).arrayBuffer()),dv=new DataView(b.buffer),dec=new TextDecoder(),out=[];let p=0,total=0;
 for(let i=0;i<count;i++){
  if(p+46>b.length||dv.getUint32(p,true)!==0x02014b50)throw Error('Invalid ZIP directory entry');
  const flags=dv.getUint16(p+8,true),method=dv.getUint16(p+10,true),crc=dv.getUint32(p+16,true),compressed=dv.getUint32(p+20,true),length=dv.getUint32(p+24,true),n=dv.getUint16(p+28,true),extra=dv.getUint16(p+30,true),comment=dv.getUint16(p+32,true),local=dv.getUint32(p+42,true);
  if(p+46+n+extra+comment>b.length)throw Error('Truncated ZIP entry');
  const path=dec.decode(b.subarray(p+46,p+46+n)).replaceAll('\\','/');p+=46+n+extra+comment;
  if(path.startsWith('/')||/^[a-z]:/i.test(path)||path.split('/').includes('..')||path.includes('\0'))throw Error('Unsafe ZIP path');
  if(path.endsWith('/')||ignored(path))continue;
  if(!options.include(path))continue;
  total+=length;if(total>(options.maxTotal||2*1024**3)||length>(options.maxEntry||128*1024**2))throw Error('ZIP expansion limit exceeded');
  if(flags&1||![0,8].includes(method))throw Error('Encrypted ZIP or unsupported compression. Extract the SD folder first.');
  const entry={name:path.split('/').at(-1),_path:path,size:length,type:'application/octet-stream',async arrayBuffer(){
   if(local+30>offset)throw Error('Invalid ZIP local header');
   const h=new DataView(await file.slice(local,local+30).arrayBuffer());
   if(h.getUint32(0,true)!==0x04034b50||h.getUint16(8,true)!==method||(h.getUint16(6,true)&1))throw Error('Invalid ZIP local header');
   const begin=local+30+h.getUint16(26,true)+h.getUint16(28,true);
   if(begin+compressed>offset)throw Error('ZIP entry outside data area');
   const blob=file.slice(begin,begin+compressed);let bytes;
   if(method===0){if(compressed!==length)throw Error('Invalid stored ZIP size');bytes=new Uint8Array(await blob.arrayBuffer());}
   else{
    let stream;try{stream=blob.stream().pipeThrough(new DecompressionStream('deflate-raw'));}catch{throw Error('This browser cannot inflate ZIP files. Extract the ZIP and choose the SD folder.');}
    const reader=stream.getReader(),parts=[];let got=0;
    try{while(true){const r=await reader.read();if(r.done)break;got+=r.value.length;if(got>length)throw Error('ZIP entry exceeds declared size');parts.push(r.value);}}catch(e){await reader.cancel().catch(()=>{});throw e;}
    if(got!==length)throw Error('Truncated ZIP content');bytes=new Uint8Array(got);let pos=0;for(const part of parts){bytes.set(part,pos);pos+=part.length;}
   }
   if(crc32(bytes)!==crc)throw Error('ZIP CRC mismatch');return bytes.buffer;
  },async text(){return new TextDecoder().decode(await this.arrayBuffer());}};
  out.push(entry);
 }
 if(p!==b.length)throw Error('Unexpected ZIP directory data');out.ignoredCount=count-out.length;return out;
}
// Scrittura senza compressione e senza ZIP64. write riceve i pezzi in ordine; i nomi sono ASCII.
function zipWriter(write,{maxBytes=0xfffffffe,maxFiles=65534}={}){
 const central=[];let offset=0,directory=0;
 const record=(length,fields)=>{
  const bytes=new Uint8Array(length),view=new DataView(bytes.buffer);
  for(const [at,value,size=4] of fields)view[size===2?'setUint16':'setUint32'](at,value,true);
  return bytes;
 };
 const tooLarge=()=>Object.assign(Error('Il backup è troppo grande per un solo file: usa il server di Sleep Guardian sul Mac, che scrive in una cartella.'),{code:'TOO_LARGE'});
 return {
  async add(path,bytes){
   const name=new TextEncoder().encode(path),size=bytes.byteLength;
   const end=offset+30+name.length+size+directory+46+name.length+22;
   if(central.length>=maxFiles||end>maxBytes)throw tooLarge();
   const crc=crc32(new Uint8Array(bytes.buffer??bytes,bytes.byteOffset??0,size));
   // Data fissa al 1980: non dice quando è stato fatto.
   const common=[[10,0,2],[12,0x21,2],[14,crc],[18,size],[22,size],[26,name.length,2]];
   for(const part of [record(30,[[0,0x04034b50],[4,20,2],[8,0,2],...common]),name,bytes])await write(part);
   const entry=record(46,[[0,0x02014b50],[4,20,2],[6,20,2],[12,0,2],[14,0x21,2],[16,crc],[20,size],[24,size],[28,name.length,2],[42,offset]]);
   central.push(entry,name);
   offset+=30+name.length+size;directory+=46+name.length;
  },
  async finish(){
   for(const part of central)await write(part);
   const count=central.length/2;
   await write(record(22,[[0,0x06054b50],[8,count,2],[10,count,2],[12,directory],[16,offset]]));
  }
 };
}
export {zipEntries,zipWriter};
