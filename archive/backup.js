// SPDX-License-Identifier: GPL-3.0-or-later
// Il backup indipendente (ADR 0007): la copia cifrata in una destinazione a parte.
// io: {read(percorso) -> byte oppure null, write(percorso, byte), empty()}.
import {publish} from './published.js';
import {openSeal,BLOCK} from './seal.js';
import {fail} from './archive.js';

const text=bytes=>new TextDecoder().decode(bytes);

// La cartella di destinazione. Un blocco vale solo se si rilegge e si autentica: un disco si rovina senza dirlo.
export async function folderTarget(io,{header,master}){
 const seal=await openSeal(header,master),good=new Set();
 return {
  read:io.read,empty:io.empty,
  async write(path,bytes){await io.write(path,bytes);if(path.startsWith('blocks/'))good.add(path);},
  async has(path){
   if(good.has(path))return true;
   const found=await io.read(path);
   if(!found)return false;
   try{await seal.open(BLOCK,path.split('/').at(-1),found);}
   catch(e){if(e.code!=='DAMAGED')throw e;return false;}
   good.add(path);
   return true;
  }
 };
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
