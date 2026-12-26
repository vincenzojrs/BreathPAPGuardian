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

export function openPortable({dataDir,docker,picker}){
 const place=docker?'nel volume Docker sleep-guardian-data (eliminandolo si perdono)':`sul Mac, nella cartella ${dataDir}`;
 const json=async(method,url,body)=>(await api(method,url,body&&JSON.stringify(body))).json();
 const source=(operation,query)=>`/api/import/${operation}/source?${new URLSearchParams(query)}`;
 const bytes=async(url,query)=>new Uint8Array(await (await api('GET',url+'?'+new URLSearchParams(query))).arrayBuffer());
 // Il caricamento di una versione, della cartella o di un backup.
 const received={
  have:()=>json('GET','/api/folder/have'),
  // Un originale sta sul disco una volta sola: le righe arrivano con adopt.
  save:(operation,[{name,sha256,reader,imported}],data)=>api('PUT',source(operation,{path:sha256,name,sha256,reader,imported}),data),
  media:(sha256,blob)=>api('PUT',`/api/media/${sha256}`,blob),
  adopt:(operation,request)=>json('POST',`/api/import/${operation}/adopt`,request)
 };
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
  folder:{
   info:()=>json('GET','/api/folder'),
   choose:()=>json('POST','/api/folder/choose',{}),
   connect:header=>json('POST','/api/folder/connect',{header}),
   ...received,
   read:(path,candidate)=>bytes('/api/folder/file',{path,...(candidate&&{candidate:1})}),
   write:(path,bytes)=>api('PUT','/api/folder/file?'+new URLSearchParams({path}),bytes),
   list:()=>json('GET','/api/folder/list'),
   parents:found=>json('POST','/api/folder/parents',found),
   aside:names=>json('POST','/api/folder/aside',names),
   published:(base,changes)=>json('POST','/api/folder/published',{base,changes}),
   block:blocked=>json('POST','/api/folder/blocked',{blocked})
  },
  // choose e target solo sul Mac: in Docker la cartella la scrive il browser (ADR 0007).
  backup:{
   ...received,
   info:()=>json('GET','/api/backup'),
   remember:header=>json('POST','/api/backup/header',{header}),
   ...(picker&&!docker&&{choose:()=>json('POST','/api/backup/choose',{}),target:folder=>({
    read:path=>bytes('/api/backup/file',{folder,path}).catch(e=>{if(e.code==='MISSING')return null;throw e;}),
    write:(path,data)=>api('PUT','/api/backup/file?'+new URLSearchParams({folder,path}),data)
   })})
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
