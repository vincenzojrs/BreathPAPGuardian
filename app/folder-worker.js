// SPDX-License-Identifier: GPL-3.0-or-later
// La cartella sincronizzata lavora qui, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';
import {loadKey} from '../archive/keys.js';

onmessage=async({data:{action,args}})=>{
 try{
  const archive=await openArchive();
  const {header}=await archive.folder.info(),master=header&&await loadKey(header.id);
  if(!master)throw Object.assign(Error('Serve la chiave di recupero.'),{code:'LOCKED'});
  if(action==='load'||action==='resolve')args=[...args,progress=>postMessage({progress})];
  const result=await archive.folder[action](master,...args);
  // Di ciascuna versione da scegliere, cosa contiene.
  if(result?.state==='remote'||result?.state==='diverged'){
   // Di una versione il manifesto può essere arrivato e i suoi file no.
   result.versions=await Promise.all(result.heads.map(name=>archive.folder.describe(master,name).catch(e=>{
    if(!['MISSING','DAMAGED'].includes(e.code))throw e;
    return {name,broken:true};
   })));
   if(result.state==='remote'&&result.versions.some(v=>v.broken))result.state='waiting';
  }
  postMessage({result:result??{}});
 }catch({code,message}){postMessage({error:{code,message}});}
};
