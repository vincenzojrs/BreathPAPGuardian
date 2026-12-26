// SPDX-License-Identifier: GPL-3.0-or-later
// Registrazioni dei sensori esterni: anteprima, import, collegamento a una notte e lettura dei canali.
// Stanno nella tabella di Polar con type:'sensor'. Sotto SENSOR/<id>/ ci sono gli originali compressi e l'indice.
// L'originale di un canale regolare è a blocchi: la finestra ne legge solo quelli che tocca.
import {readSensor,packIndex,unpackIndex} from '../engine/sensor.js';
import {hex,through} from '../engine/polar-blocks.js';
import {BIN,BLOCK,DTYPES,packBlocks,readBlock} from '../engine/regular.js';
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
const described=({times,values,quality,breaks,envelopes,...channel})=>channel;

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
  // Canali con gli stessi tempi ne condividono il vettore: lo scarto si somma una volta. Ai tratti regolari, leggendoli.
  if(offset)for(const times of new Set(found.map(c=>c.times)))for(let i=0;i<(times?.length??0);i++)times[i]+=offset;
  // Tutti i vettori sono viste dello stesso blocco.
  cache.set(key,found,bytes.byteLength);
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
 // I campioni di un blocco del file originale.
 async function block(row,file,n,dtype,signal){
  const key=`${row.id}/${file.operation}/${file.name}/${n}`;
  let found=cache.get(key);
  if(!found){
   const {at,length,sha256}=file.blocks[n];
   found=await readBlock(await backend.load(file.operation,`${SENSOR}${row.id}/${file.name}`,signal,{at,length}),sha256,dtype);
   cache.set(key,found,found.byteLength);
  }
  signal?.throwIfAborted();
  return found;
 }
 // Un canale regolare: il riassunto quando in un pixel stanno almeno BIN campioni, altrimenti i campioni dei blocchi toccati.
 async function regularSegments(row,at,start,end,pixels,signal){
  const {rate,range,regular:{dtype,pieces}}=row.channels[at],period=1000/rate,offset=row.offset??0,segments=[];
  const wide=pixels&&(end-start)*rate/1000/pixels>=BIN;
  const envelopes=wide&&(await index(row,signal))[at].envelopes;
  // L'ultimo tratto messo: un tratto prosegue solo quello che lo precede, se c'è.
  let last;
  for(const [i,piece] of pieces.entries()){
   const from=piece.start+offset,joined=piece.joined&&(wide||last===i-1)&&{joined:true};
   if(wide){segments.push({start:from,dt:BIN/rate,bins:envelopes[i],...joined});continue;}
   if(end<from-period||start>from+piece.count*period)continue;
   // Campioni del file, con uno in più per lato.
   const file=row.files.find(f=>f.name===piece.file),stop=piece.first+piece.count;
   const low=piece.first+Math.max(0,Math.floor((start-from)/period)-1),high=piece.first+Math.min(piece.count-1,Math.ceil((end-from)/period)+1);
   last=i;
   for(let n=Math.floor(low/BLOCK),first=true;n*BLOCK<=high;n++,first=false){
    const values=await block(row,file,n,dtype,signal),a=Math.max(n*BLOCK,piece.first),b=Math.min((n+1)*BLOCK,stop);
    segments.push({start:from+(a-piece.first)*period,dt:1/rate,offset,values:values.subarray(a-n*BLOCK,b-n*BLOCK),...(range&&{range}),...(first?joined:{joined:true})});
   }
  }
  return segments;
 }
 // I tratti di un canale in una notte: un taglio interrompe la linea. pixels manca per il cursore.
 async function channel(key,label,start,end,pixels,signal){
  const segments=[];let first=null;
  // Registrazione per registrazione, in ordine di inizio: mescolando i tratti, joined legherebbe due registrazioni.
  for(const row of [...await night(key)].sort((a,b)=>a.start+(a.offset??0)-b.start-(b.offset??0))){
   const at=row.channels.findIndex(c=>labelOf(c)===label);
   if(at<0)continue;
   first??=row.channels[at];
   if(row.channels[at].regular){segments.push(...await regularSegments(row,at,start,end,pixels,signal));continue;}
   const {times,values,quality,breaks}=(await index(row,signal))[at],cuts=[0,...breaks,times.length];
   for(let i=1;i<cuts.length;i++){
    const [a,b]=[cuts[i-1],cuts[i]];
    if(b>a)segments.push({start:times[a],dt:first.rate?1/first.rate:1,offset:row.offset??0,times:times.subarray(a,b),values:values.subarray(a,b),quality:quality.subarray(a,b)});
   }
  }
  if(!first)return {segments:[]};
  const {unit,rate}=first;
  // Il cursore cerca entro un periodo e mezzo; senza frequenza, entro un secondo.
  return {unit,sensor:true,points:!rate,near:rate?1500/rate:1000,segments};
 }

 async function inspect(files,{offset,...options}){
  const record=await readSensor(files,options),{change,shift}=record,zone=change?.zone??record.zone;
  const previous=(await backend.polar()).find(r=>r.id===record.id);
  const base=JSON.stringify([zone,shift.offsetNs,change?.choice??null,record.start,record.time??null]);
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
  const parts=[...record.files,{name:INDEX,blob:new Blob([packIndex(channels)])}],stored=[],binary=new Map();
  for(const {regular} of channels)for(const piece of regular?.pieces??[]){
   if(binary.has(piece.file)&&binary.get(piece.file)!==regular.dtype)throw fail('SENSOR',`${piece.file}: due canali lo leggono con tipi diversi.`);
   binary.set(piece.file,regular.dtype);
  }
  for(const [done,{name,blob}] of parts.entries()){
   await onProgress?.({done,total:parts.length});
   const bytes=await blob.arrayBuffer(),sha256=await hex(bytes);
   const old=(name===INDEX?previous?.index:previous?.files.find(f=>f.name===name)),dtype=binary.get(name);
   // I blocchi dipendono dal tipo: un file salvato intero, o a blocchi di un altro tipo, va rifatto.
   if(old?.sha256===sha256&&old.dtype===dtype){stored.push({file:{...old,size:bytes.byteLength}});continue;}
   let data,blocks;
   if(dtype){
    const packed=await packBlocks(bytes,dtype);
    data=await packed.stored.arrayBuffer();blocks=packed.blocks;
   }else{
    data=await deflate(bytes);
    // L'originale resta solo compresso: prima di salvarlo si controlla che torni identico.
    if(await hex(await inflate(data))!==sha256)throw fail('SENSOR','La compressione non restituisce l\'originale. Niente è stato salvato.');
   }
   stored.push({file:{name,sha256,size:bytes.byteLength,...(blocks&&{blocks,dtype})},data});
  }
  const built=stored.map(s=>s.file);
  const row={type:'sensor',id:record.id,night:chosen.key,hidden:false,kind:record.kind,zone:record.zone,start:record.start,end:record.end,offset:found.offset,base,...(record.change&&{change:record.change}),shift:record.shift,source:record.source,
   anchor:record.anchor,warnings:record.warnings,pauses:record.pauses,events:record.events,channels:channels.map(described),files:built.slice(0,-1),index:built.at(-1)};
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
