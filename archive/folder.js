// SPDX-License-Identifier: GPL-3.0-or-later
// La cartella sincronizzata (ADR 0006): quali versioni ci sono, pubblicare, caricare e scegliere.
// backend.folder: info, read, write, list, parents, aside, published, block, have, media, adopt. master: la chiave del dispositivo.
import {publish,publishedBackend} from './published.js';
import {openSeal,MANIFEST} from './seal.js';
import {hex} from '../engine/polar-blocks.js';
import {fail} from './archive.js';

const TABLES=['catalog','sources','glasgow','polar','annotations','excluded'];
const blockName=path=>path.split('/').at(-1);
const late=()=>fail('MISSING','Nella cartella mancano ancora dei file: aspetta che il cloud finisca di sincronizzare.');

// Ciò che c'è nella cartella. names: le versioni leggibili; heads: quelle che nessun'altra cita.
async function look(backend,master){
 const io=backend.folder,info=await io.info(),list=await io.list(),parents=new Map(Object.entries(list.parents)),learned={};
 const unread=[];
 let seal;
 for(const name of list.revisions){
  if(parents.has(name))continue;
  try{
   seal??=await openSeal(info.header,master);
   const found=JSON.parse(new TextDecoder().decode(await seal.open(MANIFEST,name,await io.read('revisions/'+name)))).parents;
   parents.set(name,found);learned[name]=found;
  }catch(e){
   // Arrivata a metà: si rilegge la prossima volta.
   if(!['DAMAGED','MISSING'].includes(e.code))throw e;
   unread.push(name);
  }
 }
 if(Object.keys(learned).length)await io.parents(learned);
 const names=list.revisions.filter(name=>parents.has(name)),cited=new Set(names.flatMap(name=>parents.get(name)));
 const heads=names.filter(name=>!cited.has(name));
 const {revision}=await backend.state(),data=revision>0,dirty=data&&info.changes!==info.published;
 // Ciò che l'utente ha lasciato da parte non fa più aspettare: resta una versione tra le altre, se si legge.
 const aside=new Set(list.aside),incomplete=heads.filter(name=>parents.get(name).some(parent=>!names.includes(parent)));
 const pending=[...unread,...incomplete].filter(name=>!aside.has(name));
 return {info,list,parents,names,heads,data,dirty,pending,waiting:pending.length>0};
}

// La riga della tabella dell'ADR 0006 in cui si trova questo Mac.
function stateOf({info,list,names,heads,data,dirty,waiting}){
 if(waiting)return 'waiting';
 // Versioni che ci sono ma non si leggono: un Mac senza dati non ha che da aspettare.
 if(!names.length)return info.base?'behind':!data&&list.revisions.length?'waiting':'empty';
 if(info.base&&!names.includes(info.base))return 'behind';
 if(heads.length>1)return 'diverged';
 if(heads[0]===info.base)return 'same';
 // Un Mac senza dati può solo caricare; con modifiche proprie, o dati mai collegati, le versioni sono due.
 return data&&(dirty||!info.base)?'diverged':'remote';
}

// Si blocca solo ciò che creerebbe una versione superata.
async function guard(backend,found,state){
 const blocked=state==='remote'||(!found.data&&found.list.revisions.length>0);
 if(blocked!==found.info.blocked)await backend.folder.block(blocked);
 return blocked;
}

export async function status(backend,master){
 const found=await look(backend,master),state=stateOf(found);
 const blocked=await guard(backend,found,state);
 return {state,blocked,heads:found.heads,base:found.info.base,data:found.data,dirty:found.dirty,pending:found.pending.length};
}

// Scrive una versione e la segna come base. Il contatore letto prima: ciò che cambia intanto resta da pubblicare.
async function write(backend,master,found,parents){
 const io=backend.folder,{changes,header,base}=await io.info(),intact=new Set(found.list.intact),missing=[];
 const target={
  read:path=>io.read(path).catch(e=>{if(e.code==='MISSING')return null;throw e;}),
  async write(path,bytes){await io.write(path,bytes);if(path.startsWith('blocks/'))intact.add(blockName(path));},
  has:async path=>intact.has(blockName(path))
 };
 const name=await publish(backend,{header,master},target,parents,{base,missing});
 // Un file tolto proprio adesso non è perso: si ripete.
 if(missing.length&&(await io.info()).changes!==changes)throw fail('CONFLICT','L\'archivio è cambiato durante la copia: ripeti.');
 await io.published(name,changes);
 return {name,missing};
}

// Pubblica se serve. In una divergenza la versione locale entra come ramo, così ci sono entrambe.
export async function sync(backend,master){
 const found=await look(backend,master),state=stateOf(found),{base}=found.info;
 let missing=[],published=false;
 if(found.dirty&&['empty','same','diverged'].includes(state))({missing}=await write(backend,master,found,base?[base]:[])),published=true;
 return {...await status(backend,master),published,missing};
}

// Le due uscite da una cartella incompleta o tornata indietro: ciò che manca si lascia da parte.
// Si cita solo ciò che questo Mac aveva già: il lavoro di un altro resta una versione da scegliere.
export async function republish(backend,master){
 const found=await look(backend,master),{base}=found.info,known=new Set(),queue=base?[base]:[];
 while(queue.length){
  const name=queue.pop();
  if(!known.has(name)){known.add(name);queue.push(...found.parents.get(name)??[]);}
 }
 if(found.pending.length)await backend.folder.aside(found.pending);
 let missing=[],published=false;
 if(found.data){
  const parents=found.names.filter(name=>name===base||found.heads.includes(name)&&known.has(name));
  ({missing}=await write(backend,master,await look(backend,master),parents));published=true;
 }
 return {...await status(backend,master),published,missing};
}

// Cosa contiene una versione, per farla scegliere. source: {read}.
export const describe=(backend,master,name)=>summary(backend.folder,master,name);
export async function summary(source,master,name){
 const version=await publishedBackend(source,master,name),excluded=new Set(await version.table('excluded'));
 return {name,created:version.manifest.created,
  nights:(await version.table('catalog')).map(n=>n.key).filter(key=>!excluded.has(key)),
  notes:(await version.table('annotations')).map(({id,night,title,text,start,end,revision,media})=>({id,night,title,text,start,end,revision,media:media.map(m=>m.sha256)}))};
}

// Le tabelle di una versione e tutti i blocchi che le servono, quelli di originali e allegati compresi.
export async function contents(source,master,name){
 const version=await publishedBackend(source,master,name),tables={};
 for(const table of TABLES)tables[table]=await version.table(table);
 const media=tables.annotations.flatMap(n=>n.media);
 const blocks=[...Object.values(version.manifest.tables).flatMap(groups=>Object.values(groups).flat()),
  ...[...tables.sources,...media].flatMap(file=>file.chunks??[])];
 return {version,tables,media,blocks};
}

// Copia i file di una versione, verificati, e la fa adottare dall'archivio locale: tutta o niente.
// io: {have: ciò che c'è già, media(sha256, blob, operazione), adopt(operazione, richiesta)}.
// extra: lo spazio che serve oltre ai file copiati.
export async function fill(backend,{version,tables,media},io,revision,{onProgress,signal,extra=0}={}){
 const wanted=new Map();
 for(const row of tables.sources)if(row.chunks&&!io.have.sources.includes(row.sha256))wanted.set(row.sha256,{row,kind:'source'});
 for(const item of media)if(item.chunks&&!io.have.media.includes(item.sha256))wanted.set('m'+item.sha256,{row:item,kind:'media'});
 const operation=await backend.begin([...wanted.values()].reduce((sum,{row})=>sum+row.size,extra),revision,true);
 try{
  let done=0;
  for(const {row,kind} of wanted.values()){
   await onProgress?.({phase:'files',done:done++,total:wanted.size});
   signal?.throwIfAborted();
   const bytes=kind==='source'?await version.load(row.operation,row.path,signal):await (await version.media(row.sha256,signal)).arrayBuffer();
   if(bytes.byteLength!==row.size||await hex(bytes)!==row.sha256)throw fail('DAMAGED','Un file della copia è alterato: non si carica niente.');
   if(kind==='media')await io.media(row.sha256,new Blob([bytes]),operation);
   else await backend.save(operation,{path:row.sha256,name:row.name,sha256:row.sha256,reader:row.reader,imported:row.imported},bytes);
  }
  signal?.throwIfAborted();
  const {state}=version.manifest,without=({chunks,...row})=>row;
  await io.adopt(operation,{
   lost:[...tables.sources,...media].filter(file=>!file.chunks).map(file=>file.sha256),
   meta:{revision:state.revision,device:state.device,serial:state.serial,imported:Math.max(0,...tables.sources.map(s=>s.imported))||Date.now()},
   tables:{...tables,sources:tables.sources.map(without),annotations:tables.annotations.map(n=>({...n,media:n.media.map(without)}))}});
 }catch(e){
  await backend.discard(operation).catch(()=>{});
  throw e?.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente nel browser.'):e;
 }
}

// Sostituisce l'archivio locale con una versione della cartella: solo se c'è tutta.
export async function load(backend,master,name,onProgress){
 const io=backend.folder,info=await io.info(),list=await io.list();
 const {revision}=await backend.state();
 // Ciò che non è ancora nella cartella non si sostituisce.
 if(revision>0&&info.changes!==info.published)throw fail('CONFLICT','Ci sono modifiche non ancora pubblicate: ricontrolla e riprova.');
 // Solo di un blocco letto e autenticato si ricorda che è intero.
 const read=new Set();
 const source={async read(path){const bytes=await io.read(path);if(path.startsWith('blocks/'))read.add(blockName(path));return bytes;}};
 const found=await contents(source,master,name);
 const present=new Set(list.blocks);
 if(found.blocks.some(block=>!present.has(block)))throw late();
 await fill(backend,found,{have:await io.have(),media:io.media,
  adopt:(operation,request)=>io.adopt(operation,{...request,changes:info.changes,base:name,blocks:[...read]})},revision,{onProgress});
}

// Nella cartella non manca niente di questa versione.
async function whole(backend,master,name){
 try{
  const {blocks}=await contents(backend.folder,master,name),intact=new Set((await backend.folder.list()).intact);
  return blocks.every(block=>intact.has(block));
 }catch(e){
  if(!['MISSING','DAMAGED'].includes(e.code))throw e;
  return false;
 }
}

// L'utente sceglie una versione: la si carica se non è la sua, e il nuovo manifesto cita quelle che ha visto.
// shown: le versioni mostrate per intero. Una arrivata o completata dopo resta da scegliere.
export async function resolve(backend,master,choice,shown,onProgress){
 // Prima la versione locale nella cartella: dopo il caricamento non ci sarebbe più.
 await sync(backend,master);
 let before=await look(backend,master);
 // Solo se le versioni sono ancora lì tutte, la locale compresa.
 if(stateOf(before)!=='diverged'||!before.heads.includes(choice))throw fail('CONFLICT','La cartella è cambiata nel frattempo: ricontrolla le versioni.');
 const {base}=before.info;
 if(choice!==base){
  // Il cloud può aver tolto dei blocchi alla versione di questo Mac: si riscrive finché c'è ancora l'originale.
  if(base&&!await whole(backend,master,base))await write(backend,master,before,[base]);
  await load(backend,master,choice,onProgress);
  before=await look(backend,master);
 }
 const cited=new Set([...shown,choice,base]);
 const {missing}=await write(backend,master,before,before.heads.filter(name=>cited.has(name)));
 return {...await status(backend,master),published:true,missing};
}
