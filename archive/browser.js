// SPDX-License-Identifier: GPL-3.0-or-later
// Archivio nel browser: originali e catalogo in IndexedDB. La lettura dei trend usa solo il catalogo.
import {readEDF,readTags,VERSION} from '../engine/edf.js';
import {buildNights} from '../engine/nights.js';
import {nightKeys,buildNight,summarizeNight} from '../engine/catalog.js';
import {ignored as hidden,isData,isProperties} from '../engine/philips.js';

const fail=(code,message,errors=[])=>Object.assign(Error(message),{code,errors});
const result=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
const done=tx=>new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('Salvataggio annullato'));});
// Percorso logico come nella v1: da DATALOG o SETTINGS in giù, maiuscolo.
function logicalPath(path){
 const parts=path.replaceAll('\\','/').split('/').filter(Boolean),anchor=parts.findIndex(p=>/^(DATALOG|SETTINGS)$/i.test(p));
 return (anchor>=0?parts.slice(anchor).join('/'):parts.at(-1)).toUpperCase();
}

export async function openArchive(name='sleep-guardian'){
 const opening=indexedDB.open(name,1);
 opening.onupgradeneeded=()=>{
  opening.result.createObjectStore('meta',{keyPath:'id'});
  opening.result.createObjectStore('sources',{keyPath:['operation','path']});
  opening.result.createObjectStore('catalog',{keyPath:'key'});
 };
 const db=await result(opening).catch(e=>{throw e.name==='VersionError'?fail('ARCHIVE_NEWER','L\'archivio è di una versione più recente di Sleep Guardian: non viene toccato.'):e;});
 db.onversionchange=()=>db.close();
 const read=(store,method,...args)=>result(db.transaction(store).objectStore(store)[method](...args));
 const write=async(store,fn)=>{const tx=db.transaction(store,'readwrite'),finished=done(tx);fn(tx.objectStore(store));await finished;};

 function range({from,to}={}){
  if(from&&to)return IDBKeyRange.bound(from,to);
  return from?IDBKeyRange.lowerBound(from):to?IDBKeyRange.upperBound(to):null;
 }
 const catalog=filter=>read('catalog','getAll',range(filter));

 async function listNights(filter){
  return (await catalog(filter)).map(({key,usage,intervals,channels})=>({key,usage,intervals,channels:Object.keys(channels)}));
 }
 // Righe pronte per movingMean. Un valore assente è null, mai zero.
 async function getTrend(filter,metrics,{excludeZeros=false}={}){
  const nights=await catalog(filter);
  const value=(night,metric)=>{
   if(metric==='usage')return night.usage;
   if(metric==='apnea'||metric==='hypopnea')return night.events?.[metric]??null;
   if(!metric.startsWith('mean:'))throw Error('Metrica sconosciuta: '+metric);
   const channel=night.channels[metric.slice(5)];
   return (excludeZeros&&channel?.withoutZeros!==undefined?channel.withoutZeros:channel?.all)?.mean??null;
  };
  const unit=metric=>metric==='usage'?'h':metric.startsWith('mean:')?nights.find(n=>n.channels[metric.slice(5)])?.channels[metric.slice(5)].unit??'':'eventi';
  return {units:Object.fromEntries(metrics.map(m=>[m,unit(m)])),
   rows:nights.map(night=>Object.fromEntries([['key',night.key],...metrics.map(m=>[m,value(night,m)])]))};
 }

 async function store(files,operation,onProgress){
  const errors=[],picked=new Map(),serials=new Set();let ignored=0,empty=0;
  for(const {path,file} of files){
   const base=path.split('/').at(-1);
   if(hidden(path)){ignored++;continue;}
   if(isProperties(base)||isData(base))throw fail('PHILIPS','I dati Philips non si possono ancora importare.');
   if(!/\.(edf|tgt)$/i.test(base)){ignored++;continue;}
   // Prima di scartare i percorsi ripetuti: due copie di schede hanno gli stessi nomi.
   if(/\.tgt$/i.test(base)){const {SRN}=readTags(await file.arrayBuffer().catch(()=>new ArrayBuffer(0)));if(SRN)serials.add(SRN);}
   const logical=logicalPath(path);
   if(picked.has(logical))errors.push({path:logical,message:'Percorso ripetuto: vale il primo file.'});
   else picked.set(logical,file);
  }
  if(serials.size>1)throw fail('TWO_DEVICES','Ci sono file di due apparecchi diversi: un archivio ne contiene uno solo.',errors);
  const size=[...picked.values()].reduce((sum,file)=>sum+file.size,0),{quota,usage}=await navigator.storage.estimate();
  const noSpace=()=>fail('NO_SPACE',`Spazio insufficiente nel browser: servono ${Math.ceil(size/1e6)} MB.`);
  if(size>quota-usage)throw noSpace();
  // In memoria restano solo le notti toccate da ogni file, lo STR e le etichette.
  const sources=[],tags=[],started=Date.now();let count=0;
  for(const [path,file] of [...picked].sort(([a],[b])=>a<b?-1:1)){
   await onProgress?.({phase:'files',done:count++,total:picked.size});
   const base=path.split('/').at(-1),imported=started+count;let bytes,parsed,labels,keys;
   try{
    bytes=await file.arrayBuffer();
    if(base.endsWith('.TGT'))labels=readTags(bytes);else{parsed=readEDF(bytes,file.name);keys=nightKeys(parsed);}
   }catch(e){
    if(e.code==='EDF_NO_DATA')empty++;else errors.push({path,message:e.message});
    continue;
   }
   const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
   await write('sources',s=>s.put({operation,path,name:file.name,size:bytes.byteLength,sha256,reader:VERSION,imported,blob:new Blob([bytes])}));
   if(labels)tags.push({path,imported,tags:labels});
   else sources.push({path,name:file.name,imported,keys,parsed:parsed.summary?parsed:undefined});
  }

  const byNight=new Map();
  for(const source of sources)for(const key of source.keys){const list=byNight.get(key)??[];list.push(source);byNight.set(key,list);}
  const nights=[],keys=[...byNight.keys()].sort();
  for(const [i,key] of keys.entries()){
   await onProgress?.({phase:'nights',done:i,total:keys.length});
   const own=[];
   for(const source of byNight.get(key)){
    const parsed=source.parsed??readEDF(await (await read('sources','get',[operation,source.path])).blob.arrayBuffer(),source.name);
    own.push({path:source.path,imported:source.imported,parsed});
   }
   const night=buildNight(key,own);
   if(night)nights.push(summarizeNight(night,own));
  }
  if(!nights.length)throw fail('NO_NIGHTS','Nessuna notte leggibile nella cartella scelta.',errors);

  // Unica transazione che rende visibile l'archivio.
  const tx=db.transaction(['meta','catalog'],'readwrite'),finished=done(tx);
  try{
   for(const night of nights)tx.objectStore('catalog').put(night);
   tx.objectStore('meta').add({id:'archive',revision:1,operation,device:buildNights(tags).device,imported:started});
  }catch(e){finished.catch(()=>{});tx.abort();throw e;}
  await finished;
  return {nights:nights.length,saved:sources.length+tags.length,ignored,empty,errors};
 }

 // files: [{path, file}]. Finché l'import non si conclude l'archivio resta vuoto.
 function importSources(files,{onProgress}={}){
  return navigator.locks.request(name+':import',async()=>{
   if(await read('meta','get','archive'))throw fail('ARCHIVE_EXISTS','L\'archivio contiene già dei dati. L\'aggiunta di nuove notti arriverà più avanti.');
   // Resti di un import interrotto.
   await write('sources',s=>s.clear());
   const operation=crypto.randomUUID();
   try{return await store(files,operation,onProgress);}
   catch(e){
    await write('sources',s=>s.delete(IDBKeyRange.bound([operation],[operation,[]]))).catch(()=>{});
    throw e?.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente nel browser.'):e;
   }
  });
 }

 return {listNights,getTrend,importSources,close:()=>db.close()};
}
