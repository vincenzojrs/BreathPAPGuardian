// SPDX-License-Identifier: GPL-3.0-or-later
// Backup indipendente (ADR 0007): una versione cifrata a parte, e il ripristino in un archivio vuoto.
// target: {read(percorso) -> byte oppure null, write(percorso, byte)}. source: {read, list() -> percorsi}. keys: {header, master}.
import {fail} from './archive.js';
import {publish,publishedFiles} from './published.js';
import {openSeal,BLOCK,MANIFEST} from './seal.js';
import {contents,bring} from './folder.js';

const NAME=/^[0-9a-f]{64}$/;
const text=bytes=>new TextDecoder().decode(bytes);
// I file di una versione, uno per contenuto: un allegato condiviso conta una volta.
const distinct=files=>[...new Map(files.map(f=>[f.sha256,f])).values()];
const total=files=>distinct(files).reduce((sum,f)=>sum+f.size,0);

// Un file che il disco non riesce più a leggere vale come mancante: si riscrive. Se manca la cartella intera, ci si ferma.
const readable=target=>async path=>{
 try{return await target.read(path);}
 catch(e){if(['SERVER_GONE','NO_FOLDER'].includes(e.code)||!/^(blocks|revisions)\//.test(path))throw e;return null;}
};

async function latest(target){
 const found=await target.read('latest'),name=found&&text(found).trim();
 return name&&NAME.test(name)?name:undefined;
}

// Quanti byte ha ciò che il backup non contiene ancora, prima della compressione.
export async function needed(backend,target,{master}){
 const known=await publishedFiles({read:readable(target)},master,await latest(target));
 const files=[...await backend.sources(),...(await backend.annotations()).flatMap(n=>n.media)];
 return total(files.filter(f=>!known.has(f.sha256)));
}

export async function exportBackup(backend,keys,target,{onProgress}={}){
 const seal=await openSeal(keys.header,keys.master),sound=new Map(),missing=[];
 const checked={
  read:readable(target),
  async write(path,bytes){await target.write(path,bytes);sound.set(path,true);},
  // Un blocco già presente si riusa solo se si legge e si autentica.
  async has(path){
   if(!sound.has(path)){
    const found=await checked.read(path);
    sound.set(path,!!found&&await seal.open(BLOCK,path.split('/').at(-1),found).then(()=>true,()=>false));
   }
   return sound.get(path);
  }
 };
 const name=await publish(backend,keys,checked,[],{base:await latest(target),missing,onProgress});
 return {name,missing};
}

// Le versioni nella cartella, dalla più recente. broken: quante non si leggono.
export async function versions(source,master){
 const seal=await openSeal(JSON.parse(text(await source.read('archive.json'))),master),versions=[];
 let broken=0;
 for(const path of await source.list()){
  const [folder,name,more]=path.split('/');
  if(folder!=='revisions'||more!==undefined||!NAME.test(name))continue;
  try{versions.push({name,created:JSON.parse(text(await seal.open(MANIFEST,name,await source.read(path)))).created});}
  catch(e){
   if(!['DAMAGED','MISSING'].includes(e.code))throw e;
   broken++;
  }
 }
 return {versions:versions.sort((a,b)=>a.created<b.created?1:-1),broken};
}

async function complete(source,blocks){
 const present=new Set(await source.list());
 return blocks.every(name=>present.has(`blocks/${name.slice(0,2)}/${name}`));
}

// Cosa contiene una versione e quanto spazio serve per ripristinarla.
export async function inspect(source,master,name){
 const {tables,media,blocks}=await contents(source,master,name);
 const excluded=new Set(tables.excluded);
 return {nights:tables.catalog.map(n=>n.key).filter(key=>!excluded.has(key)),notes:tables.annotations.length,bytes:total([...tables.sources,...media].filter(f=>f.chunks)),complete:await complete(source,blocks)};
}

// Solo in un archivio vuoto: niente si sostituisce e niente si unisce.
export async function restoreBackup(backend,source,master,name,{onProgress}={}){
 const {revision}=await backend.state(),{header,folder,changes}=await backend.backup.info();
 if(revision)throw fail('NOT_EMPTY','Questo archivio contiene già dati: un backup si ripristina solo in un archivio vuoto.');
 const restore=JSON.parse(text(await source.read('archive.json')));
 if(folder&&header.id!==restore.id)throw fail('OTHER_ARCHIVE','È collegata la cartella sincronizzata di un altro archivio: per ripristinare questo backup usa un\'altra cartella dei dati.');
 const found=await contents(source,master,name);
 if(!await complete(source,found.blocks))throw fail('MISSING','Nel backup mancano dei file: non si ripristina niente.');
 try{await bring(backend,backend.backup,found,revision,{changes,base:name,blocks:()=>[],restore},onProgress);}
 catch(e){throw e?.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente: non è stato ripristinato niente.'):e;}
 return {lost:[...found.tables.sources,...found.media].filter(f=>!f.chunks).map(f=>f.path??f.name)};
}

// Una cartella scelta nel browser (Chrome, Edge). Ogni file compare intero, alla chiusura.
export function directoryTarget(root){
 const place=async(path,create)=>{
  const parts=path.split('/'),name=parts.pop();
  let folder=root;
  for(const part of parts)folder=await folder.getDirectoryHandle(part,{create});
  return folder.getFileHandle(name,{create});
 };
 return {
  async empty(){for await(const name of root.keys())if(!name.startsWith('.'))return false;return true;},
  async read(path){
   try{return new Uint8Array(await (await (await place(path,false)).getFile()).arrayBuffer());}
   catch(e){if(e.name==='NotFoundError')return null;throw e;}
  },
  async write(path,bytes){
   try{
    const out=await (await place(path,true)).createWritable();
    try{await out.write(bytes);await out.close();}
    catch(e){await out.abort().catch(()=>{});throw e;}
   }catch(e){
    throw e.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente nella destinazione: questo backup non è concluso, quelli di prima restano.')
     :fail('TARGET_GONE','La destinazione non si può più scrivere: controlla che il disco sia collegato e riprova.');
   }
  }
 };
}

// Una cartella scelta come file: si legge in ogni browser. Il primo pezzo del percorso è la cartella stessa.
export function fileSource(files){
 const found=new Map([...files].map(({path,file})=>[path.split('/').slice(1).join('/'),file]));
 return {
  list:async()=>[...found.keys()],
  async read(path){
   try{return found.has(path)?new Uint8Array(await found.get(path).arrayBuffer()):null;}
   catch{throw fail('MISSING','Un file del backup non si legge: controlla che il disco sia collegato.');}
  }
 };
}
