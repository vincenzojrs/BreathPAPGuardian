// SPDX-License-Identifier: GPL-3.0-or-later
// Registrazioni dei sensori esterni: anteprima, import, collegamento a una notte e lettura dei canali.
// Stanno nella tabella di Polar con type:'sensor'. Sotto SENSOR/<id>/ ci sono gli originali compressi e l'indice.
import {readSensor,packIndex,unpackIndex} from '../engine/sensor.js';
import {hex,through} from '../engine/polar-blocks.js';
import {createCache} from './cache.js';
import {visible} from './polar.js';
import {propose,aligned,clockChosen} from './alignment.js';
import {fail} from './archive.js';

export const SENSOR='SENSOR/';
// Il manifest vieta "/": nessun file del produttore può avere questo nome.
const INDEX='.index/index.bin';
const labelOf=c=>`sensor:${c.unit}:${c.name}`;
// Le etichette dei canali presenti in una notte.
export const sensorLabels=list=>[...new Map(list.flatMap(r=>r.channels).map(c=>[labelOf(c),{label:labelOf(c),unit:c.unit}])).values()];
const deflate=bytes=>through(bytes,new CompressionStream('deflate'));
const inflate=bytes=>through(bytes,new DecompressionStream('deflate'));
// Ciò che serve prima di salvare, senza i campioni.
const described=({times,values,quality,breaks,...channel})=>channel;

export function createSensors(backend){
 // A parte da quella delle notti: un indice grande non le espelle.
 const cache=createCache(128*1024*1024);
 let held=null;
 // I canali di una registrazione si chiedono insieme: l'indice si legge una volta sola.
 const loading=new Map();
 const forget=()=>{held=null;};
 const rows=async()=>visible((await backend.polar()).filter(r=>r.type==='sensor'),new Set(await backend.excluded()));
 const night=async key=>(await(held??=rows().catch(e=>{forget();throw e;}))).filter(r=>r.night===key);

 async function read(row,key){
  const offset=row.offset??0,bytes=await inflate(await backend.load(row.index.operation,`${SENSOR}${row.id}/${INDEX}`));
  if(await hex(bytes)!==row.index.sha256)throw Error('Indice del sensore alterato: reimporta la registrazione.');
  const found=unpackIndex(bytes);
  // Canali con gli stessi tempi ne condividono il vettore: lo scarto si somma una volta.
  if(offset)for(const times of new Set(found.map(c=>c.times)))for(let i=0;i<times.length;i++)times[i]+=offset;
  // Tutti i vettori sono viste dello stesso blocco.
  cache.set(key,found,found[0].times.buffer.byteLength);
  return found;
 }
 async function index(row,signal){
  const key=`${row.id}/${row.index.operation}/${row.offset??0}`;
  let found=cache.get(key);
  if(!found){
   if(!loading.has(key))loading.set(key,read(row,key).finally(()=>loading.delete(key)));
   found=await loading.get(key);
  }
  signal?.throwIfAborted();
  return found;
 }
 // I tratti di un canale in una notte: un taglio interrompe la linea.
 async function channel(key,label,signal){
  const segments=[];let first=null;
  for(const row of await night(key)){
   const at=row.channels.findIndex(c=>labelOf(c)===label);
   if(at<0)continue;
   first??=row.channels[at];
   const {times,values,quality,breaks}=(await index(row,signal))[at],cuts=[0,...breaks,times.length];
   for(let i=1;i<cuts.length;i++){
    const [a,b]=[cuts[i-1],cuts[i]];
    if(b>a)segments.push({start:times[a],dt:first.rate?1/first.rate:1,times:times.subarray(a,b),values:values.subarray(a,b),quality:quality.subarray(a,b)});
   }
  }
  if(!first)return {segments:[]};
  const {unit,rate}=first;
  // Il cursore cerca entro un periodo e mezzo; senza frequenza, entro un secondo.
  return {unit,sensor:true,points:!rate,near:rate?1500/rate:1000,segments:segments.sort((a,b)=>a.start-b.start)};
 }

 async function inspect(files,{offset,...options}){
  const record=await readSensor(files,options),{change,shift}=record,zone=change?.zone??record.zone;
  const previous=(await backend.polar()).find(r=>r.id===record.id),manual=record.anchor.kind==='manual';
  const base=JSON.stringify([zone,shift.offsetNs,change?.choice??null,manual?options.start??null:null,record.time??null]);
  const known=!record.needsStart&&record.start!==null;
  const found=await propose(backend,{previous,base,asked:offset,change,start:known?record.start:null,end:known?record.end:null});
  return {record,previous,base,found:{...found,zone}};
 }
 async function preview(files,options={}){
  const {record,found}=await inspect(files,options);
  const {files:_,events,channels,...read}=record;
  // Senza l'ora restano quelle lette, che non si mostrano.
  return {...read,...found,start:found.start??record.start,end:found.end??record.end,events:events.length,channels:channels.map(described)};
 }

 async function add(files,options,onProgress){
  const state=await backend.state(),{record,previous,base,found}=await inspect(files,options),{nights}=found;
  if(record.needsStart)throw fail('SENSOR','Manca l\'ora di inizio: scrivila prima di collegare la registrazione.');
  const channels=record.channels.filter(c=>!c.error);
  if(!channels.length)throw fail('SENSOR','Nessun canale leggibile da salvare.');
  clockChosen(record.change);
  const chosen=nights.find(n=>n.key===options.night);
  if(!chosen)throw fail('NO_OVERLAP',nights.length?`La registrazione non si sovrappone alla notte ${options.night}.`:'Nessuna notte dell\'archivio si sovrappone alla registrazione: non è stata salvata.');

  // Tutto si prepara prima di scrivere: un errore non lascia niente.
  const parts=[...record.files,{name:INDEX,blob:new Blob([packIndex(channels)])}],stored=[];
  for(const [done,{name,blob}] of parts.entries()){
   await onProgress?.({done,total:parts.length});
   const bytes=await blob.arrayBuffer(),sha256=await hex(bytes);
   const old=(name===INDEX?previous?.index:previous?.files.find(f=>f.name===name));
   if(old?.sha256===sha256){stored.push({file:{name,sha256,size:bytes.byteLength,operation:old.operation}});continue;}
   const data=await deflate(bytes);
   // L'originale resta solo compresso: prima di salvarlo si controlla che torni identico.
   if(await hex(await inflate(data))!==sha256)throw fail('SENSOR','La compressione non restituisce l\'originale. Niente è stato salvato.');
   stored.push({file:{name,sha256,size:bytes.byteLength},data});
  }
  const built=stored.map(s=>s.file);
  const row={type:'sensor',id:record.id,night:chosen.key,hidden:false,kind:record.kind,zone:record.zone,start:record.start,end:record.end,offset:found.offset,base,...(record.change&&{change:record.change}),shift:record.shift,source:record.source,
   anchor:record.anchor,warnings:record.warnings,events:record.events,channels:channels.map(described),files:built.slice(0,-1),index:built.at(-1)};
  const fresh=stored.filter(s=>s.data);
  if(!fresh.length){await backend.savePolar(state.revision,row);return row;}

  const operation=await backend.begin(fresh.reduce((sum,s)=>sum+s.data.byteLength,0),state.revision);
  try{
   const sources=[],imported=Date.now();
   for(const [i,{file,data}] of fresh.entries()){
    const source={operation,path:`${SENSOR}${record.id}/${file.name}`,name:file.name,size:data.byteLength,sha256:await hex(data),reader:'sensor-1',imported:imported+i,revision:state.revision+1,keys:[]};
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

 const current=async key=>(await night(key)).map(aligned).sort((a,b)=>a.start-b.start);
 return {night,current,forget,channel,preview,add};
}
