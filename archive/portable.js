// SPDX-License-Identifier: GPL-3.0-or-later
// Archivio portatile: originali e catalogo li conserva il server locale (local/server.py).
import {createArchive,fail} from './archive.js';

export const headers={'X-Sleep-Guardian':'1'};

async function api(method,url,body){
 const response=await fetch(url,{method,body,headers}).catch(()=>{throw fail('SERVER_GONE','Il server di Sleep Guardian non risponde: controlla che sia avviato.');});
 if(response.ok)return response;
 const {code='SERVER',message='Errore del server ('+response.status+').'}=await response.json().catch(()=>({}));
 throw fail(code,message);
}

export function openPortable({dataDir,docker}){
 const place=docker?'nel volume Docker sleep-guardian-data (eliminandolo si perdono)':`sul Mac, nella cartella ${dataDir}`;
 const json=async(method,url,body)=>(await api(method,url,body&&JSON.stringify(body))).json();
 const source=(operation,query)=>`/api/import/${operation}/source?${new URLSearchParams(query)}`;
 // La revisione da cui parte la scrittura: il server rifiuta se l'archivio è andato avanti.
 let expected=0;
 return createArchive({
  lock:'sleep-guardian:portable:import',
  where:`I dati restano ${place}, non cifrati: conserva la scheda SD.`,
  persist:async()=>true,
  close(){},
  catalog:({from,to}={})=>json('GET','/api/catalog?'+new URLSearchParams({...(from&&{from}),...(to&&{to})})),
  async exists(){expected=(await json('GET','/api/status')).revision;return expected>0;},
  begin:async size=>(await json('POST','/api/import',{expected,size})).operation,
  save:(operation,record,bytes)=>api('PUT',source(operation,record),bytes),
  load:async(operation,path)=>(await api('GET',source(operation,{path}))).arrayBuffer(),
  commit:(operation,meta,nights)=>api('POST',`/api/import/${operation}/commit`,JSON.stringify({expected,...meta,nights})),
  discard:operation=>api('DELETE',`/api/import/${operation}`)
 });
}
