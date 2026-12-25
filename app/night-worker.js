// SPDX-License-Identifier: GPL-3.0-or-later
// Rilegge e tiene in memoria le notti aperte, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';

const running=new Map();
let archive=null;
// Un'apertura non riuscita si ritenta alla richiesta dopo.
const ready=()=>archive??=openArchive().catch(e=>{archive=null;throw e;});

onmessage=async({data:{id,method,args,cancel}})=>{
 if(cancel)return running.get(cancel)?.abort();
 const controller=new AbortController();running.set(id,controller);
 try{postMessage({id,result:await (await ready())[method](...args,controller.signal)});}
 catch(e){if(!controller.signal.aborted)postMessage({id,error:e.message});}
 finally{running.delete(id);}
};
