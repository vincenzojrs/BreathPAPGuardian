// SPDX-License-Identifier: GPL-3.0-or-later
// Archivio nel browser: originali e catalogo in IndexedDB.
import {createArchive,fail} from './archive.js';

const result=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
const done=tx=>new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('Salvataggio annullato'));});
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
 const discard=operation=>write('sources',s=>s.delete(IDBKeyRange.bound([operation],[operation,[]])));

 return createArchive({
  lock:name+':import',
  where:'I dati restano in questo browser, che può cancellarli se manca spazio o se si puliscono i dati del sito: conserva la scheda SD.',
  persist:()=>navigator.storage.persist(),
  close:()=>db.close(),
  catalog:filter=>read('catalog','getAll',range(filter)),
  exists:async()=>!!await read('meta','get','archive'),
  async begin(size){
   // Resti di un import interrotto.
   await write('sources',s=>s.clear());
   const {quota,usage}=await navigator.storage.estimate();
   if(size>quota-usage)throw fail('NO_SPACE',`Spazio insufficiente nel browser: servono ${Math.ceil(size/1e6)} MB.`);
   return crypto.randomUUID();
  },
  save:(operation,source,bytes)=>write('sources',s=>s.put({operation,...source,blob:new Blob([bytes])})),
  load:async(operation,path)=>(await read('sources','get',[operation,path])).blob.arrayBuffer(),
  // Unica transazione che rende visibile l'archivio.
  async commit(operation,{device,imported},nights){
   const tx=db.transaction(['meta','catalog'],'readwrite'),finished=done(tx);
   try{
    for(const night of nights)tx.objectStore('catalog').put(night);
    tx.objectStore('meta').add({id:'archive',revision:1,operation,device,imported});
   }catch(e){finished.catch(()=>{});tx.abort();throw e;}
   await finished;
  },
  discard
 });
}
