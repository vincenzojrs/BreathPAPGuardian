// SPDX-License-Identifier: GPL-3.0-or-later
// Backup e ripristino lavorano qui, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';
import {loadKey} from '../archive/keys.js';
import {directoryTarget,fileSource} from '../archive/backup.js';

let cancelled=false;
onmessage=async({data:{cancel,action,header,handle,folder,files,name}})=>{
 // Ci si ferma tra un file e l'altro, così chi scrive toglie ciò che ha lasciato a metà.
 if(cancel){cancelled=true;return;}
 const onProgress=progress=>{
  if(cancelled)throw Object.assign(Error('Annullato.'),{code:'STOPPED'});
  postMessage({progress});
 };
 try{
  const {backup}=await openArchive(),master=await loadKey(header.id);
  if(!master)throw Object.assign(Error('Serve la chiave di recupero.'),{code:'LOCKED'});
  const target=handle?directoryTarget(handle):folder&&backup.target(folder),source=files&&fileSource(files);
  const result=await {
   needed:()=>backup.needed(target,{header,master}),
   exportBackup:()=>backup.exportBackup({header,master},target,{onProgress}),
   versions:()=>backup.versions(source,master),
   inspect:()=>backup.inspect(source,master,name),
   restoreBackup:()=>backup.restoreBackup(source,master,name,{onProgress})
  }[action]();
  postMessage({result});
 }catch({code,message}){postMessage({error:{code,message}});}
};
