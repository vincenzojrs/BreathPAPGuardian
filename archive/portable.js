// SPDX-License-Identifier: GPL-3.0-or-later
// Archivio portatile: originali e catalogo li conserva il server locale (local/server.py).
import {createArchive,fail} from './archive.js';

export const headers={'X-Sleep-Guardian':'1'};

async function api(method,url,body,signal){
 const response=await fetch(url,{method,body,headers,signal}).catch(()=>{signal?.throwIfAborted();throw fail('SERVER_GONE','Il server di Sleep Guardian non risponde: controlla che sia avviato.');});
 if(response.ok)return response;
 const {code='SERVER',message='Errore del server ('+response.status+').'}=await response.json().catch(()=>({}));
 throw fail(code,message);
}

export function openPortable({dataDir,docker}){
 const place=docker?'nel volume Docker sleep-guardian-data (eliminandolo si perdono)':`sul Mac, nella cartella ${dataDir}`;
 const json=async(method,url,body)=>(await api(method,url,body&&JSON.stringify(body))).json();
 const source=(operation,query)=>`/api/import/${operation}/source?${new URLSearchParams(query)}`;
 return createArchive({
  lock:'sleep-guardian:portable:import',
  where:`I dati restano ${place}, non cifrati: conserva la scheda SD.`,
  persist:async()=>true,
  close(){},
  catalog:({from,to}={})=>json('GET','/api/catalog?'+new URLSearchParams({...(from&&{from}),...(to&&{to})})),
  state:()=>json('GET','/api/status'),
  sources:()=>json('GET','/api/sources'),
  // expected: la revisione da cui parte la scrittura; il server rifiuta se l'archivio è andato avanti.
  // adopt: il caricamento di un'altra versione, ammesso anche con le modifiche bloccate.
  begin:async(size,expected,adopt)=>(await json('POST','/api/import',{expected,size,adopt})).operation,
  keys:async()=>(await json('GET','/api/folder')).header,
  setKeys:header=>json('POST','/api/folder/keys',{header}),
  // La cartella del backup, scelta ogni volta.
  backup:{
   choose:()=>json('POST','/api/backup/choose',{}),
   info:()=>json('GET','/api/backup'),
   read:async path=>{
    try{return new Uint8Array(await (await api('GET','/api/backup/file?'+new URLSearchParams({path}))).arrayBuffer());}
    catch(e){if(e.code==='MISSING')return null;throw e;}
   },
   write:(path,bytes)=>api('PUT','/api/backup/file?'+new URLSearchParams({path}),bytes),
   empty:async()=>(await json('GET','/api/backup')).empty
  },
  restore:{
   media:(sha256,blob)=>api('PUT',`/api/media/${sha256}`,blob),
   adopt:(operation,request)=>json('POST',`/api/import/${operation}/adopt`,request)
  },
  folder:{
   info:()=>json('GET','/api/folder'),
   choose:()=>json('POST','/api/folder/choose',{}),
   connect:header=>json('POST','/api/folder/connect',{header}),
   read:async(path,candidate)=>new Uint8Array(await (await api('GET','/api/folder/file?'+new URLSearchParams({path,...(candidate&&{candidate:1})}))).arrayBuffer()),
   write:(path,bytes)=>api('PUT','/api/folder/file?'+new URLSearchParams({path}),bytes),
   list:()=>json('GET','/api/folder/list'),
   parents:found=>json('POST','/api/folder/parents',found),
   aside:names=>json('POST','/api/folder/aside',names),
   published:(base,changes)=>json('POST','/api/folder/published',{base,changes}),
   block:blocked=>json('POST','/api/folder/blocked',{blocked}),
   have:()=>json('GET','/api/folder/have'),
   media:(sha256,blob)=>api('PUT',`/api/media/${sha256}`,blob),
   adopt:(operation,request)=>json('POST',`/api/import/${operation}/adopt`,request)
  },
  // I giorni del file partono con la conclusione: in un indirizzo lo STR non ci starebbe.
  save:(operation,{path,name,sha256,reader,imported},bytes)=>api('PUT',source(operation,{path,name,sha256,reader,imported}),bytes),
  load:async(operation,path,signal,range)=>(await api('GET',source(operation,{path,...range}),undefined,signal)).arrayBuffer(),
  commit:(operation,meta,nights)=>api('POST',`/api/import/${operation}/commit`,JSON.stringify({...meta,nights})),
  discard:operation=>api('DELETE',`/api/import/${operation}`),
  glasgow:()=>json('GET','/api/glasgow'),
  saveGlasgow:(expected,result)=>api('POST','/api/glasgow',JSON.stringify({expected,result})),
  excluded:()=>json('GET','/api/excluded'),
  saveExcluded:(expected,key,excluded)=>api('POST','/api/excluded',JSON.stringify({expected,key,excluded})),
  annotations:night=>json('GET','/api/annotations'+(night===undefined?'':'?'+new URLSearchParams({night}))),
  // Prima gli allegati, poi la nota che li nomina.
  async saveAnnotation(expected,row,files){
   for(const {sha256,blob} of files)await api('PUT',`/api/media/${sha256}`,blob);
   await api('POST','/api/annotations',JSON.stringify({expected,row}));
  },
  removeAnnotation:(id,expected)=>api('DELETE',`/api/annotations/${id}?expected=${expected}`),
  media:async(sha256,signal)=>(await api('GET',`/api/media/${sha256}`,undefined,signal)).blob(),
  polar:()=>json('GET','/api/polar'),
  savePolar:(expected,row)=>api('POST','/api/polar',JSON.stringify({expected,row}))
 });
}
