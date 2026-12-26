// SPDX-License-Identifier: GPL-3.0-or-later
// Sensori esterni (ADR 0004): formato con manifest, CSV del logger e CSV semplice, con un solo risultato.
// Gli istanti restituiti sono quelli dell'orologio PAP, in ms.
import {lines} from './csv.js';
import {zoneClock,clockChange,applyChange} from './polar.js';
import {zipEntries} from './zip.js';
import {DTYPES,decode,envelope,excluded} from './regular.js';

export const LIMIT=128*1024**2;
const SHOWN=20,EVENTS=['marcatore','wifi_spento'];
const NUMBER=/^[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?$/,INTEGER=/^-?\d+$/;
const TOO_LARGE=`Una registrazione fa al massimo ${LIMIT/1048576} MB: dividila, togli canali o usa il canale regolare binario.`;
const fail=message=>Object.assign(Error(message),{code:'SENSOR'});
const hex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
const fields=text=>text.split(',').map(f=>f.length>1&&f.startsWith('"')&&f.endsWith('"')?f.slice(1,-1):f);
const isComment=text=>text.startsWith('#');

// {name, size, blob()} per ogni file: scelti a mano o dentro uno ZIP.
async function entriesOf(files){
 let list=[...files];
 if(list.reduce((sum,f)=>sum+f.size,0)>LIMIT)throw fail(TOO_LARGE);
 if(list.length===1&&/\.zip$/i.test(list[0].name))list=await zipEntries(list[0],{include:()=>true,maxEntry:LIMIT});
 const byName=new Map();let size=0;
 for(const file of list){
  if((size+=file.size)>LIMIT)throw fail(TOO_LARGE);
  if(byName.has(file.name))throw fail('File ripetuto: '+file.name);
  byName.set(file.name,{name:file.name,size:file.size,blob:async()=>file instanceof Blob?file:new Blob([await file.arrayBuffer()])});
 }
 return byName;
}
async function manifestOf(entries){
 let manifest;
 try{manifest=JSON.parse((await(await entries.get('manifest.json').blob()).text()).replace(/^\ufeff/,''));}
 catch{throw fail('manifest.json non è JSON valido.');}
 const bad=message=>{throw fail('manifest.json: '+message);};
 if(manifest?.format!=='sleep-guardian-sensor')bad('non è un manifest di Sleep Guardian.');
 if(manifest.version!==1)bad('versione non supportata.');
 if(!/^[A-Za-z0-9._-]{1,100}$/.test(manifest.id??''))bad('id mancante o non valido.');
 if(typeof manifest.time_zone!=='string'||!manifest.time_zone)bad('manca time_zone.');
 if(!INTEGER.test(manifest.applied_shift_ns??'0'))bad('applied_shift_ns non è un intero.');
 const {channels}=manifest;
 if(!Array.isArray(channels)||!channels.length||new Set(channels.map(c=>c?.id)).size!==channels.length||!channels.every(c=>c?.id&&c.name&&typeof c.name==='string'&&typeof c.unit==='string'))bad('ogni canale ha id diverso, name e unit.');
 return manifest;
}

// Intestazione e commenti di un CSV, con le righe di dati. row riceve {number, cells, partial}.
async function table(blob,row,comment){
 let header=null;
 for await(const group of lines(blob))for(const {number,text,partial} of group){
  const line=number===1?text.replace(/^\ufeff/,''):text;
  if(!line)continue;
  if(isComment(line)){comment?.(line.slice(1).trim().split(',').map(s=>s.trim()),line,number,partial);continue;}
  if(!header){
   header=fields(line).map(s=>s.trim());
   if(header.length<2)throw fail(/[;\t]/.test(line)?'Le colonne si separano con la virgola, i decimali col punto.':'Servono almeno due colonne separate da virgola.');
   if(new Set(header).size!==header.length)throw fail('Ci sono due colonne con lo stesso nome.');
   continue;
  }
  // Un byte guasto perde la sua riga, non il file.
  row({number,cells:line.includes('\ufffd')?[]:fields(line),partial},header);
 }
 if(!header)throw fail('Il file non ha intestazione.');
 return header;
}

// Un canale in costruzione: campioni e problemi.
const channel=info=>({...info,values:[],quality:[],problems:[],problemCount:0});
function problem(c,line,message,file){
 if(c.problemCount++<SHOWN)c.problems.push({line,message,...(file&&{file})});
}
// Oltre il 2100 un istante è un errore di scrittura.
const inRange=ms=>Math.abs(ms)<4.1e12;
function push(c,text,flag,line){
 flag=flag?.trim();
 if(flag&&flag!=='0'&&flag!=='1'){problem(c,line,'la qualità è 0 oppure 1');flag='0';}
 let value=NaN;
 if(text!==''){
  if(NUMBER.test(text))value=Number(text);
  if(!Number.isFinite(value)){value=NaN;problem(c,line,'il valore non è un numero');}
 }
 c.values.push(value);c.quality.push(flag==='0'?0:1);
}
// Riepilogo di più vettori. Un campione che raggiunge un limite dichiarato non ci entra, e in quality resta segnato.
function summarize(arrays,range,quality){
 const summary={count:0,excluded:0,absent:0,min:null,max:null,mean:null};
 let sum=0;
 for(const values of arrays)for(let i=0;i<values.length;i++){
  const v=values[i];
  if(!Number.isFinite(v)){summary.absent++;continue;}
  if(quality&&excluded(v,range))quality[i]=0;
  if(quality?!quality[i]:excluded(v,range)){summary.excluded++;continue;}
  summary.count++;sum+=v;
  if(summary.min===null||v<summary.min)summary.min=v;
  if(summary.max===null||v>summary.max)summary.max=v;
 }
 if(summary.count)summary.mean=sum/summary.count;
 return summary;
}
const unreadable=summary=>summary.count+summary.excluded?undefined:'Nessun valore leggibile.';
// Valori in Float64Array, riepilogo ed eventuale errore del canale.
function finish(c,times,breaks){
 const values=Float64Array.from(c.values),quality=Uint8Array.from(c.quality),summary=summarize([values],c.range,quality);
 const error=c.error??unreadable(summary);
 return {...c,times,breaks,values,quality,summary,...(error&&{error})};
}
// Oltre il periodo più il margine la linea si interrompe.
const limitOf=rate=>rate?1000/rate+Math.max(5,500/rate):Infinity;

// Un canale binario: tratti di campioni a frequenza fissa. data: i campioni di ogni file, finché servono al riassunto.
async function regular(entries,spec,c){
 const stop=error=>finish({...c,error},new Float64Array(0),[]);
 const {dtype,rate,files}=spec,whole=n=>Number.isSafeInteger(n)&&n>0;
 if(typeof dtype!=='string'||!Object.hasOwn(DTYPES,dtype))return stop(`dtype è uno tra ${Object.keys(DTYPES).join(', ')}.`);
 if(!whole(rate?.num)||!whole(rate?.den))return stop('rate è una frazione {"num":…,"den":…} di interi positivi.');
 if(!Array.isArray(files)||!files.length)return stop('Manca l\'elenco dei file.');
 c.rate=rate.num/rate.den;
 const size=DTYPES[dtype].BYTES_PER_ELEMENT,pieces=[],data=new Map();
 for(const part of files){
  const path=part?.path;
  if(typeof path!=='string'||/[\/\\]/.test(path)||path==='..'||path==='.')return stop('Il percorso non è valido: serve un nome di file, senza cartelle.');
  const {count,start_unix_ns:stamp}=part;
  if(!whole(count))return stop(path+': count è un intero positivo.');
  if(typeof stamp!=='string'||!INTEGER.test(stamp)||!inRange(Number(BigInt(stamp)/1000000n)))return stop(path+': start_unix_ns è un intero in nanosecondi, scritto come stringa.');
  const ns=BigInt(stamp),start=Number(ns/1000000n)+Number(ns%1000000n)/1e6,before=pieces.at(-1);
  // Il confronto è intero: un tratto non inizia prima dell'ultimo campione del precedente.
  if(before&&(ns-before.ns)*BigInt(rate.num)<BigInt(before.count-1)*BigInt(rate.den)*1000000000n)return stop(path+': i tratti si sovrappongono o non sono in ordine di tempo.');
  if(!entries.has(path))return stop(path+': file mancante.');
  const bytes=await(await entries.get(path).blob()).arrayBuffer();
  if(await hex(bytes)!==part.sha256)return stop(path+': l\'impronta sha256 non corrisponde.');
  if(bytes.byteLength!==count*size)return stop(`${path}: attesi ${count*size} byte, trovati ${bytes.byteLength}.`);
  data.set(path,decode(bytes,dtype));
  pieces.push({file:path,first:0,count,start,ns});
 }
 const summary=summarize(pieces.map(p=>data.get(p.file)),c.range),error=unreadable(summary);
 return {...c,summary,...(error&&{error}),regular:{dtype,pieces:pieces.map(({ns,...p})=>p)},data};
}

// Un canale del manifest: i suoi file, uno dopo l'altro.
async function series(entries,spec,channelName){
 const c=channel({column:spec.id,name:channelName?.name??spec.name,unit:channelName?.unit??spec.unit,rate:spec.rate_hz??null,range:spec.valid_range??null});
 const {rate_hz:hz,valid_range:valid}=spec;
 const badRate=hz!=null&&!(typeof hz==='number'&&hz>0),badRange=valid!=null&&!(Array.isArray(valid)&&valid.length===2&&valid.every(v=>typeof v==='number')&&valid[0]<valid[1]);
 if(badRate)c.rate=null;
 if(badRange)c.range=null;
 const times=[],breaks=[];
 let previous=null,gap=false;
 const stop=error=>finish({...c,error},Float64Array.from(times),breaks);
 if(badRate)return stop('rate_hz è un numero positivo.');
 if(badRange)return stop('valid_range è [minimo, massimo].');
 if(spec.kind==='regular')return regular(entries,spec,c);
 if(spec.kind!=='series')return stop(`Tipo ${spec.kind} non ancora supportato.`);
 if(!Array.isArray(spec.files)||!spec.files.length)return stop('Manca l\'elenco dei file.');
 for(const part of spec.files){
  const path=part?.path;
  if(typeof path!=='string'||/[\/\\]/.test(path)||path==='..'||path==='.')return stop('Il percorso non è valido: serve un nome di file, senza cartelle.');
  if(!entries.has(path))return stop(path+': file mancante.');
  const blob=await entries.get(path).blob();
  if(await hex(await blob.arrayBuffer())!==part.sha256)return stop(path+': l\'impronta sha256 non corrisponde.');
  let rows=0,header;
  try{
   header=await table(blob,({number,cells},names)=>{
    rows++;
    if(cells.length!==names.length){problem(c,number,'numero di colonne errato',path);gap=true;return;}
    const row=Object.fromEntries(names.map((n,i)=>[n,cells[i]])),stamp=row.timestamp_unix_ns;
    if(stamp===undefined)return;
    if(!INTEGER.test(stamp)){problem(c,number,'il tempo non è un intero in nanosecondi',path);gap=true;return;}
    const ns=BigInt(stamp);
    if(previous!==null&&ns<previous){problem(c,number,'il tempo torna indietro',path);gap=true;return;}
    const utc=Number(ns/1000000n)+Number(ns%1000000n)/1e6;
    if(!inRange(utc)){problem(c,number,'il tempo è fuori dall\'intervallo ammesso',path);gap=true;return;}
    previous=ns;
    if(times.length&&gap)breaks.push(times.length);
    gap=false;times.push(utc);
    push(c,row.value??'',row.quality,number);
   });
  }catch(e){if(e.code==='SENSOR')return stop(`${path}: ${e.message}`);throw e;}
  if(!header.includes('timestamp_unix_ns')||!header.includes('value')||header.some(h=>!['timestamp_unix_ns','value','quality'].includes(h)))return stop(path+': colonne attese timestamp_unix_ns,value e, facoltativa, quality.');
  if(rows!==part.rows)return stop(`${path}: attese ${part.rows} righe, trovate ${rows}.`);
 }
 return finish(c,Float64Array.from(times),breaks);
}

async function manifestEvents(entries,spec){
 if(!spec)return {events:[],warnings:[]};
 const events=[],warnings=[],path=spec.path;
 if(typeof path!=='string'||/[\/\\]/.test(path)||!entries.has(path))return {events,warnings:['Il file degli eventi manca o ha un percorso non valido.']};
 const blob=await entries.get(path).blob();
 if(await hex(await blob.arrayBuffer())!==spec.sha256)return {events,warnings:['Eventi non letti: l\'impronta sha256 non corrisponde.']};
 const utc=ns=>{const n=BigInt(ns);return Number(n/1000000n)+Number(n%1000000n)/1e6;};
 let rows=0;
 try{await table(blob,({number,cells},names)=>{
  rows++;
  const row=Object.fromEntries(names.map((n,i)=>[n,cells[i]])),{start_unix_ns:start,end_unix_ns:end='',type,value=''}=row;
  if(cells.length!==names.length||!INTEGER.test(start??'')||end&&!INTEGER.test(end)||!type){if(warnings.length<SHOWN)warnings.push(`Eventi, riga ${number}: illeggibile.`);return;}
  if(![start,end||start].every(n=>inRange(Number(BigInt(n)/1000000n)))){if(warnings.length<SHOWN)warnings.push(`Eventi, riga ${number}: tempo fuori dall'intervallo ammesso.`);return;}
  events.push({type,time:utc(start),value,...(end&&{end:utc(end)})});
 });}
 catch(e){return {events,warnings:['Eventi non letti: '+e.message]};}
 if(rows!==spec.rows)warnings.push(`Eventi: attese ${spec.rows} righe, trovate ${rows}.`);
 return {events,warnings};
}

async function manifestRecord(entries,options){
 const manifest=await manifestOf(entries),zone=options.zone||manifest.time_zone;
 const chosen=options.channels?new Map(options.channels.map(c=>[c.column,c])):null,channels=[];
 for(const spec of manifest.channels)channels.push(await series(entries,spec,chosen?.get(spec.id)));
 const {events,warnings}=await manifestEvents(entries,manifest.events),offsetNs=manifest.applied_shift_ns??'0';
 const cited=[...manifest.channels.flatMap(c=>Array.isArray(c.files)?c.files.map(f=>f?.path):[]),manifest.events?.path];
 return {kind:'manifest',cited,identity:['manifest',manifest.id],zone,channels,events,warnings,shift:{applied:BigInt(offsetNs)!==0n,offsetNs},
  source:{name:manifest.source?.name??'Sensore',version:manifest.source?.version??''},anchor:{kind:'absolute'},needsStart:false};
}
function clockOf(zone){
 try{const clock=zoneClock(zone);clock(0);return clock;}catch{throw fail('Fuso non valido.');}
}

async function loggerRecord(file,options){
 const blob=await file.blob(),zone=options.zone||'Europe/Rome';
 const comments=[],limits=Object.create(null),marks=[],skipped=[];
 // Le colonne si leggono riga per riga: tenere le righe intere costerebbe gigabyte.
 let columns=null,rate=null,title='',previous=null,gap=false;
 const sample=[],ticks=[],gaps=new Set(),lost=[],shared=channel({});
 const header=await table(blob,({number,cells,partial},names)=>{
  columns??=names.slice(2).map((column,i)=>({column,i:i+2,data:channel({})}));
  if(partial){problem(shared,number,'riga troncata, senza a capo finale');gap=true;return;}
  const n=Number(cells[0]),t=Number(cells[1]);
  if(cells.length!==names.length||!INTEGER.test(cells[0])||!NUMBER.test(cells[1])){problem(shared,number,'numero di colonne errato o tempo illeggibile');gap=true;return;}
  if(previous&&(t<previous.t||n<=previous.n)){problem(shared,number,'il tempo torna indietro');gap=true;return;}
  if(previous&&(gap||n!==previous.n+1))gaps.add(sample.length);
  previous={n,t};gap=false;sample.push(n);ticks.push(t);
  for(const {i,data} of columns)push(data,cells[i].trim(),undefined,number);
 },(parts,line,number,partial)=>{
  if(parts[0]==='evento'){
   const [,type,at='',value='']=parts;
   if(partial||!/^\d+$/.test(at)||type==='ora_mac'&&!INTEGER.test(value))skipped.push(`Riga ${number}: evento incompleto, non usato.`);
   else marks.push({type,at:Number(at),value});
  }else if(!partial){
   comments.push(line);
   if(parts[0]==='frequenza_hz')rate=Number(parts[1])>0?Number(parts[1]):null;
   else if(parts[0]==='minimo_valido'||parts[0]==='massimo_valido')(limits[parts[1]]??={})[parts[0]]=Number(parts[2]);
   else title||=parts.join(', ');
  }
 });
 if(header[0]!=='campione'||header[1]!=='tempo_ms')throw fail('Il file del logger inizia con le colonne campione,tempo_ms.');
 columns??=header.slice(2).map((column,i)=>({column,i:i+2,data:channel({})}));
 // Il primo campione con indice almeno n: la riga dell'evento può precedere i suoi campioni.
 const rowOf=n=>{let a=0,b=sample.length;while(a<b){const m=a+b>>1;if(sample[m]<n)a=m+1;else b=m;}return a<sample.length?a:null;};
 marks.sort((a,b)=>a.at-b.at);
 const anchors=marks.filter(m=>m.type==='ora_mac'&&inRange(Number(m.value))).map(m=>({...m,row:rowOf(m.at)})).filter(m=>m.row!==null);
 const first=anchors[0];
 const manual=!first,start=options.start;
 const hz=options.rate===undefined?rate:options.rate;
 // Se il campione di ora_mac è perso, quelli mancanti fino al successivo valgono tempo: si contano con la frequenza.
 const missedMs=m=>hz?(sample[m.row]-m.at)*1000/hz:0;
 const originOf=m=>Number(m.value)-ticks[m.row]+missedMs(m);
 // Istante UTC (o, senza ora_mac, sull'orologio PAP) dello zero di tempo_ms.
 const origin=first?originOf(first):(start??0)-ticks[0];
 const times=Float64Array.from(ticks,t=>origin+t);
 for(const m of marks.filter(m=>m.type==='persi')){
  const i=rowOf(m.at);if(i)gaps.add(i);
  lost.push(`Il logger segnala campioni persi (${m.value}) al campione ${m.at}.`);
 }
 if(first&&sample[first.row]!==first.at)lost.push(`L'ora del logger è riferita al campione ${first.at}, che manca: `+(hz?`l'ora è stata corretta di ${(missedMs(first)/1000).toLocaleString('it')} s contando i campioni persi.`:'vale il successivo, quindi l\'inizio può risultare anticipato.'));
 const breaks=[...gaps].sort((a,b)=>a-b);
 const events=marks.filter(m=>EVENTS.includes(m.type)).map(m=>({type:m.type,row:rowOf(m.at),value:m.value})).filter(m=>m.row!==null).map(({type,row,value})=>({type,time:times[row],value}));
 const chosen=options.channels?new Map(options.channels.map(c=>[c.column,c])):null;
 const channels=columns.filter(c=>!chosen||chosen.has(c.column)).map(({column,data})=>{
  const set=chosen?.get(column),lim=limits[column],range=lim?[lim.minimo_valido??-Infinity,lim.massimo_valido??Infinity]:null;
  const c=channel({column,name:set?.name??(columns.length===1&&title||column),unit:set?.unit??column,rate:hz,range});
  Object.assign(c,{values:data.values,quality:data.quality,problems:[...shared.problems,...data.problems].sort((a,b)=>a.line-b.line).slice(0,SHOWN),problemCount:shared.problemCount+data.problemCount});
  return finish(c,times,breaks);
 });
 const deviationMs=anchors.length>1?originOf(anchors.at(-1))-origin:null;
 return {kind:'logger',identity:first?['logger',comments,header,first.value]:null,zone,channels,events,warnings:[...lost,...skipped.slice(0,SHOWN)],shift:{applied:false,offsetNs:'0'},
  source:{name:title||file.name,version:''},anchor:{kind:manual?'manual':'event',...(deviationMs!==null&&{deviationMs})},needsStart:manual&&start===undefined};
}

const UNITS={ns:1e-6,ms:1,s:1000,'rel-ms':1,'rel-s':1000};
function timeUnit(name,value){
 const n=Math.abs(Number(value));
 if(n>1e17)return 'ns';
 if(n>1e11)return 'ms';
 if(n>1e8)return 's';
 return /ms/i.test(name)?'rel-ms':'rel-s';
}
async function plainDefaults(file){
 let first=null;
 const header=await table(await file.blob(),({cells})=>{first??=cells;});
 const column=header.find(h=>/time|tempo|timestamp|secondi|millis/i.test(h))??header[0];
 const values=header.filter(h=>h!==column&&h!=='quality');
 const stem=file.name.replace(/\.[^.]*$/,'');
 return {columns:header,defaults:{rate:null,time:{column,unit:timeUnit(column,first?.[header.indexOf(column)]??0)},channels:values.map(h=>({column:h,name:h==='value'?stem:h,unit:''}))}};
}
async function plainRecord(file,options){
 const {columns,defaults}=await plainDefaults(file),zone=options.zone||'Europe/Rome';
 const time=options.time??defaults.time,rate=options.rate??null,relative=time.unit.startsWith('rel-'),manual=relative;
 const stem=file.name.replace(/\.[^.]*$/,'');
 const chosen=options.channels??columns.filter(h=>h!==time.column&&h!=='quality').map(h=>({column:h,name:h==='value'?stem:h,unit:''})),channels=chosen.map(c=>channel({...c,rate,range:null}));
 const times=[],breaks=[],shared=channel({});
 let previous=null,gap=false,first=null,indices,cut=false;
 await table(await file.blob(),({number,cells,partial},header)=>{
  cut||=!!partial;
  indices??={time:header.indexOf(time.column),quality:header.indexOf('quality'),values:chosen.map(c=>header.indexOf(c.column))};
  if(indices.time<0||indices.values.includes(-1))throw fail('La colonna scelta non c\'è nel file.');
  if(cells.length!==header.length){problem(shared,number,'numero di colonne errato');gap=true;return;}
  const text=cells[indices.time].trim();
  if(!(time.unit==='ns'?INTEGER:NUMBER).test(text)){problem(shared,number,'il tempo non è un numero');gap=true;return;}
  const stamp=time.unit==='ns'?BigInt(text):Number(text);
  if(previous!==null&&stamp<previous){problem(shared,number,'il tempo torna indietro');gap=true;return;}
  const ms=time.unit==='ns'?Number(stamp/1000000n)+Number(stamp%1000000n)/1e6:stamp*UNITS[time.unit];
  if(!inRange(ms)){problem(shared,number,'il tempo è fuori dall\'intervallo ammesso');gap=true;return;}
  previous=stamp;
  first??=ms;
  if(times.length&&gap)breaks.push(times.length);
  gap=false;times.push(relative?(options.start??0)+ms-first:ms);
  channels.forEach((c,i)=>push(c,cells[indices.values[i]].trim(),indices.quality<0?undefined:cells[indices.quality],number));
 });
 const all=Float64Array.from(times);
 // columns e time: ciò che l'anteprima lascia scegliere.
 return {kind:'plain',identity:null,zone,columns,time,events:[],warnings:cut?['L\'ultima riga non ha l\'a capo finale: controlla che il file non sia troncato.']:[],shift:{applied:false,offsetNs:'0'},source:{name:file.name,version:''},
  anchor:{kind:manual?'manual':'absolute'},needsStart:manual&&options.start===undefined,
  channels:channels.map(c=>{c.problems.unshift(...shared.problems);c.problemCount+=shared.problemCount;return finish(c,all,breaks);})};
}

// Dagli istanti UTC all'orologio del ventilatore. Un'ora scritta a mano è già la sua.
// Il cambio d'ora si decide sulla registrazione intera; qui anche le interruzioni della linea oltre il periodo.
const usableOf=channels=>channels.filter(c=>!c.error&&(c.regular||c.times.length));
const lastOf=(piece,rate)=>piece.start+(piece.count-1)*1000/rate;
const firstTime=c=>c.regular?c.regular.pieces[0].start:c.times[0];
const lastTime=c=>c.regular?lastOf(c.regular.pieces.at(-1),c.rate):c.times.at(-1);
const REPEATED='L\'ora si è ripetuta sull\'orologio del ventilatore: dividi la registrazione al cambio d\'ora.';
// I tratti sull'orologio del ventilatore. Seguendo il cambio d'ora, quello che lo attraversa si divide sul campione.
function wallPieces(c,clock,at){
 const out=[];
 for(const p of c.regular.pieces){
  const k=at===undefined?0:Math.ceil((at-p.start)*c.rate/1000);
  for(const [first,count] of k>0&&k<p.count?[[0,k],[k,p.count-k]]:[[0,p.count]]){
   const piece={file:p.file,first,count,start:clock(p.start+first*1000/c.rate)},before=out.at(-1);
   if(before){
    const gap=piece.start-lastOf(before,c.rate);
    // I decimali di millisecondo si arrotondano: un tratto sull'ultimo campione non torna indietro.
    if(gap<-.01)throw fail(REPEATED);
    if(gap<=limitOf(c.rate))piece.joined=true;
   }
   out.push(piece);
  }
 }
 c.regular.pieces=out;
 c.envelopes=out.map(p=>envelope(c.data.get(p.file).subarray(p.first,p.first+p.count),c.range));
}
function toWall(record,choice){
 const usable=usableOf(record.channels),manual=record.anchor.kind==='manual';
 let clock=t=>t,change=null,zone=record.zone;
 if(!manual&&usable.length){
  clockOf(zone);
  const applied=applyChange(clockChange(Math.min(...usable.map(firstTime)),Math.max(...usable.map(lastTime)),zone),zone,choice);
  ({zone,change}=applied);clock=clockOf(applied.shown);
 }else if(!manual)clockOf(zone);
 // Canali con gli stessi tempi continuano a condividerli.
 const done=new Map();
 for(const c of usable){
  if(c.regular){wallPieces(c,clock,change?.choice==='follow'?change.at:undefined);delete c.data;continue;}
  if(!done.has(c.times)){
   const times=c.times.map(clock),breaks=new Set(c.breaks),limit=limitOf(c.rate);
   for(let i=1;i<times.length;i++){
    if(times[i]<times[i-1])throw fail(REPEATED);
    if(times[i]-times[i-1]>limit)breaks.add(i);
   }
   done.set(c.times,{times,breaks:[...breaks].sort((a,b)=>a-b)});
  }
  Object.assign(c,done.get(c.times));
 }
 for(const e of record.events){e.time=clock(e.time);if(e.end!==undefined)e.end=clock(e.end);}
 record.zone=zone;record.change=change;
}

async function recognize(files){
 const entries=await entriesOf(files);
 if(entries.has('manifest.json'))return {kind:'manifest',entries};
 const csv=[...entries.values()].filter(f=>/\.csv$/i.test(f.name));
 if(csv.length!==1)throw fail('Scegli un solo CSV, oppure una registrazione con manifest.json.');
 const [file]=csv;
 let header=null;
 for await(const group of lines(await file.blob())){
  header=group.map(l=>l.text.replace(/^\ufeff/,'')).find(t=>t&&!isComment(t));
  if(header!==undefined&&header!==null)break;
 }
 return {kind:fields(header??'').slice(0,2).join()==='campione,tempo_ms'?'logger':'plain',entries,file};
}

// Le interruzioni che durano: oltre la soglia, contate una volta anche se più canali le condividono. Le prime 20.
function pausesOf(channels){
 const found=new Map(),add=(start,end)=>found.set(start+'/'+end,{start,end});
 for(const c of usableOf(channels)){
  if(c.regular)c.regular.pieces.forEach((p,i,all)=>{if(i&&!p.joined)add(lastOf(all[i-1],c.rate),p.start);});
  else for(const i of c.breaks)if(c.times[i]-c.times[i-1]>limitOf(c.rate))add(c.times[i-1],c.times[i]);
 }
 const list=[...found.values()].sort((a,b)=>a.start-b.start);
 return {count:list.length,list:list.slice(0,SHOWN)};
}

// -> {kind, id, zone, start, end, shift, source, anchor, needsStart, change, channels, events, warnings, files}
export async function readSensor(files,options={},signal){
 const {kind,entries,file}=await recognize(files);
 const record=kind==='manifest'?await manifestRecord(entries,options):await(kind==='logger'?loggerRecord:plainRecord)(file,options);
 signal?.throwIfAborted();
 toWall(record,options.clock);
 // Orari e cambio d'ora vengono da tutti i canali: toglierne uno non li sposta.
 const usable=usableOf(record.channels);
 const start=usable.length?Math.min(...usable.map(firstTime)):null,end=usable.length?Math.max(...usable.map(lastTime)):null;
 if(options.channels){const chosen=new Set(options.channels.map(c=>c.column));record.channels=record.channels.filter(c=>chosen.has(c.column));}
 record.pauses=pausesOf(record.channels);
 // Un canale regolare rifiutato non lascia campioni in giro.
 for(const c of record.channels)delete c.data;
 // Due canali con lo stesso nome nella stessa unità si distinguono.
 const seen=new Map();
 for(const c of record.channels){
  const key=c.unit+':'+c.name,n=(seen.get(key)??0)+1;seen.set(key,n);
  if(n>1)c.name+=' '+n;
 }
 // Gli originali del manifest sono i file che cita, qualunque nome abbiano.
 const names=kind==='manifest'?[...new Set(['manifest.json',...record.cited])].filter(n=>entries.has(n)).sort():[file.name];
 delete record.cited;
 const originals=await Promise.all(names.map(async name=>({name,blob:await entries.get(name).blob()})));
 const identity=record.identity??['file',await hex(await originals[0].blob.arrayBuffer())];
 const id=await hex(new TextEncoder().encode(JSON.stringify(identity)));
 delete record.identity;
 return {...record,id,start,end,files:originals};
}

// Indice binario: tempi una volta per gruppo, valori nel tipo più piccolo che li conserva identici.
// Di un canale regolare ci sono solo i riassunti: i campioni stanno nell'originale.
// [uint32 lunghezza][JSON][riempimento a 8][vettori, allineati a 8]
export function packIndex(channels){
 const seen=[],groups=[],parts=[];let at=0;
 const put=array=>{const where=at;parts.push({where,array});at+=Math.ceil(array.byteLength/8)*8;return where;};
 const listed=channels.map(c=>{
  if(c.regular)return {envelopes:c.envelopes.map(e=>({at:put(e),n:e.length}))};
  let group=seen.indexOf(c.times);
  if(group<0){group=seen.push(c.times)-1;groups.push({n:c.times.length,at:put(c.times),breaks:c.breaks});}
  const small=c.values.every(v=>Number.isInteger(v)&&v>=-32768&&v<=32767&&!Object.is(v,-0));
  return {group,type:small?'i16':'f64',values:put(small?Int16Array.from(c.values):c.values),quality:put(c.quality)};
 });
 const json=new TextEncoder().encode(JSON.stringify({groups,channels:listed})),base=Math.ceil((4+json.length)/8)*8,out=new Uint8Array(base+at);
 new DataView(out.buffer).setUint32(0,json.length,true);out.set(json,4);
 for(const {where,array} of parts)out.set(new Uint8Array(array.buffer,array.byteOffset,array.byteLength),base+where);
 return out;
}
export function unpackIndex(bytes){
 const buffer=bytes.buffer??bytes,offset=bytes.byteOffset??0;
 const length=new DataView(buffer,offset).getUint32(0,true),base=Math.ceil((4+length)/8)*8;
 const {groups,channels}=JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,offset+4,length)));
 // Copia allineata: il blocco può arrivare in mezzo a un buffer più grande.
 const data=buffer.slice(offset+base);
 const times=groups.map(g=>({times:new Float64Array(data,g.at,g.n),breaks:g.breaks}));
 return channels.map(({group,type,values,quality,envelopes})=>{
  if(envelopes)return {envelopes:envelopes.map(({at,n})=>new Float64Array(data,at,n))};
  const {n}=groups[group];
  return {...times[group],values:new(type==='i16'?Int16Array:Float64Array)(data,values,n),quality:new Uint8Array(data,quality,n)};
 });
}
