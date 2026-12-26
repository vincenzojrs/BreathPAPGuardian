// SPDX-License-Identifier: GPL-3.0-or-later
// Copia cifrata dell'archivio (ADR 0001 e 0005): scrive una revisione e la riapre in sola lettura.
// target e source: {write(percorso, byte), read(percorso) -> byte oppure null}.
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

// Legge tutto dall'archivio locale e scrive la revisione: blocchi, manifesto, per ultimo il puntatore.
export async function publish(backend,{header,master},target,parents=[]){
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

 const put=async bytes=>{
  const names=[];
  for(let at=0;at<bytes.byteLength;at+=SIZE){
   const {name,data}=await seal.seal(BLOCK,bytes.subarray(at,at+SIZE));
   await target.write(blockPath(name),data);
   names.push(name);
  }
  return names;
 };
 // Un file perso o cambiato sul disco non si pubblica a metà: la copia si ferma e dice quale.
 const putChecked=async(what,sha256,size,read)=>{
  let bytes;
  try{bytes=new Uint8Array(await read());}
  catch(e){if(e.code==='SERVER_GONE')throw e;throw fail('MISSING',`${what}: ${e.message}`);}
  if(bytes.length!==size||await hex(bytes)!==sha256)throw fail('MISSING',`${what}: il file non è più quello salvato.`);
  return put(bytes);
 };

 const catalog=await backend.catalog();
 const sources=[];
 for(const row of await backend.sources())
  sources.push({...row,chunks:await putChecked(row.path,row.sha256,row.size,()=>backend.load(row.operation,row.path))});
 // shortcut: le note si chiedono notte per notte; con migliaia di notti sul server serve una richiesta sola.
 const annotations=[],media=new Map();
 for(const {key} of catalog)for(const note of await backend.annotations(key)){
  const listed=[];
  for(const item of note.media){
   if(!media.has(item.sha256))media.set(item.sha256,await putChecked(item.name,item.sha256,item.size,async()=>(await backend.media(item.sha256)).arrayBuffer()));
   listed.push({...item,chunks:media.get(item.sha256)});
  }
  annotations.push({...note,media:listed});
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

 if((await backend.state()).revision!==state.revision)throw fail('CONFLICT','L\'archivio è cambiato durante la copia: ripeti.');
 // Solo questi tre campi: lo stato del server contiene anche il percorso della cartella.
 const {revision,device,serial}=state;
 const manifest=await seal.seal(MANIFEST,utf8(JSON.stringify({created:new Date().toISOString(),parents,state:{revision,device,serial},tables})));
 await target.write('revisions/'+manifest.name,manifest.data);
 await target.write('latest',utf8(manifest.name));
 return manifest.name;
}

// Il backend che legge la copia cifrata: ogni blocco si autentica quando serve.
export async function publishedBackend(source,master){
 const get=async path=>{
  const found=await source.read(path);
  if(!found)throw fail('MISSING','Nella copia cifrata manca un file: '+path);
  return found;
 };
 const seal=await openSeal(parse(await get('archive.json')),master);
 const latest=text(await get('latest')).trim();
 if(!/^[0-9a-f]{64}$/.test(latest))throw damaged();
 const {state,tables}=parse(await seal.open(MANIFEST,latest,await get('revisions/'+latest)));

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

 // Senza catalogo ed esclusioni non si apre.
 await table('catalog');await table('excluded');
 return {
  lock:'sleep-guardian:published',
  where:'Copia cifrata, in sola lettura.',
  persist:async()=>true,
  close(){},
  state:async()=>state,
  catalog:async({from='',to='9999'}={})=>(await table('catalog')).filter(n=>n.key>=from&&n.key<=to),
  sources:async()=>(await table('sources')).map(without),
  async load(operation,path,signal,range){
   const row=(await table('sources')).find(r=>r.operation===operation&&r.path===path);
   if(!row)throw fail('MISSING','L\'originale non è nella copia cifrata.');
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
  annotations:async night=>(await table('annotations')).filter(n=>n.night===night).map(n=>({...n,media:n.media.map(without)})),
  async media(sha256,signal){
   const item=(await table('annotations')).flatMap(n=>n.media).find(m=>m.sha256===sha256);
   return item&&new Blob([await read(item.chunks,signal)]);
  }
 };
}

export async function openPublished(source,master){
 const refuse=async()=>{throw fail('READ_ONLY','La copia cifrata è in sola lettura.');};
 return {...createArchive(await publishedBackend(source,master)),...Object.fromEntries(WRITES.map(name=>[name,refuse]))};
}
