// SPDX-License-Identifier: GPL-3.0-or-later
// Rilegge e tiene in memoria le notti aperte, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';
import {removeEmpty} from '../engine/export.js';

const running=new Map();
let archive=null;
// Un'apertura non riuscita si ritenta alla richiesta dopo.
const ready=()=>archive??=openArchive().catch(e=>{archive=null;throw e;});

// Senza "Salva con nome" il file si prepara in memoria: oltre queste righe non si fa.
const ROWS=2e6;
async function fileSink(handle){
 const file=await handle.createWritable().catch(async e=>{await removeEmpty(handle);throw e;});
 return {write:text=>file.write(text),close:()=>file.close(),abort:async()=>{await file.abort().catch(()=>{});await removeEmpty(handle);}};
}
function blobSink(){
 let rows=0;const parts=[];
 return {parts,close(){},abort(){parts.length=0;},write(text,count){
  if((rows+=count)>ROWS)throw Error('Più di 2 milioni di righe: per questo file usa Chrome o Edge, oppure esporta una finestra.');
  parts.push(new Blob([text]));
 }};
}
// Senza handle la risposta porta il file.
async function exportSignal(archive,id,[key,label,start,end,handle],signal){
 const sink=handle?await fileSink(handle):blobSink();
 const found=await archive.exportSignal(key,label,start,end,sink,progress=>postMessage({id,progress}),signal);
 return handle?found:{...found,blob:new Blob(sink.parts,{type:'text/csv'})};
}

onmessage=async({data:{id,method,args,cancel}})=>{
 if(cancel)return running.get(cancel)?.abort();
 const controller=new AbortController();running.set(id,controller);
 try{
  const open=await ready();
  postMessage({id,result:await (method==='exportSignal'?exportSignal(open,id,args,controller.signal):open[method](...args,controller.signal))});
 }
 catch(e){if(!controller.signal.aborted)postMessage({id,error:e.message});}
 finally{running.delete(id);}
};
