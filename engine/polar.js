// SPDX-License-Identifier: GPL-3.0-or-later
// Registrazioni PolarPAP, portato da web/polar.js e web/polar-time.js della v1.
// Gli istanti Polar sono UTC in nanosecondi; quelli PAP sono l'ora dell'orologio del dispositivo.
import {objects} from './csv.js';
import {zipEntries} from './zip.js';

export function parseNs(value){
 if(typeof value!=='string'||! /^-?\d+$/.test(value))throw Error('Invalid nanosecond timestamp');
 return BigInt(value);
}
// Un orologio che non segue l'ora legale: '+02:00'.
const FIXED=/^([+-])(\d\d):(\d\d)$/;
export function localWallMilliseconds(ns, zone){
 const n=parseNs(ns), ms=Number(n/1000000n), fraction=Number(n%1000000n)/1e6;
 if(!Number.isFinite(ms))throw Error('Invalid timestamp');
 const fixed=FIXED.exec(zone);
 if(fixed)return ms+fraction+(fixed[1]==='-'?-60000:60000)*(fixed[2]*60+ +fixed[3]);
 let formatter;
 try{formatter=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});}catch{throw Error('Invalid time zone');}
 const p=Object.fromEntries(formatter.formatToParts(new Date(ms)).map(x=>[x.type,x.value]));
 const wall=Date.UTC(+p.year,+p.month-1,+p.day,+p.hour,+p.minute,+p.second)+((ms%1000)+1000)%1000+fraction;
 return wall;
}
// Il cambio d'ora che cade tra 12 ore prima e la fine, in istanti UTC: l'orologio del ventilatore può averlo seguito o no.
export function clockChange(start,end,zone){
 const clock=zoneClock(zone),offset=minute=>Math.round((clock(minute*60000)-minute*60000)/60000);
 let lo=Math.floor((start-12*3600000)/60000),hi=Math.ceil(end/60000);
 const before=offset(lo),after=offset(hi);
 if(before===after)return null;
 while(hi-lo>1){const mid=Math.floor((lo+hi)/2);if(offset(mid)===before)lo=mid;else hi=mid;}
 const text=m=>(m<0?'-':'+')+[Math.floor(Math.abs(m)/60),Math.abs(m)%60].map(n=>String(n).padStart(2,'0')).join(':');
 return {at:hi*60000,before:text(before),after:text(after)};
}
// choice: 'before' | 'after' (orologio fermo su un'ora) | 'follow' (cambiato durante la notte).
// zone: con che orologio leggere; senza scelta resta il fuso, e l'ora ripetuta si rifiuta come sempre.
// shown: con che orologio mostrare gli orari in anteprima; senza scelta quello di prima, che non salta e non ripete ore.
export function applyChange(change,zone,choice){
 if(!change)return {zone,shown:zone,change:null};
 const chosen=['before','after','follow'].includes(choice)?choice:null,fixed=chosen==='before'||chosen==='after';
 return {zone:fixed?change[chosen]:zone,shown:fixed?change[chosen]:chosen?zone:change.before,change:{zone,...change,choice:chosen}};
}
// Lo scarto già applicato dall'esportatore si legge soltanto: start_unix_ns lo contiene già.
function shiftInfo(session){
 const shifted=session.time_shift_applied===true;
 if(!shifted)return {applied:false,offsetNs:'0',originalStartNs:String(session.start_unix_ns)};
 const offset=parseNs(session.time_shift_offset_ns),source=parseNs(session.time_shift_source_start_unix_ns),target=parseNs(session.time_shift_target_start_unix_ns);
 if(source+offset!==target||parseNs(session.start_unix_ns)!==target)throw Error('Inconsistent shift metadata');
 return {applied:true,offsetNs:offset.toString(),originalStartNs:source.toString()};
}
export function checkSession(session, deviceZone){
 if(!session||session.schema_version!==1)throw Error('Unsupported PolarPAP session schema');
 parseNs(session.start_unix_ns);parseNs(session.end_unix_ns);
 if(parseNs(session.end_unix_ns)<=parseNs(session.start_unix_ns))throw Error('Invalid recording interval');
 const zone=deviceZone||session.time_zone;if(typeof zone!=='string'||!zone)throw Error('PAP time zone missing');
 localWallMilliseconds(session.start_unix_ns,zone);
 return {zone,shift:shiftInfo(session),start:localWallMilliseconds(session.start_unix_ns,zone),end:localWallMilliseconds(session.end_unix_ns,zone)};
}

const SPECS={ecg:['ecg_uv','Polar ECG','µV'],hr:['hr_bpm','Polar heart rate','bpm'],rr:['rr_ms','Polar R–R','ms'],hrv:['rmssd_candidate_ms','Polar RMSSD (candidate)','ms']};
const NOT_MONOTONIC='Polar timeline is not monotonic on the PAP clock; split the recording at the clock change.';
// Da un istante UTC in ms all'orologio del fuso. Lo scarto si calcola una volta al minuto.
export function zoneClock(zone){
 const offsets=new Map();return ms=>{
  const key=Math.floor(ms/60000);
  if(!offsets.has(key))offsets.set(key,localWallMilliseconds((BigInt(key)*60000000000n).toString(),zone)-key*60000);
  return ms+offsets.get(key);
 };
}
function wallClock(zone){
 const clock=zoneClock(zone);return ns=>{
  const integer=parseNs(ns);return clock(Number(integer/1000000n)+Number(integer%1000000n)/1e6);
 };
}
// first e last sono gli istanti del primo e dell'ultimo campione del frammento: {ns, wall}.
async function readFragment(type,blob,zone,signal){
 const [value,label,unit]=SPECS[type],wall=wallClock(zone),channel={label,unit,segments:[],polarType:type},required=type==='hrv'?['window_start_unix_ns','window_end_unix_ns',value,'usable_heuristic']:['timestamp_unix_ns',value];
 let t=[],v=[],quality=[],last=-Infinity,seg=null,prevSegment=null,first=null,lastNs=null;
 function finish(){if(!t.length)return;const values=Float64Array.from(v),part={start:t[0],dt:type==='hrv'?300:type==='ecg'?1/130:1,times:Float64Array.from(t),values,quality:Uint8Array.from(quality),...(type==='hrv'?{ends:Float64Array.from(seg),step:true}:{})};
  if(type==='ecg'){const width=128,extrema=new Float64Array(Math.ceil(values.length/width)*2);for(let group=0;group<extrema.length/2;group++){let lo=Infinity,hi=-Infinity;for(let i=group*width;i<Math.min(values.length,(group+1)*width);i++){const x=values[i];if(Number.isFinite(x)){lo=Math.min(lo,x);hi=Math.max(hi,x);}}extrema[group*2]=lo;extrema[group*2+1]=hi;}part.envelope=extrema;part.envelopeWidth=width;}
  channel.segments.push(part);t=[];v=[];quality=[];seg=null;}
 for await(const r of objects(blob,required)){
  if(signal?.aborted)throw new DOMException('Polar loading cancelled','AbortError');
  const stamp=r[type==='hrv'?'window_start_unix_ns':'timestamp_unix_ns'],time=wall(stamp);const gap=time-last;if(time<last)throw Error(NOT_MONOTONIC);last=time;
  lastNs=BigInt(stamp);first??={ns:lastNs,wall:time};
  const valid=r[value]!==''&&Number.isFinite(Number(r[value]));if(!valid&&type!=='hrv')throw Error('Invalid '+label+' value');
  const current=r.connection_segment||'1';if(prevSegment!==null&&(current!==prevSegment||(type==='ecg'&&gap>50)||(type==='hr'&&gap>5000)||(type==='rr'&&gap>5000)))finish();prevSegment=current;
  t.push(time);v.push(valid?Number(r[value]):NaN);
  // La FC senza contatto con la pelle resta, ma di qualità insufficiente.
  quality.push(type==='hrv'?r.usable_heuristic==='true'?1:0:type==='rr'?r.screen_accepted==='true'?1:0:type==='hr'&&r.sensor_contact==='false'?0:1);
  if(type==='hrv'){if(!seg)seg=[];seg.push(wall(r.window_end_unix_ns));}
  if(t.length>=50000)finish();
 }
 finish();return {channel,first,last:first&&{ns:lastNs,wall:last}};
}
export async function prepare(files,deviceZone,choice){
 let entries=[];for(const file of files){if(/\.zip$/i.test(file.name))entries.push(...await zipEntries(file,{include:p=>/(^|\/)(session\.json|\d{3}_(ecg|hr|rr|hrv|events|clock)\.csv)$/i.test(p),maxEntry:1500*1024**2}));else entries.push(file);}
 const byName=new Map();for(const f of entries){const name=f.name.toLowerCase();if(!/^(session\.json|\d{3}_(ecg|hr|rr|hrv|events|clock)\.csv)$/.test(name))continue;if(byName.has(name))throw Error('Duplicate file name in Polar recording: '+name);byName.set(name,f);}
 if(!byName.has('session.json'))throw Error('PolarPAP session.json not found. Select one complete session folder or ZIP.');
 const session=JSON.parse(await byName.get('session.json').text());
 let info=checkSession(session,deviceZone);
 const utc=ns=>Number(parseNs(ns)/1000000n),from=utc(session.start_unix_ns),to=utc(session.end_unix_ns),{zone,shown,change}=applyChange(clockChange(from,to,info.zone),info.zone,choice);
 // Seguendo il cambio d'autunno un'ora si ripete: lo dice subito, non solo alla lettura dei campioni.
 if(change?.choice==='follow'&&from<change.at&&to>=change.at&&zoneClock(zone)(change.at-60000)>zoneClock(zone)(change.at)-60000)throw Error(NOT_MONOTONIC);
 if(change)info={...checkSession(session,shown),zone,change};
 const blobs={};for(const [name,f] of byName){if(name==='session.json')continue;blobs[name]=f instanceof Blob?f:new Blob([await f.arrayBuffer()],{type:'text/csv'});}
 for(const kind of ['ecg','hr','rr','hrv'])if(!Object.keys(blobs).some(x=>x.endsWith('_'+kind+'.csv')))throw Error('Missing '+kind+' CSV in PolarPAP session.');
 return {session,info,blobs,source:byName.get('session.json') instanceof Blob?byName.get('session.json'):new Blob([await byName.get('session.json').arrayBuffer()])};
}
export async function channels(record,kinds=Object.keys(SPECS),signal){
 const out={};for(const kind of kinds){
  if(!Object.hasOwn(SPECS,kind))throw Error('Unknown Polar stream: '+kind);
  const names=Object.keys(record.blobs).filter(n=>n.endsWith('_'+kind+'.csv')).sort();let merged=null;const spans=[];
  for(const name of names){
   const {channel,first,last}=await readFragment(kind,record.blobs[name],record.zone,signal);
   if(first)spans.push({first,last});
   if(!merged)merged=channel;else merged.segments.push(...channel.segments);
  }
  // Il tempo UTC avanza ma l'orologio PAP torna indietro: ora ripetuta tra due file, in qualunque ordine di nome.
  let latest=null;
  for(const {first,last} of spans.sort((a,b)=>a.first.ns<b.first.ns?-1:1)){
   if(latest&&first.ns>=latest.ns&&first.wall<latest.wall)throw Error(NOT_MONOTONIC);
   if(!latest||last.ns>latest.ns)latest=last;
  }
  if(merged){merged.segments.sort((a,b)=>a.start-b.start);out[kind]=merged;}
 }return out;
}
