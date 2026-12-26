// SPDX-License-Identifier: GPL-3.0-or-later
// Registrazioni Polar: anteprima, import e collegamento a una notte, lettura dei segnali.
// Gli originali stanno tra le sorgenti, sotto POLAR/; la riga della registrazione ha riepiloghi e indice dell'ECG.
import {prepare,channels} from '../engine/polar.js';
import {packECG,selectBlocks,readECG,hex} from '../engine/polar-blocks.js';
import {fail} from './archive.js';
import {propose,aligned,clockChosen} from './alignment.js';

export const PREFIX='POLAR/';
export const KINDS={ecg:'µV',hr:'bpm',rr:'ms',hrv:'ms'};
const kindOf=name=>name.match(/_(\w+)\.csv$/)?.[1];

const later=(segments,ms)=>ms?segments.map(s=>({...s,start:s.start+ms,times:s.times.map(t=>t+ms),...(s.ends&&{ends:s.ends.map(t=>t+ms)})})):segments;
const bytesOf=channel=>channel.segments.reduce((sum,s)=>sum+s.values.byteLength+s.times.byteLength+s.quality.byteLength+(s.ends?.byteLength??0),0);
// Le etichette dei segnali presenti in una notte.
export const labelsOf=list=>Object.entries(KINDS).filter(([kind])=>list.some(r=>r.files.some(f=>kindOf(f.name)===kind))).map(([kind,unit])=>({label:'polar:'+kind,unit}));

// La tabella delle registrazioni tiene anche quelle dei sensori (type:'sensor').
export const visible=(all,excluded,key)=>all.filter(r=>!r.hidden&&!excluded.has(r.night)&&(!key||r.night===key)).sort((a,b)=>a.start-b.start);
export function createPolar(backend,cache){
 // Una registrazione di una notte esclusa sparisce con lei.
 const rows=async key=>{
  const out=new Set(await backend.excluded());
  return visible(await backend.polar(),out,key).filter(r=>!r.type);
 };
 // Le righe della lettura in corso: il cursore le chiede a ogni movimento. forget dopo una scrittura.
 let held=null;
 const forget=()=>{held=null;};
 const night=async key=>(await(held??=rows().catch(e=>{forget();throw e;}))).filter(r=>r.night===key);

 async function cached(key,read){
  let found=cache.get(key);
  if(!found){found=await read();cache.set(key,found,bytesOf(found));}
  return found;
 }
 // I segmenti di un segnale Polar di una notte attorno a [start,end]. Dell'ECG si leggono solo i blocchi che servono.
 async function channel(key,label,start,end,signal){
  const kind=label.slice('polar:'.length),segments=[];
  for(const row of await night(key))for(const file of row.files){
   if(kindOf(file.name)!==kind)continue;
   // Lo scarto si somma una volta sola, quando i campioni entrano in cache.
   const offset=row.offset??0,move=read=>({segments:later(read.segments,offset).map(s=>({...s,offset}))});
   const load=range=>backend.load(file.operation,`${PREFIX}${row.id}/${file.name}`,signal,range),name=`polar/${row.id}/${file.name}/${file.operation}/${row.zone}/${offset}`;
   if(kind==='ecg'){
    // I blocchi dell'indice hanno i tempi iniziali.
    const index=row.ecg.find(e=>e.name===file.name),range=selectBlocks(index,start-offset,end-offset);
    if(range)segments.push(...(await cached(`${name}/${range}`,async()=>move(await readECG(index,row.zone,range,({at,length})=>load({at,length}),signal)))).segments);
   }else segments.push(...(await cached(name,async()=>move((await channels({blobs:{[file.name]:new Blob([await load()])},zone:row.zone},[kind],signal))[kind]))).segments);
   signal?.throwIfAborted();
  }
  return {unit:KINDS[kind],polarType:kind,segments:segments.sort((a,b)=>a.start-b.start)};
 }

 // Legge l'intestazione della registrazione e trova le notti che sovrappone. Non scrive nulla.
 async function inspect(files,{zone,clock,offset}={}){
  const record=await prepare(files,zone,clock),{info,session}=record,{shift}=info,change=info.change??null;
  const id=await hex(new TextEncoder().encode(JSON.stringify([session.device_id||session.device_name||'',shift.originalStartNs])));
  const previous=(await backend.polar()).find(r=>r.id===id),chosen=change?.zone??info.zone;
  const base=JSON.stringify([chosen,shift.offsetNs,change?.choice??null]);
  const found=await propose(backend,{previous,base,asked:offset,change,start:info.start,end:info.end});
  return {record,id,previous,base,found:{zone:chosen,shift,change,...found}};
 }
 const preview=async(files,options)=>(await inspect(files,options)).found;

 const mean=(channel,count)=>{
  let sum=0,n=0;
  for(const s of channel?.segments??[])for(let i=0;i<s.values.length;i++)if(s.quality[i]&&Number.isFinite(s.values[i])){sum+=s.values[i];n++;}
  return {[count.mean]:n?sum/n:null,[count.count]:n};
 };

 async function add(files,{night,...options},onProgress){
  const state=await backend.state(),{record,found,id,previous,base}=await inspect(files,options),chosen=found.nights.find(n=>n.key===night);
  clockChosen(found.change);
  if(!chosen)throw fail('NO_OVERLAP',found.nights.length?`La registrazione non si sovrappone alla notte ${night}.`:'Nessuna notte dell\'archivio si sovrappone alla registrazione: non è stata salvata.');
  const {session,info,blobs}=record,read=kinds=>channels({blobs:kinds,zone:info.zone},Object.keys(KINDS).filter(k=>Object.keys(kinds).some(n=>kindOf(n)===k)));
  const names=['session.json',...Object.keys(blobs).sort()];

  // Tutto si legge prima di scrivere: un errore non lascia niente.
  const others=Object.fromEntries(Object.entries(blobs).filter(([name])=>kindOf(name)!=='ecg')),summaries=await read(others);
  const ecg=[],edges={},stored=[];
  for(const [done,name] of names.entries()){
   await onProgress?.({done,total:names.length});
   const blob=name==='session.json'?record.source:blobs[name],bytes=await blob.arrayBuffer(),sha256=await hex(bytes);
   const old=previous?.files.find(f=>f.name===name&&f.sha256===sha256);
   let data=bytes;
   if(kindOf(name)==='ecg'){
    const packed=await packECG(blob,info.zone);
    edges[name]=packed.edges;data=await packed.stored.arrayBuffer();
    // Il file è già salvato: restano le sue posizioni, cambiano solo gli orari se cambia il fuso.
    const index=old&&previous.ecg.find(e=>e.name===name);
    ecg.push({name,header:packed.ecg.header,blocks:index?index.blocks.map((b,i)=>({...b,first:packed.ecg.blocks[i].first,last:packed.ecg.blocks[i].last})):packed.ecg.blocks});
   }
   stored.push(old?{file:old}:{file:{name,sha256,size:bytes.byteLength},data});
  }
  // Ordine tra i file ECG: bastano la prima e l'ultima riga di ognuno.
  await read(edges);

  const fresh=stored.filter(s=>s.data);
  const row={id,night,hidden:false,zone:info.zone,start:info.start,end:info.end,offset:found.offset,base,...(info.change&&{change:info.change}),shift:info.shift,session,
   summary:{...mean(summaries.hr,{mean:'meanHR',count:'hrCount'}),...mean(summaries.hrv,{mean:'meanRMSSD',count:'hrvCount'}),overlapSeconds:chosen.overlapSeconds},
   files:stored.map(s=>s.file),ecg};
  if(!fresh.length){await backend.savePolar(state.revision,row);return row;}

  const operation=await backend.begin(fresh.reduce((sum,s)=>sum+s.data.byteLength,0),state.revision);
  try{
   const sources=[],imported=Date.now();
   for(const [i,{file,data}] of fresh.entries()){
    const source={operation,path:`${PREFIX}${id}/${file.name}`,name:file.name,size:data.byteLength,sha256:await hex(data),reader:'polar-1',imported:imported+i,revision:state.revision+1,keys:[]};
    await backend.save(operation,source,data);
    file.operation=operation;sources.push({path:source.path,keys:[]});
   }
   await backend.commit(operation,{expected:state.revision,device:state.device,serial:state.serial,imported,sources,polar:row},[]);
   return row;
  }catch(e){
   await backend.discard(operation).catch(()=>{});
   throw e?.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente nel browser.'):e;
  }
 }

 // Una notte, un valore: la media di tutte le sue registrazioni, pesata sui campioni.
 function nightMean(list,key,value,count){
  let sum=0,n=0;
  for(const {night,summary} of list)if(night===key&&summary[count]){sum+=summary[value]*summary[count];n+=summary[count];}
  return n?sum/n:null;
 }

 async function hide(id){
  const {revision}=await backend.state(),row=(await backend.polar()).find(r=>r.id===id);
  if(row)await backend.savePolar(revision,{...row,hidden:true});
 }

 const current=async key=>(await night(key)).map(aligned).sort((a,b)=>a.start-b.start);
 return {rows,night,current,forget,channel,preview,add,hide,nightMean};
}
