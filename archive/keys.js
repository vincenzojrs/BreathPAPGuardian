// SPDX-License-Identifier: GPL-3.0-or-later
// Le chiavi di questo dispositivo, non esportabili. In un database a parte: gli archivi non cambiano.
const result=request=>new Promise((resolve,reject)=>{request.onsuccess=()=>resolve(request.result);request.onerror=()=>reject(request.error);});

async function run(mode,use){
 const opening=indexedDB.open('sleep-guardian-keys',1);
 opening.onupgradeneeded=()=>opening.result.createObjectStore('keys');
 const db=await result(opening);
 try{
  const tx=db.transaction('keys',mode),done=new Promise((resolve,reject)=>{tx.oncomplete=resolve;tx.onabort=()=>reject(tx.error);});
  const found=await result(use(tx.objectStore('keys')));
  await done;
  return found;
 }finally{db.close();}
}
export const saveKey=(id,master)=>run('readwrite',keys=>keys.put(master,id));
export const loadKey=id=>run('readonly',keys=>keys.get(id));
