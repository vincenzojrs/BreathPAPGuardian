// SPDX-License-Identifier: GPL-3.0-or-later
// Il backup indipendente (ADR 0007): la copia cifrata in una destinazione a parte.
// io: {read(percorso) -> byte oppure null, write(percorso, byte), empty()}.
import {publish} from './published.js';
import {openSeal,BLOCK} from './seal.js';
import {summary,contents,fill} from './folder.js';
import {zipEntries} from '../engine/zip.js';
import {fail} from './archive.js';

const text=bytes=>new TextDecoder().decode(bytes);

// La cartella di destinazione. Un blocco vale solo se si rilegge e si autentica: un disco si rovina senza dirlo.
export async function folderTarget(io,{header,master}){
 const seal=await openSeal(header,master),good=new Set();
 // Un blocco o una versione che il disco non restituisce si riscrive. Intestazione e puntatore no: lì ci si ferma.
 const read=path=>io.read(path).catch(e=>{if(e.code==='SERVER'&&/^(blocks|revisions)\//.test(path))return null;throw e;});
 return {
  read,empty:io.empty,
  async write(path,bytes){await io.write(path,bytes);if(path.startsWith('blocks/'))good.add(path);},
  async has(path){
   if(good.has(path))return true;
   const found=await read(path);
   if(!found)return false;
   try{await seal.open(BLOCK,path.split('/').at(-1),found);}
   catch(e){if(e.code!=='DAMAGED')throw e;return false;}
   good.add(path);
   return true;
  }
 };
}

// Uno ZIP nuovo: ci si scrive soltanto, e un blocco ripetuto entra una volta.
export function zipTarget(writer){
 const written=new Set();
 return {
  read:async()=>null,empty:async()=>true,
  has:async path=>written.has(path),
  async write(path,bytes){await writer.add(path,bytes);written.add(path);}
 };
}

// I soli file del formato (ADR 0005): il resto di una cartella o di uno ZIP non si guarda.
const FORMAT=/(^|\/)(archive\.json|latest|revisions\/[0-9a-f]{64}|blocks\/[0-9a-f]{2}\/[0-9a-f]{64})$/;

// Ciò che si ripristina: uno ZIP, oppure i file di una cartella. files: [{path, file}].
export async function openSource(files){
 if(files.length===1&&/\.zip$/i.test(files[0].path)){
  try{files=(await zipEntries(files[0].file,{include:()=>true,maxFile:2**32,maxTotal:2**32})).map(e=>({path:e._path,file:e}));}
  catch(e){throw fail('DAMAGED','Il file ZIP non si legge: '+e.message);}
 }
 // Anche dentro una cartella, per esempio uno ZIP estratto.
 const header=files.map(f=>f.path).filter(path=>/(^|\/)archive\.json$/.test(path)).sort((a,b)=>a.length-b.length)[0];
 if(header===undefined)throw fail('MISSING','Qui non c\'è un backup di Sleep Guardian.');
 const prefix=header.slice(0,-'archive.json'.length);
 const held=new Map(files.filter(f=>f.path.startsWith(prefix)).map(f=>[f.path.slice(prefix.length),f.file]).filter(([path])=>FORMAT.test(path)));
 return {
  has:path=>held.has(path),
  names:()=>[...held.keys()].filter(path=>path.startsWith('revisions/')).map(path=>path.slice(10)),
  async read(path){
   if(!held.has(path))return null;
   // Ogni errore di lettura, del disco o dello ZIP, vale come file guasto: ferma solo ciò che lo usa.
   try{return new Uint8Array(await held.get(path).arrayBuffer());}
   catch{throw fail('DAMAGED','Un file del backup non si legge.');}
  }
 };
}

const blockPath=name=>`blocks/${name.slice(0,2)}/${name}`;
const size=files=>[...new Map(files.map(f=>[f.sha256,f.size])).values()].reduce((a,b)=>a+b,0);

// Le versioni di un backup, dalla più recente. Una incompleta o illeggibile si vede ma non si sceglie.
export async function versions(source,master){
 const found=[];
 for(const name of source.names()){
  try{
   const {tables,media,blocks}=await contents(source,master,name);
   const {created,nights,notes}=await summary(source,master,name);
   found.push({name,created,nights,notes:notes.length,size:size([...tables.sources,...media]),originals:size(tables.sources),broken:!blocks.every(block=>source.has(blockPath(block)))});
  }catch(e){
   if(!['MISSING','DAMAGED'].includes(e.code))throw e;
   found.push({name,broken:true});
  }
 }
 return found.sort((a,b)=>(b.created??'')<(a.created??'')?-1:1);
}

// Solo in un archivio vuoto. L'ultimo controllo è nella transazione che rende visibile la versione.
export async function restore(backend,{header,master},source,name,options){
 if((await backend.state()).revision)throw fail('NOT_EMPTY','Su questo dispositivo ci sono già dei dati: il ripristino vale solo per un archivio vuoto.');
 const found=await contents(source,master,name);
 if(!found.blocks.every(block=>source.has(blockPath(block))))throw fail('MISSING','Nel backup manca un file di questa versione: non si ripristina niente.');
 await fill(backend,found,{have:{sources:[],media:[]},media:backend.restore.media,
  adopt:(operation,request)=>backend.restore.adopt(operation,{...request,header,base:null,changes:0,blocks:[]})},0,
  {...options,extra:backend.restore.twice?size(found.tables.sources):0});
}

// Scrive una versione in più nella destinazione. Torna il suo nome, le notti e i file già persi.
export async function createBackup(backend,keys,target,options={}){
 if(!await target.read('archive.json')&&!await target.empty())
  throw fail('OTHER_ARCHIVE','La destinazione non è vuota e non contiene un backup: non viene toccata.');
 const latest=await target.read('latest'),previous=latest&&text(latest).trim();
 const base=/^[0-9a-f]{64}$/.test(previous)?previous:undefined,missing=[];
 const name=await publish(backend,keys,target,base?[base]:[],{...options,base,missing});
 const out=new Set(await backend.excluded());
 return {name,missing,nights:(await backend.catalog()).filter(n=>!out.has(n.key)).length};
}

// Lo spazio che serve al massimo: ogni file una volta, prima della compressione, e le righe.
export async function estimate(backend){
 const sources=await backend.sources(),notes=await backend.annotations();
 const files=new Map([...sources,...notes.flatMap(n=>n.media)].map(f=>[f.sha256,f.size]));
 const rows=[await backend.catalog(),sources,notes,await backend.glasgow(),await backend.polar()];
 return [...files.values()].reduce((sum,size)=>sum+size,0)+rows.reduce((sum,found)=>sum+JSON.stringify(found).length,0);
}
