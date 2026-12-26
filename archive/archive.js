// SPDX-License-Identifier: GPL-3.0-or-later
// Logica comune agli archivi: lettura dei trend dal solo catalogo e import degli originali.
// Un backend dice solo dove stanno i dati: catalog, state, sources, begin, save, load, commit, discard, glasgow, saveGlasgow, polar, savePolar, excluded, saveExcluded, annotations, saveAnnotation, removeAnnotation, media.
// Un originale concluso non si cancella più: un file cambiato è una versione in più.
import {csvRows,HEADER} from '../engine/export.js';
import {isSummary} from '../engine/edf.js';
import {buildNights,uncovered,unionIntervals} from '../engine/nights.js';
import {episodes as count,displayUnit} from '../engine/stats.js';
import {nightKeys,onlyDay,buildNight,summarizeNight,eventCounts} from '../engine/catalog.js';
import {signalWindow,sampleAt} from '../engine/window.js';
import {createCache} from './cache.js';
import {createPolar,labelsOf,PREFIX} from './polar.js';
import {createSensors,sensorLabels,SENSOR} from './sensors.js';
import {createAlignment} from './alignment.js';
import {analyzeChannel,heatBins,breathStats,VERSION as GLASGOW} from '../engine/glasgow.js';
import {ignored as hidden,isData,isProperties} from '../engine/philips.js';
import {interpret,identify,readerOf,isPhilips,encrypted} from './reader.js';
import {publish} from './published.js';
import * as synced from './folder.js';
import * as backups from './backup.js';
import {zipWriter} from '../engine/zip.js';

const NO_FLOW=/_(PLD|SAD|EVE|CSL)\.EDF$/;
// Circa cinque notti da 8 ore. Una da 24 ore occupa 38 MB: ci sta sempre.
const CACHE=64*1024*1024;
// Un allegato passa intero in memoria.
export const MEDIA_LIMIT=200*1024*1024;
// Senza SVG e altri XML: aperti da soli eseguono il loro codice con i dati dell'app.
const MEDIA_TYPE=/^(image|audio|video)\/(?!.*(svg|xml))/i;

export const fail=(code,message,errors=[])=>Object.assign(Error(message),{code,errors});
// Percorso logico come nella v1: da DATALOG o SETTINGS in giù, maiuscolo.
function logicalPath(path){
 const parts=path.replaceAll('\\','/').split('/').filter(Boolean),anchor=parts.findIndex(p=>/^(DATALOG|SETTINGS)$/i.test(p));
 return (anchor>=0?parts.slice(anchor).join('/'):parts.at(-1)).toUpperCase();
}

const hash=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');

// Millisecondi di segnale letti e scritti per volta nell'esportazione.
const PIECE=60000;
export function createArchive(backend){
 // Le notti escluse restano nel catalogo e non si vedono: tutte le letture passano di qui.
 const catalog=async filter=>{
  const rows=await backend.catalog(filter),out=new Set(await backend.excluded());
  return rows.filter(n=>!out.has(n.key));
 };
 // Le sorgenti del ventilatore: quelle di Polar e sensori non contano per notti, apparecchio e Glasgow.
 const papSources=async()=>(await backend.sources()).filter(v=>!v.path.startsWith(PREFIX)&&!v.path.startsWith(SENSOR));
 const cache=createCache(CACHE),polar=createPolar({...backend,catalog},cache),sensors=createSensors({...backend,catalog}),alignment=createAlignment({...backend,catalog});
 async function listNights(filter){
  return (await catalog(filter)).map(({key,usage,intervals,channels})=>({key,usage,intervals,channels:Object.keys(channels)}));
 }
 // Righe pronte per movingMean. Un valore assente è null, mai zero.
 async function getTrend(filter,metrics,{excludeZeros=false}={}){
  const nights=await catalog(filter),band=metrics.some(m=>m.startsWith('polar:'))?await polar.rows():[];
  const value=(night,metric)=>{
   if(metric==='usage')return night.usage;
   if(metric==='polar:hr')return polar.nightMean(band,night.key,'meanHR','hrCount');
   if(metric==='polar:rmssd')return polar.nightMean(band,night.key,'meanRMSSD','hrvCount');
   if(metric==='apnea'||metric==='hypopnea')return night.events?.[metric]??null;
   if(!metric.startsWith('mean:'))throw Error('Metrica sconosciuta: '+metric);
   const channel=night.channels[metric.slice(5)];
   return (excludeZeros&&channel?.withoutZeros!==undefined?channel.withoutZeros:channel?.all)?.mean??null;
  };
  const unit=metric=>metric==='usage'?'h':metric==='polar:hr'?'bpm':metric==='polar:rmssd'?'ms':metric.startsWith('mean:')?nights.find(n=>n.channels[metric.slice(5)])?.channels[metric.slice(5)].unit??'':'eventi';
  return {units:Object.fromEntries(metrics.map(m=>[m,unit(m)])),
   rows:nights.map(night=>Object.fromEntries([['key',night.key],...metrics.map(m=>[m,value(night,m)])]))};
 }

 // Le cartelle degli apparecchi Philips: quelle con PROP.TXT o PROP.BIN.
 async function philipsFolders(files){
  const folders=[];
  for(const {path,file} of files){
   if(hidden(path)||!isProperties(path))continue;
   try{folders.push({folder:path.slice(0,path.lastIndexOf('/')+1),ds2:encrypted(path),serial:(await identify(path,await file.arrayBuffer())).SRN});}
   catch(e){throw fail('PHILIPS',`${path}: ${e.message}`);}
  }
  return folders.sort((a,b)=>b.folder.length-a.folder.length);
 }
 async function read(files){
  const errors=[],picked=new Map(),folders=await philipsFolders(files),serials=new Set(folders.map(f=>f.serial)),vendors=new Set();let ignored=0;
  for(const {path,file} of files){
   const base=path.split('/').at(-1),philips=isPhilips(base);
   if(hidden(path)||!philips&&!/\.(edf|tgt)$/i.test(base)){ignored++;continue;}
   vendors.add(philips);
   const device=philips&&folders.find(f=>path.startsWith(f.folder));
   if(philips&&!device)throw fail('PHILIPS','Per i dati Philips scegli la cartella che contiene PROP.TXT o PROP.BIN: dice di quale apparecchio sono.');
   if(isData(base)&&encrypted(base)!==device.ds2)throw fail('PHILIPS',`${path}: il formato Philips non è quello dell'apparecchio indicato in PROP.`);
   // Prima di scartare i percorsi ripetuti: due copie di schede hanno gli stessi nomi.
   if(/\.tgt$/i.test(base)){const {SRN}=await identify(base,await file.arrayBuffer().catch(()=>new ArrayBuffer(0)));if(SRN)serials.add(SRN);}
   // Philips: dalla cartella dell'apparecchio in giù, qualunque sia quella scelta.
   const logical=device?path.slice(device.folder.length).toUpperCase():logicalPath(path);
   if(picked.has(logical))errors.push({path:logical,message:'Percorso ripetuto: vale il primo file.'});
   else picked.set(logical,file);
  }
  if(serials.size>1||vendors.size>1)throw fail('TWO_DEVICES','Ci sono file di due apparecchi diversi: un archivio ne contiene uno solo.',errors);
  return {picked,serials,philips:vendors.has(true),errors,ignored};
 }

 const id=source=>source.operation+'/'+source.path;
 // Versione da cui ogni percorso prende i dati. Lo STR vale giorno per giorno: un giorno sparito dall'ultimo resta dal precedente.
 function current(versions,key){
  const chosen=new Map();
  for(const v of [...versions].sort((a,b)=>a.revision-b.revision))if(!isSummary(v.name)||v.keys.includes(key))chosen.set(v.path,v);
  return [...chosen.values()].filter(v=>v.keys.includes(key)).sort((a,b)=>a.path<b.path?-1:1);
 }
 // Scegliendo solo la cartella di una notte il percorso perde DATALOG: vale il file salvato con lo stesso nome.
 function asStored(picked,stored){
  const base=path=>path.split('/').at(-1),paths=new Set(stored.map(v=>v.path)),saved=new Map([...paths].map(p=>[base(p),p])),result=new Map();
  for(const [path,file] of picked){
   const other=saved.get(base(path));
   // Un percorso salvato si assegna una volta sola: due file della cartella non diventano uno.
   const same=other&&!paths.has(path)&&!picked.has(other)&&!result.has(other)&&(other===base(path)||path===base(path));
   result.set(same?other:path,file);
  }
  return result;
 }
 // Di una versione in più si salva solo ciò che ha un'impronta nuova ed è leggibile.
 async function newFiles(picked,stored,onProgress){
  const latest=new Map();
  for(const v of [...stored].sort((a,b)=>a.revision-b.revision))latest.set(v.path,v);
  const fresh=[],errors=[];let present=0,empty=0,count=0;
  for(const [path,file] of [...picked].sort(([a],[b])=>a<b?-1:1)){
   await onProgress?.({phase:'files',done:count++,total:picked.size});
   try{
    const bytes=await file.arrayBuffer();
    const sha256=await hash(bytes);
    if(latest.get(path)?.sha256===sha256){present++;continue;}
    const source={path,file,sha256,size:bytes.byteLength,keys:[],previous:latest.get(path)};
    if(path.endsWith('.TGT')||isProperties(path))source.tags=await identify(path,bytes);
    else{
     const parsed=await interpret(file.name,bytes);source.keys=nightKeys(parsed);
     // In memoria resta solo lo STR: gli altri si rileggono notte per notte.
     if(parsed.summary)source.parsed=parsed;
    }
    fresh.push(source);
   }catch(e){
    if(e.code==='EDF_NO_DATA')empty++;else errors.push({path,message:e.message});
   }
  }
  return {fresh,present,empty,errors};
 }

 async function store(state,stored,fresh,serial,onProgress){
  const operation=await backend.begin(fresh.reduce((sum,f)=>sum+f.size,0),state.revision);
  try{
   const added=[],imported=Date.now();
   for(const [i,f] of fresh.entries()){
    const source={operation,path:f.path,name:f.file.name,size:f.size,sha256:f.sha256,reader:readerOf(f.file.name),imported:imported+i,revision:state.revision+1,keys:f.keys};
    await backend.save(operation,source,await f.file.arrayBuffer());
    added.push(source);
   }

   const summaries=new Map(fresh.filter(f=>f.parsed).map(f=>[operation+'/'+f.path,f.parsed]));
   const parsedOf=async v=>summaries.get(id(v))??interpret(v.name,await backend.load(v.operation,v.path));
   const day=(parsed,key)=>JSON.stringify(onlyDay(parsed,key).map(p=>p.signals.map(s=>[s.label,Array.from(s.values)])));
   // Notti coinvolte. Lo STR cambia a ogni lettura della scheda: contano solo i giorni con valori diversi.
   const affected=new Set();
   for(const f of fresh){
    if(!f.parsed){for(const key of [...f.keys,...f.previous?.keys??[]])affected.add(key);continue;}
    for(const key of f.keys){
     const old=current(stored.filter(v=>v.path===f.path),key)[0];
     if(old&&!summaries.has(id(old)))summaries.set(id(old),await parsedOf(old));
     if(!old||day(summaries.get(id(old)),key)!==day(f.parsed,key))affected.add(key);
    }
   }

   const before=new Set((await backend.catalog()).map(n=>n.key)),versions=[...stored,...added],nights=[],keys=[...affected].sort();
   for(const [i,key] of keys.entries()){
    await onProgress?.({phase:'nights',done:i,total:keys.length});
    const own=[];
    // Stesso ordine di un import unico: per percorso.
    for(const [n,v] of current(versions,key).entries())own.push({path:v.path,imported:n,parsed:await parsedOf(v)});
    const night=buildNight(key,own);
    // Una notte rimasta senza dati tiene il riepilogo di prima.
    if(night)nights.push(summarizeNight(night,own));
   }
   if(!state.revision&&!nights.length)throw fail('NO_NIGHTS','Nessuna notte leggibile nella cartella scelta.');

   // Cambia Glasgow solo un file che può contenere il flusso: PLD, SAD, EVE, CSL e STR non ne hanno.
   const stale=[...new Set(fresh.filter(f=>!f.parsed&&!NO_FLOW.test(f.path)).flatMap(f=>[...f.keys,...f.previous?.keys??[]]))];
   const {device}=buildNights(fresh.filter(f=>f.tags).map(f=>({path:f.path,imported:0,tags:f.tags})));
   // Letto prima della conclusione: dopo, un errore direbbe fallito un import già salvato.
   const out=new Set(await backend.excluded());
   // L'unico passo che rende visibile ciò che è nuovo.
   await backend.commit(operation,{expected:state.revision,device:device==='PAP'&&state.device||device,serial:serial||state.serial,imported,stale,
    sources:added.map(({path,keys})=>({path,keys}))},nights);
   // Le escluse si aggiornano lo stesso, ma non contano tra le nuove o aggiornate.
   const seen=nights.filter(n=>!out.has(n.key)),updated=seen.filter(n=>before.has(n.key)).length;
   return {added:seen.length-updated,updated,excluded:nights.length-seen.length};
  }catch(e){
   await backend.discard(operation).catch(()=>{});
   throw e?.name==='QuotaExceededError'?fail('NO_SPACE','Spazio insufficiente nel browser.'):e;
  }
 }

 // files: [{path, file}]. Finché l'import non si conclude l'archivio resta com'era.
 function importSources(files,{onProgress}={}){
  return navigator.locks.request(backend.lock,async()=>{
   const state=await backend.state(),{picked,serials,philips,errors,ignored}=await read(files),[serial]=serials;
   const stored=await papSources(),other=picked.size&&stored.some(v=>isPhilips(v.name)!==philips);
   if(other||serial&&state.serial&&serial!==state.serial)throw fail('OTHER_DEVICE','La cartella è di un altro apparecchio: un archivio ne contiene uno solo.');
   // I percorsi Philips sono già gli stessi da qualunque cartella.
   const found=await newFiles(philips?picked:asStored(picked,stored),stored,onProgress);
   errors.push(...found.errors);
   try{
    if(!found.fresh.length&&!state.revision)throw fail('NO_NIGHTS','Nessuna notte leggibile nella cartella scelta.');
    const nights=found.fresh.length?await store(state,stored,found.fresh,serial,onProgress):{added:0,updated:0,excluded:0};
    return {...nights,saved:found.fresh.length,replaced:found.fresh.filter(f=>f.previous).length,present:found.present,ignored,empty:found.empty,errors};
   }catch(e){
    if(e.code==='NO_NIGHTS')e.errors=errors;
    throw e;
   }
  });
 }

 // Di ogni file, l'ultima versione. Lo STR è escluso prima: per lui vale current.
 const latest=versions=>[...new Map([...versions].sort((a,b)=>a.revision-b.revision).map(v=>[v.path,v])).values()].sort((a,b)=>a.path<b.path?-1:1);
 // Gli originali di una notte. Uno che non si legge non ferma gli altri.
 async function originals(key,versions,signal){
  const own=[],missing=[];
  for(const v of versions){
   if(!v.keys.includes(key))continue;
   try{own.push({path:v.path,imported:own.length,parsed:await interpret(v.name,await backend.load(v.operation,v.path,signal))});}
   catch(e){
    // Senza server non risponde nessuna notte: non è un problema di questa.
    if(e.code==='SERVER_GONE')throw e;
    signal?.throwIfAborted();
    missing.push({path:v.path,message:e.message});
   }
   signal?.throwIfAborted();
  }
  return {own,missing};
 }

 // Episodi sopra soglia, dagli originali: nel catalogo non ci sono. onNight riceve {key, values} oppure {key, error}.
 async function episodes(keys,requests,onNight){
  // Flusso, ossimetria ed eventi non servono e il flusso pesa molto. Per gli altri file vale l'ultima versione.
  const useful=(await papSources()).filter(v=>!isSummary(v.name)&&!/_(BRP|SAD|EVE|CSL)\.EDF$/.test(v.path));
  const files=latest(useful);
  for(const key of keys){
   const {own,missing:[lost]}=await originals(key,files),{channels={}}=buildNight(key,own)??{};
   onNight(lost?{key,error:lost.message}:{key,values:requests.map(({channel,threshold})=>count(channels[channel],threshold))});
  }
 }

 // Risultati Glasgow salvati, solo quelli dell'algoritmo di oggi. Nessun originale letto.
 const getGlasgow=async()=>(await backend.glasgow()).filter(r=>r.version===GLASGOW);
 const getRevision=async()=>(await backend.state()).revision;
 const PARTIAL_FLOW='Manca una parte del flusso.';
 const finite=channel=>{let count=0;for(const {values} of channel?.segments??[])for(const v of values)if(Number.isFinite(v))count++;return count;};
 // Calcola e salva le notti con flusso senza risultato, dalla più recente. onNight riceve {key, result} oppure {key, error}.
 async function analyzeGlasgow(onNight){
  const {revision}=await backend.state(),done=new Set((await getGlasgow()).map(r=>r.key));
  const nights=(await catalog()).filter(n=>n.channels['Flow.40ms']&&!done.has(n.key)).reverse();
  if(!nights.length)return;
  const files=latest((await papSources()).filter(v=>!isSummary(v.name)&&!NO_FLOW.test(v.path)));
  for(const {key,channels} of nights){
   const {own,missing:[lost]}=await originals(key,files),channel=buildNight(key,own)?.channels['Flow.40ms'];
   // Un totale su una parte del flusso non si salva. Nel browser un file sparito si riconosce dai campioni in meno.
   if(lost||finite(channel)<(channels['Flow.40ms'].all?.count??0)){await onNight({key,error:lost?.message??PARTIAL_FLOW});continue;}
   const {sessions,...summary}=analyzeChannel(channel),result={key,...summary};
   await backend.saveGlasgow(revision,result);
   await onNight({key,result});
  }
 }

 // Notti aperte, con i campioni. Valgono per la revisione dell'archivio in cui sono state lette.
 let revision=null,files=[],summaries=[];
 async function openNight(key,signal){
  const found=cache.get(key);if(found)return found;
  const from=revision,[entry]=await catalog({from:key,to:key});
  if(!entry)throw fail('NO_NIGHT',`La notte ${key} non è nell'archivio.`);
  const {own,missing}=await originals(key,files,signal),night=buildNight(key,own),channels=night?.channels??{};
  // Asse e uso vengono dal catalogo: un originale perso non li cambia. Il primo segnale è quello che dà gli intervalli, come in buildNights.
  const main=['Flow.40ms','PRS1.Flow','Press.2s'].find(label=>entry.channels[label])??Object.keys(entry.channels)[0];
  const span=s=>[s.start,s.start+s.values.length*s.dt*1000];
  const segments=channels[main]?.segments??[],covered=segments.map(span);
  // Una sessione Philips può non avere mai avuto il flusso: manca solo se all'import i campioni erano di più.
  const lost=segments.reduce((sum,s)=>sum+s.values.length,0)<(entry.channels[main]?.all?.count??0);
  // Nel browser un file sparito non è più in elenco: gli eventi in meno si riconoscono dal conteggio dell'import.
  const counts=night&&eventCounts(night,own),before=entry.events;
  const philips=night?.vendor==='Philips',events=(philips?night.eventCoverage.length||night.events.length:counts)?night.events.map(({time,duration,text})=>({time,duration,text})):null;
  const partialEvents=philips?!!events&&!night.eventsComplete:!!counts&&(missing.some(({path})=>/_EVE\./.test(path))||!!before&&(counts.apnea<before.apnea||counts.hypopnea<before.hypopnea));
  // Una sessione Philips senza il suo .001 non conta nell'uso, ma si deve vedere.
  const known=new Set(night?.sessionSettings.map(s=>s.id));
  const loose=philips?Object.values(channels).flatMap(ch=>ch.segments).filter(s=>!entry.intervals.length||!known.has(s.sessionId)).map(span):[];
  const unsummarized=uncovered(unionIntervals(loose),entry.intervals),shown=unionIntervals([...entry.intervals,...unsummarized]);
  const lostSummary=missing.some(({path})=>/\.[0B]01$/.test(path)),estimated=philips&&!night.hasTherapySummary&&!lostSummary&&!entry.events;
  const opened={channels,sessions:night?.sessionSettings??[],summary:{key,usage:entry.usage,intervals:entry.intervals,origin:shown[0]?.[0]??null,end:shown.at(-1)?.[1]??null,
   events,partialEvents,estimated,unsummarized:estimated||lostSummary?[]:unsummarized,vendor:files.some(v=>isPhilips(v.name))?'Philips':'ResMed',
   // Calcolate all'import, sulla notte intera.
   stats:entry.channels,
   channels:Object.values(channels).map(({label,unit})=>({label,unit:displayUnit(unit)})),missing,gaps:lost?uncovered(entry.intervals,covered):[]}};
  signal?.throwIfAborted();
  // Una lettura iniziata prima di un import non vale più.
  if(from===revision)cache.set(key,opened,Object.values(channels).reduce((sum,ch)=>ch.segments.reduce((n,s)=>n+s.values.byteLength,sum),0));
  return opened;
 }
 // Dopo un import valgono i file nuovi.
 async function renew(signal){
  const now=(await backend.state()).revision;
  if(now!==revision){
   const versions=await papSources();
   signal?.throwIfAborted();
   cache.clear();polar.forget();sensors.forget();breaths=null;files=latest(versions.filter(v=>!isSummary(v.name)));summaries=versions.filter(v=>isSummary(v.name));revision=now;
  }
  signal?.throwIfAborted();
 }
 async function getNight(key,signal){
  await renew(signal);
  // Un originale non letto si ritenta a ogni apertura.
  if(cache.get(key)?.summary.missing.length)cache.delete(key);
  const {summary}=await openNight(key,signal),band=await polar.current(key),external=await sensors.current(key);
  // La revisione dice se ciò che la pagina ha letto prima vale ancora.
  return {...summary,channels:[...summary.channels,...labelsOf(band),...sensorLabels(external)],polar:band,sensors:external,revision};
 }
 // Impostazioni dell'apparecchio: dal giorno dello STR, o dalle sessioni Philips. null se non ci sono.
 async function getSettings(key,signal){
  await renew(signal);
  const {sessions}=await openNight(key,signal);
  if(sessions.length)return {vendor:'Philips',settings:sessions.at(-1).settings,sessions:sessions.map(({id,start,settings,rawSettings})=>({id,start,settings,rawSettings}))};
  // Con più STR vale l'ultimo, come nel catalogo.
  const source=current(summaries,key).at(-1);
  if(!source)return null;
  try{
   const night=buildNight(key,[{path:source.path,imported:0,parsed:await interpret(source.name,await backend.load(source.operation,source.path,signal))}]);
   return {vendor:'ResMed',settings:night.settings,summary:night.summary};
  }catch(e){signal?.throwIfAborted();throw Error(`${source.path}: ${e.message}`);}
 }
 // Il dettaglio per respiro non è salvato: si ricalcola dal flusso della notte aperta e resta solo quello dell'ultima.
 let breaths=null;
 async function breathsOf(key,signal){
  await renew(signal);
  if(breaths?.key===key)return breaths;
  const from=revision,{channels,summary}=await openNight(key,signal),channel=channels['Flow.40ms'];
  if(finite(channel)<(summary.stats['Flow.40ms']?.all?.count??0))return {revision:from,result:{status:'unavailable',reason:PARTIAL_FLOW}};
  const found={key,revision:from,result:analyzeChannel(channel)};
  // Come per la notte: letto prima di un import, non vale per dopo.
  if(from===revision)breaths=found;
  return found;
 }
 // La revisione dice a quale archivio appartiene: un'altra scheda può averlo cambiato a notte aperta.
 const detail=async(key,signal,ok)=>{
  const {result,revision}=await breathsOf(key,signal);
  return {revision,...result.status==='ok'?{status:'ok',...ok(result)}:{status:result.status,reason:result.reason}};
 };
 // Difetti per inspirazione, sulla notte intera.
 const getGlasgowDetail=(key,signal)=>detail(key,signal,result=>({stats:breathStats(result)}));
 // Le colonne del grafico Glasgow in un intervallo.
 const getGlasgowBins=(key,start,end,width,signal)=>detail(key,signal,result=>({bins:heatBins(result,start,end,width)}));
 async function channelOf(key,label,start,end,signal,pixels){
  if(label.startsWith('polar:'))return polar.channel(key,label,start,end,signal);
  if(label.startsWith('sensor:'))return sensors.channel(key,label,start,end,pixels,signal);
  const {channels}=await openNight(key,signal);
  return channels[label]??{segments:[]};
 }
 async function getSignalWindow(key,label,start,end,pixels,signal){
  signal?.throwIfAborted();
  return signalWindow(await channelOf(key,label,start,end,signal,pixels),start,end,pixels);
 }
 // Il CSV di un segnale: a pezzi di un minuto, per non tenerlo intero in memoria. start e end null: il segnale intero.
 // sink: {write(testo, righe), close(), abort()}.
 async function exportSignal(key,label,start,end,sink,onProgress,signal){
  try{
   const night=await getNight(key,signal);
   // Il segnale intero va oltre i dati del ventilatore, se la registrazione continua.
   const spans=[...(night.origin===null?[]:[[night.origin,night.end]]),...[...night.polar,...night.sensors].map(r=>[r.start,r.end])];
   const low=start??Math.min(...spans.map(s=>s[0])),high=end??Math.max(...spans.map(s=>s[1]));
   const name=label.startsWith('sensor:')?label.split(':').slice(2).join(':'):label;
   const range={begin:start??-Infinity,end:end??Infinity,origin:night.origin??low};
   let rows=0;
   await sink.write(HEADER,0);
   for(let a=low,more=true;more;a+=PIECE){
    signal?.throwIfAborted();
    more=a+PIECE<high;
    // Il primo e l'ultimo pezzo del segnale intero non hanno limiti: i metadati possono dichiarare una fine troppo presto.
    const from=a===low?range.begin:a,to=more?a+PIECE:range.end;
    const found=await channelOf(key,label,from,to,signal);
    const {text,count}=csvRows(found,name,{...range,from,to});
    if(count)await sink.write(text,count);
    rows+=count;
    onProgress?.(more?(a+PIECE-low)/(high-low):1);
   }
   signal?.throwIfAborted();
   // Un originale della scheda perso accorcia il file senza farlo fallire: va detto. Si contano i campioni di questo segnale
   // contro quelli dell'import; per sensori e Polar un file illeggibile fa già fallire l'esportazione.
   const expected=night.stats[label]?.all?.count;
   const partial=!!expected&&(await channelOf(key,label,low,high,signal)).segments.reduce((n,s)=>n+s.values.filter(Number.isFinite).length,0)<expected;
   await sink.close();
   return {rows,partial};
  }catch(e){
   await sink.abort();
   throw e;
  }
 }
 async function getSamples(key,labels,time){
  return Promise.all(labels.map(async label=>{
   try{return sampleAt(await channelOf(key,label,time,time),time);}
   catch(e){
    // Un originale di fascia o sensore che non si legge non spegne il cursore degli altri segnali: il suo grafico dice perché.
    if(!/^(polar|sensor):/.test(label)||e.code==='SERVER_GONE')throw e;
    return null;
   }
  }));
 }

 // Una scrittura per volta, come l'import della scheda.
 const writing=run=>navigator.locks.request(backend.lock,run);
 const importPolar=(files,options,{onProgress}={})=>writing(()=>polar.add(files,options,onProgress));
 // Vale anche per i sensori.
 const hidePolar=id=>writing(()=>polar.hide(id));
 const alignRecording=(id,options)=>writing(()=>alignment.align(id,options));
 const importSensor=(files,options,{onProgress}={})=>writing(()=>sensors.add(files,options,onProgress));
 // La copia cifrata di tutto l'archivio; nessuna scrittura intanto.
 const exportArchive=(target,keys,parents,options)=>writing(()=>publish(backend,keys,target,parents,options));
 // La cartella sincronizzata: c'è solo dove il backend la sa scrivere (ADR 0006).
 const folder=backend.folder&&{
  info:backend.folder.info,choose:backend.folder.choose,read:backend.folder.read,
  // Aspetta la pubblicazione in corso: finirebbe nella cartella nuova con la chiave della vecchia.
  connect:header=>writing(()=>backend.folder.connect(header)),
  describe:(master,name)=>synced.describe(backend,master,name),
  ...Object.fromEntries(['status','sync','republish','load','resolve'].map(name=>[name,(...args)=>writing(()=>synced[name](backend,...args))]))
 };
 // Il backup indipendente (ADR 0007). sink: dove scrivere lo ZIP; senza, la cartella scelta con choose.
 const backup={
  header:backend.keys,
  connect:header=>writing(()=>backend.setKeys(header)),
  choose:backend.backup&&(()=>writing(backend.backup.choose)),info:backend.backup?.info,
  estimate:()=>backups.estimate(backend),
  // folder: quella mostrata all'utente. Un'altra scheda può averne scelta un'altra.
  create:(keys,sink,{folder,...options}={})=>writing(async()=>{
   // Anche alla fine: una finestra di scelta rimasta aperta risponde senza il lucchetto.
   const same=async()=>{if(folder&&(await backend.backup.info()).folder!==folder)throw fail('CONFLICT','La cartella del backup è cambiata nel frattempo: ricomincia.');};
   await same();
   if(!sink){
    const found=await backups.createBackup(backend,keys,await backups.folderTarget(backend.backup,keys),options);
    await same();
    return found;
   }
   const writer=zipWriter(sink),found=await backups.createBackup(backend,keys,backups.zipTarget(writer),options);
   await writer.finish();
   return found;
  }),
  versions:(master,source)=>backups.versions(source,master),
  restore:(header,master,source,name,options)=>writing(()=>backups.restore(backend,{header,master},source,name,options))
 };
 const getExcluded=async()=>(await backend.excluded()).sort();
 const excludeNight=key=>writing(async()=>{
  const {revision}=await backend.state();
  // Già esclusa, per esempio da un'altra scheda: non è un errore.
  if((await backend.excluded()).includes(key))return;
  if(!(await catalog({from:key,to:key})).length)throw fail('NO_NIGHT',`La notte ${key} non è nell'archivio.`);
  await backend.saveExcluded(revision,key,true);
 });
 const restoreNight=key=>writing(async()=>{
  const {revision}=await backend.state();
  if((await backend.excluded()).includes(key))await backend.saveExcluded(revision,key,false);
 });

 // Note: hanno una revisione ciascuna e non toccano quella dell'archivio, quindi nemmeno import e calcoli in corso.
 const getAnnotations=async key=>(await backend.excluded()).includes(key)?[]
  :(await backend.annotations(key)).sort((a,b)=>a.start-b.start||(a.id<b.id?-1:1));
 // change: la nota; in media le voci già salvate o i File nuovi. expected 0 per una nota nuova.
 async function saveAnnotation({id,night,start,end,title,text,media},expected){
  if(!(await catalog({from:night,to:night})).length)throw fail('NO_NIGHT',`La notte ${night} non è nell'archivio.`);
  // Il giorno terapeutico va dalle 12 alle 12 successive, sull'orologio dell'apparecchio.
  const noon=Date.parse(night+'T12:00:00Z');
  if(!(start>=noon&&end>=start&&end<=noon+86400000))throw fail('BAD_NOTE','Inizio e fine devono stare nella notte, e la fine non prima dell\'inizio.');
  if(!title.trim()&&!text.trim()&&!media.length)throw fail('BAD_NOTE','La nota è vuota: scrivi un titolo o un testo, o aggiungi un allegato.');
  const files=new Map(),listed=[];
  for(const item of media){
   if(!(item instanceof Blob)){listed.push(item);continue;}
   if(item.size>MEDIA_LIMIT)throw fail('TOO_LARGE',`${item.name}: un allegato arriva al massimo a ${MEDIA_LIMIT/1048576} MB.`);
   if(!MEDIA_TYPE.test(item.type))throw fail('BAD_MEDIA',`${item.name}: si possono allegare solo immagini, audio e video. Gli SVG non sono accettati.`);
   const sha256=await hash(await item.arrayBuffer());
   files.set(sha256,item);
   listed.push({name:item.name,type:item.type,size:item.size,sha256});
  }
  const row={id,night,start,end,title,text,media:listed};
  try{await backend.saveAnnotation(expected,row,[...files].map(([sha256,blob])=>({sha256,blob})));}
  catch(e){
   if(e?.name==='QuotaExceededError')throw fail('NO_SPACE','Spazio insufficiente nel browser.');
   // Un tentativo ripetuto dopo una risposta persa trova la sua stessa nota: è riuscito.
   const stored=e.code==='CONFLICT'&&(await backend.annotations(night)).find(n=>n.id===id);
   if(stored&&JSON.stringify({...stored,revision:undefined})===JSON.stringify(row))return stored;
   throw e;
  }
  return {...row,revision:expected+1};
 }
 const removeAnnotation=(id,expected)=>backend.removeAnnotation(id,expected);
 // L'allegato verificato contro la sua impronta: mai byte diversi da quelli aggiunti.
 async function loadMedia({type,size,sha256},signal){
  const blob=await backend.media(sha256,signal),bytes=blob?.size===size?await blob.arrayBuffer():null;
  if(!bytes||await hash(bytes)!==sha256)throw fail('MEDIA_LOST','L\'allegato non è più disponibile o è rovinato.');
  return new Blob([bytes],{type});
 }

 return {getAnnotations,saveAnnotation,removeAnnotation,loadMedia,previewPolar:polar.preview,importPolar,getPolar:polar.rows,hidePolar,previewAlignment:alignment.preview,alignRecording,previewSensor:sensors.preview,importSensor,getExcluded,excludeNight,restoreNight,listNights,getTrend,getNight,getSettings,getSignalWindow,exportSignal,getSamples,episodes,getGlasgow,getGlasgowDetail,getGlasgowBins,getRevision,analyzeGlasgow,importSources,exportArchive,folder,backup,where:backend.where,persist:backend.persist,close:backend.close};
}
