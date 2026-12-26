// SPDX-License-Identifier: GPL-3.0-or-later
// Archivio nel browser: originali e catalogo in IndexedDB.
import {createArchive,fail} from './archive.js';

const result=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});
const done=tx=>new Promise((resolve,reject)=>{tx.oncomplete=()=>resolve();tx.onabort=()=>reject(tx.error||Error('Salvataggio annullato'));});
export async function openArchive(name='sleep-guardian'){
 const opening=indexedDB.open(name,9);let old=false;
 opening.onupgradeneeded=({oldVersion})=>{
  // Gli archivi di prova della versione 1 non si convertono e non si toccano.
  if(oldVersion===1){old=true;opening.transaction.abort();return;}
  if(!oldVersion){
   opening.result.createObjectStore('meta',{keyPath:'id'});
   opening.result.createObjectStore('sources',{keyPath:['operation','path']});
   opening.result.createObjectStore('catalog',{keyPath:'key'});
  }
  // Versione 3: risultati Glasgow. Un archivio 2 riceve solo lo spazio vuoto, o resta com'era.
  if(oldVersion<3)opening.result.createObjectStore('glasgow',{keyPath:'key'});
  // Versione 4: registrazioni Polar.
  if(oldVersion<4)opening.result.createObjectStore('polar',{keyPath:'id'});
  // Versione 5: notti escluse.
  if(oldVersion<5)opening.result.createObjectStore('excluded',{keyPath:'key'});
  // Versione 6: note e loro allegati.
  if(oldVersion<6){
   opening.result.createObjectStore('annotations',{keyPath:'id'}).createIndex('night','night');
   opening.result.createObjectStore('media',{keyPath:'sha256'});
  }
  // Versione 7: nessuno spazio nuovo, ma tra le registrazioni ci sono quelle dei sensori.
  // Versione 8: nessuno spazio nuovo, ma le registrazioni hanno uno scarto che il codice precedente ignorerebbe.
  // Versione 9: nessuno spazio nuovo, ma ci sono canali regolari che il codice precedente non sa leggere.
 };
 const db=await result(opening).catch(e=>{
  if(old)throw fail('ARCHIVE_OLD','L\'archivio di questo browser è di una versione di prova precedente: non viene toccato. Per ricominciare cancella i dati del sito e reimporta la scheda SD.');
  throw e.name==='VersionError'?fail('ARCHIVE_NEWER','L\'archivio è di una versione più recente di Sleep Guardian: non viene toccato.'):e;
 });
 db.onversionchange=()=>db.close();
 const read=(store,method,...args)=>result(db.transaction(store).objectStore(store)[method](...args));
 const write=async(store,fn)=>{const tx=db.transaction(store,'readwrite'),finished=done(tx);fn(tx.objectStore(store));await finished;};

 function range({from,to}={}){
  if(from&&to)return IDBKeyRange.bound(from,to);
  return from?IDBKeyRange.lowerBound(from):to?IDBKeyRange.upperBound(to):null;
 }
 const pending=async()=>(await read('meta','get','pending'))?.operation;
 const range_=operation=>IDBKeyRange.bound([operation],[operation,[]]);
 // Solo l'operazione ancora aperta: quelle concluse non si toccano.
 async function discard(operation){
  const tx=db.transaction(['meta','sources','annotations','media'],'readwrite'),finished=done(tx);
  const open=await result(tx.objectStore('meta').get('pending'));
  if(open&&(!operation||open.operation===operation)){
   tx.objectStore('sources').delete(range_(open.operation));
   tx.objectStore('meta').delete('pending');
   // Gli allegati di un ripristino interrotto, salvo quelli che una nota usa.
   if(open.media){
    const used=new Set((await result(tx.objectStore('annotations').getAll())).flatMap(n=>n.media.map(m=>m.sha256)));
    for(const sha256 of open.media)if(!used.has(sha256))tx.objectStore('media').delete(sha256);
   }
  }
  await finished;
 }
 const restore={
  // La transazione finale riscrive gli originali sotto il loro percorso: per un momento occupano il doppio.
  twice:true,
  async media(sha256,blob,operation){
   const tx=db.transaction(['meta','media'],'readwrite'),finished=done(tx),meta=tx.objectStore('meta');
   const open=await result(meta.get('pending'));
   if(open?.operation!==operation){finished.catch(()=>{});tx.abort();throw fail('SUPERSEDED','Un altro import è iniziato: questo non è stato salvato.');}
   meta.put({...open,media:[...open.media??[],sha256]});
   tx.objectStore('media').put({sha256,blob});
   await finished;
  },
  // Unica transazione che rende visibile la versione ripristinata, solo se l'archivio è vuoto.
  async adopt(operation,{header,meta:state,tables}){
   const stores=['meta','sources','catalog','glasgow','polar','annotations','excluded'];
   const tx=db.transaction(stores,'readwrite'),finished=done(tx),[meta,sources]=['meta','sources'].map(name=>tx.objectStore(name));
   try{
    const [open,archive]=await Promise.all([result(meta.get('pending')),result(meta.get('archive'))]);
    if(open?.operation!==operation)throw fail('SUPERSEDED','Un altro import è iniziato: questo non è stato salvato.');
    if(archive?.revision)throw fail('NOT_EMPTY','Su questo dispositivo ci sono già dei dati: il ripristino vale solo per un archivio vuoto.');
    const blobs=new Map((await result(sources.getAll(range_(operation)))).map(s=>[s.sha256,s.blob]));
    sources.delete(range_(operation));
    for(const row of tables.sources)sources.put({...row,blob:blobs.get(row.sha256)});
    for(const name of ['catalog','glasgow','polar','annotations'])for(const row of tables[name])tx.objectStore(name).put(row);
    for(const key of tables.excluded)tx.objectStore('excluded').put({key});
    meta.put({id:'archive',revision:state.revision+1,operation,device:state.device,serial:state.serial,imported:state.imported});
    meta.put({id:'keys',header});
    meta.delete('pending');
   }catch(e){finished.catch(()=>{});tx.abort();throw e;}
   await finished;
  }
 };

 // Cambia la nota id sulla sua revisione; row null la toglie. Nota e allegati in una sola transazione.
 async function writeNote(expected,id,row,files=[]){
  const tx=db.transaction(['annotations','media'],'readwrite'),finished=done(tx),notes=tx.objectStore('annotations'),media=tx.objectStore('media');
  try{
   const old=await result(notes.get(id));
   if((old?.revision??0)!==expected||!row&&!old)throw fail('CONFLICT','La nota è cambiata nel frattempo.');
   for(const file of files)media.put(file);
   if(row){
    for(const {sha256} of row.media)
     if(!files.some(f=>f.sha256===sha256)&&!await result(media.getKey(sha256)))throw fail('MEDIA_LOST','Un allegato non c\'è più: riprova.');
    notes.put({...row,revision:expected+1});
   }else notes.delete(id);
   const used=new Set((await result(notes.getAll())).flatMap(n=>n.media.map(m=>m.sha256)));
   for(const {sha256} of old?.media??[])if(!used.has(sha256))media.delete(sha256);
  }catch(e){finished.catch(()=>{});tx.abort();throw e;}
  await finished;
 }

 return createArchive({
  lock:name+':import',
  where:'I dati restano in questo browser, che può cancellarli se manca spazio o se si puliscono i dati del sito: conserva la scheda SD.',
  persist:()=>navigator.storage.persist(),
  close:()=>db.close(),
  catalog:filter=>read('catalog','getAll',range(filter)),
  state:async()=>await read('meta','get','archive')??{revision:0,serial:'',device:''},
  async sources(){
   const open=await pending();
   return (await read('sources','getAll')).filter(s=>s.operation!==open).map(({blob,...source})=>source);
  },
  async begin(size){
   // Resti di un import interrotto.
   await discard();
   const {quota,usage}=await navigator.storage.estimate();
   if(size>quota-usage)throw fail('NO_SPACE',`Spazio insufficiente nel browser: servono ${Math.ceil(size/1e6)} MB.`);
   const operation=crypto.randomUUID();
   await write('meta',s=>s.put({id:'pending',operation}));
   return operation;
  },
  save:(operation,source,bytes)=>write('sources',s=>s.put({...source,operation,blob:new Blob([bytes])})),
  async load(operation,path,signal,range){
   const source=await read('sources','get',[operation,path]);
   // Senza blob: era già perso nella copia da cui si è ripristinato.
   if(!source?.blob)throw fail('NO_SOURCE','L\'originale non è più nell\'archivio.');
   return (range?source.blob.slice(range.at,range.at+range.length):source.blob).arrayBuffer();
  },
  // Unica transazione che rende visibile ciò che è nuovo.
  async commit(operation,{expected,device,serial,imported,stale=[],polar},nights){
   const tx=db.transaction(['meta','catalog','glasgow','polar'],'readwrite'),finished=done(tx),meta=tx.objectStore('meta');
   try{
    const [open,archive]=await Promise.all([result(meta.get('pending')),result(meta.get('archive'))]);
    if(open?.operation!==operation||(archive?.revision??0)!==expected)throw fail('CONFLICT','L\'archivio è cambiato nel frattempo.');
    // Flusso cambiato: il risultato di prima non vale più.
    for(const key of stale)tx.objectStore('glasgow').delete(key);
    for(const night of nights)tx.objectStore('catalog').put(night);
    if(polar)tx.objectStore('polar').put(polar);
    meta.put({id:'archive',revision:expected+1,operation,device,serial,imported});
    meta.delete('pending');
   }catch(e){finished.catch(()=>{});tx.abort();throw e;}
   await finished;
  },
  discard,restore,
  keys:async()=>(await read('meta','get','keys'))?.header??null,
  setKeys:header=>write('meta',s=>s.put({id:'keys',header})),
  glasgow:()=>read('glasgow','getAll'),
  // Solo sulla revisione da cui è partito il calcolo.
  async saveGlasgow(expected,row){
   const tx=db.transaction(['meta','glasgow'],'readwrite'),finished=done(tx);
   const archive=await result(tx.objectStore('meta').get('archive'));
   if(archive?.revision!==expected){finished.catch(()=>{});tx.abort();throw fail('CONFLICT','L\'archivio è cambiato nel frattempo.');}
   tx.objectStore('glasgow').put(row);
   await finished;
  },
  excluded:async()=>(await read('excluded','getAll')).map(r=>r.key),
  async saveExcluded(expected,key,excluded){
   const tx=db.transaction(['meta','excluded'],'readwrite'),finished=done(tx),meta=tx.objectStore('meta');
   const archive=await result(meta.get('archive'));
   if(archive?.revision!==expected){finished.catch(()=>{});tx.abort();throw fail('CONFLICT','L\'archivio è cambiato nel frattempo.');}
   if(excluded)tx.objectStore('excluded').put({key});else tx.objectStore('excluded').delete(key);
   meta.put({...archive,revision:expected+1});
   await finished;
  },
  // Senza notte, tutte.
  annotations:night=>night===undefined?read('annotations','getAll'):result(db.transaction('annotations').objectStore('annotations').index('night').getAll(night)),
  saveAnnotation:(expected,row,files)=>writeNote(expected,row.id,row,files),
  removeAnnotation:(id,expected)=>writeNote(expected,id,null),
  media:async sha256=>(await read('media','get',sha256))?.blob,
  polar:()=>read('polar','getAll'),
  // Cambia una registrazione che c'è già: è una modifica, la revisione avanza.
  async savePolar(expected,row){
   const tx=db.transaction(['meta','polar'],'readwrite'),finished=done(tx),meta=tx.objectStore('meta');
   const archive=await result(meta.get('archive'));
   if(archive?.revision!==expected){finished.catch(()=>{});tx.abort();throw fail('CONFLICT','L\'archivio è cambiato nel frattempo.');}
   tx.objectStore('polar').put(row);
   meta.put({...archive,revision:expected+1});
   await finished;
  }
 });
}
