// SPDX-License-Identifier: GPL-3.0-or-later
// Copia cifrata dell'archivio (ADR 0001 e 0005): scrive una revisione e la riapre in sola lettura.
// target e source: {write(percorso, byte), read(percorso) -> byte oppure null}.
// target.has(percorso), se c'è, dice che il blocco è già lì intero: non si riscrive (ADR 0006).
import {createArchive,fail} from './archive.js';
import {openSeal,BLOCK,MANIFEST} from './seal.js';
import {hex} from '../engine/polar-blocks.js';

const SIZE=1048576;
const WRITES=['importSources','importPolar','importSensor','hidePolar','alignRecording','excludeNight','restoreNight','saveAnnotation','removeAnnotation','analyzeGlasgow','exportArchive'];
const utf8=text=>new TextEncoder().encode(text);
const text=bytes=>new TextDecoder().decode(bytes);
const blockPath=name=>`blocks/${name.slice(0,2)}/${name}`;
const month=key=>key.slice(0,7);
const damaged=()=>fail('DAMAGED','La copia cifrata è alterata o incompleta.');
const parse=bytes=>{try{return JSON.parse(text(bytes));}catch{throw damaged();}};

const occupied=()=>fail('OTHER_ARCHIVE','La destinazione contiene già un altro archivio: non viene toccata.');

// Le righe di ogni tabella, divise per gruppo e ordinate: stesso contenuto, stessi blocchi.
function grouped(rows,groupOf,idOf){
 const groups={};
 for(const row of [...rows].sort((a,b)=>idOf(a)<idOf(b)?-1:1))(groups[groupOf(row)]??=[]).push(row);
 return groups;
}

// Gli originali e gli allegati che la versione base ha già: impronta -> blocchi.
async function publishedFiles(source,master,base){
 const known=new Map();
 if(base)try{
  const before=await publishedBackend(source,master,base);
  for(const row of [...await before.table('sources'),...(await before.table('annotations')).flatMap(n=>n.media)])
   if(row.chunks)known.set(row.sha256,row.chunks);
 }catch(e){
  // Una base che non si legge non ferma la copia: si rilegge tutto dagli originali.
  if(!['MISSING','DAMAGED'].includes(e.code))throw e;
 }
 return known;
}

// Legge l'archivio locale e scrive la revisione: blocchi, manifesto, per ultimo il puntatore.
// base: la versione da cui riusare i file già pubblicati. missing: riceve i file persi che non si sono potuti pubblicare.
export async function publish(backend,{header,master},target,parents=[],{base,missing=[],onProgress,signal}={}){
 const seal=await openSeal(header,master),state=await backend.state();
 const found=await target.read('archive.json');
 if(found){
  const other=parse(found);
  // Formato sconosciuto o più recente: niente scritture (ADR 0001).
  await openSeal(other,master);
  if(other.id!==header.id||other.key!==header.key)throw occupied();
 }else{
  // Un puntatore senza intestazione: un archivio sincronizzato a metà, da non sovrascrivere.
  if(await target.read('latest'))throw occupied();
  await target.write('archive.json',utf8(JSON.stringify(header)));
 }

 const has=async name=>!!await target.has?.(blockPath(name));
 const put=async bytes=>{
  const names=[];
  for(let at=0;at<bytes.byteLength;at+=SIZE){
   signal?.throwIfAborted();
   const slice=bytes.subarray(at,at+SIZE),name=await seal.name(BLOCK,slice);
   if(!await has(name))await target.write(blockPath(name),(await seal.seal(BLOCK,slice)).data);
   names.push(name);
  }
  return names;
 };
 const known=await publishedFiles(target,master,base);
 // Un file già pubblicato non si rilegge. Uno perso o cambiato sul disco si dichiara (chunks: null).
 let done=0,total=0;
 // Uno per volta: con un backup il controllo rilegge il blocco.
 const all=async chunks=>{for(const name of chunks)if(!await has(name))return false;return true;};
 const file=async(what,sha256,size,read)=>{
  await onProgress?.({phase:'files',done:done++,total});
  signal?.throwIfAborted();
  const old=known.get(sha256);
  if(old&&await all(old))return old;
  let bytes;
  try{
   bytes=new Uint8Array(await read());
   if(bytes.length!==size||await hex(bytes)!==sha256)throw Error('il file non è più quello salvato.');
  }catch(e){
   if(e.code==='SERVER_GONE')throw e;
   missing.push({path:what,message:e.message});
   return null;
  }
  const chunks=await put(bytes);
  known.set(sha256,chunks);
  return chunks;
 };

 const catalog=await backend.catalog();
 const rows=await backend.sources(),notes=await backend.annotations(),before=missing.length;
 total=rows.length+notes.reduce((sum,n)=>sum+n.media.length,0);
 const sources=[];
 for(const row of rows)
  sources.push({...row,chunks:await file(row.path,row.sha256,row.size,()=>backend.load(row.operation,row.path))});
 const annotations=[];
 for(const note of notes){
  const media=[];
  for(const item of note.media)
   media.push({...item,chunks:await file(item.name,item.sha256,item.size,async()=>(await backend.media(item.sha256)).arrayBuffer())});
  annotations.push({...note,media});
 }

 const tables={
  catalog:grouped(catalog,r=>month(r.key),r=>r.key),
  sources:grouped(sources,r=>month(new Date(r.imported).toISOString()),r=>r.operation+'/'+r.path),
  glasgow:grouped(await backend.glasgow(),r=>month(r.key),r=>r.key),
  polar:grouped(await backend.polar(),r=>month(r.night),r=>r.id),
  annotations:grouped(annotations,r=>month(r.night),r=>r.id),
  excluded:grouped(await backend.excluded(),()=>'all',r=>r)
 };
 for(const groups of Object.values(tables))
  for(const [group,rows] of Object.entries(groups))groups[group]=await put(utf8(JSON.stringify(rows)));

 // Un allegato tolto proprio adesso non è perso: le note hanno una revisione propria.
 if(missing.length>before&&JSON.stringify(await backend.annotations())!==JSON.stringify(notes))throw fail('CONFLICT','L\'archivio è cambiato durante la copia: ripeti.');
 signal?.throwIfAborted();
 if((await backend.state()).revision!==state.revision)throw fail('CONFLICT','L\'archivio è cambiato durante la copia: ripeti.');
 // Solo questi tre campi: lo stato del server contiene anche il percorso della cartella.
 const {revision,device,serial}=state;
 const manifest=await seal.seal(MANIFEST,utf8(JSON.stringify({created:new Date().toISOString(),parents,state:{revision,device,serial},tables})));
 await target.write('revisions/'+manifest.name,manifest.data);
 await target.write('latest',utf8(manifest.name));
 return manifest.name;
}

// Il backend che legge la copia cifrata: ogni blocco si autentica quando serve.
export async function publishedBackend(source,master,revision){
 const get=async path=>{
  const found=await source.read(path);
  if(!found)throw fail('MISSING','Nella copia cifrata manca un file: '+path);
  return found;
 };
 const seal=await openSeal(parse(await get('archive.json')),master);
 const latest=revision??text(await get('latest')).trim();
 if(!/^[0-9a-f]{64}$/.test(latest))throw damaged();
 const manifest=parse(await seal.open(MANIFEST,latest,await get('revisions/'+latest))),{state,tables}=manifest;

 async function read(chunks,signal){
  const parts=[];
  for(const name of chunks){
   parts.push(await seal.open(BLOCK,name,await get(blockPath(name))));
   signal?.throwIfAborted();
  }
  return new Blob(parts).arrayBuffer();
 }
 const held=new Map();
 function table(name){
  if(!held.has(name)){
   const rows=(async()=>{
    const all=[];
    for(const group of Object.keys(tables[name]).sort())all.push(...parse(await read(tables[name][group])));
    return all;
   })();
   held.set(name,rows);
   rows.catch(()=>held.delete(name));
  }
  return held.get(name);
 }
 const without=({chunks,...row})=>row;
 const lost=()=>fail('MISSING','Il file era già perso quando questa versione è stata pubblicata.');

 // Senza catalogo ed esclusioni non si apre.
 await table('catalog');await table('excluded');
 return {
  lock:'sleep-guardian:published',
  manifest,table,
  where:'Copia cifrata, in sola lettura.',
  persist:async()=>true,
  close(){},
  state:async()=>state,
  catalog:async({from='',to='9999'}={})=>(await table('catalog')).filter(n=>n.key>=from&&n.key<=to),
  sources:async()=>(await table('sources')).map(without),
  async load(operation,path,signal,range){
   const row=(await table('sources')).find(r=>r.operation===operation&&r.path===path);
   if(!row)throw fail('MISSING','L\'originale non è nella copia cifrata.');
   if(!row.chunks)throw lost();
   if(!range){
    const bytes=await read(row.chunks,signal);
    if(bytes.byteLength!==row.size)throw damaged();
    return bytes;
   }
   const at=Number(range.at),length=Number(range.length);
   if(!(at>=0&&length>=0&&at+length<=row.size))throw damaged();
   const first=Math.floor(at/SIZE),bytes=await read(row.chunks.slice(first,Math.ceil((at+length)/SIZE)),signal);
   return bytes.slice(at-first*SIZE,at-first*SIZE+length);
  },
  glasgow:()=>table('glasgow'),
  polar:()=>table('polar'),
  excluded:()=>table('excluded'),
  annotations:async night=>(await table('annotations')).filter(n=>night===undefined||n.night===night).map(n=>({...n,media:n.media.map(without)})),
  async media(sha256,signal){
   const item=(await table('annotations')).flatMap(n=>n.media).find(m=>m.sha256===sha256);
   return item?.chunks&&new Blob([await read(item.chunks,signal)]);
  }
 };
}

export async function openPublished(source,master){
 const refuse=async()=>{throw fail('READ_ONLY','La copia cifrata è in sola lettura.');};
 return {...createArchive(await publishedBackend(source,master)),...Object.fromEntries(WRITES.map(name=>[name,refuse]))};
}
