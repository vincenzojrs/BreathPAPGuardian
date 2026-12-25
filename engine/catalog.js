// SPDX-License-Identifier: GPL-3.0-or-later
// Riepiloghi per notte del catalogo: ciò che serve per mostrare i trend senza rileggere i campioni.
import {stats,displayUnit} from './stats.js';
import {nightKey,buildNights} from './nights.js';
const DAY=86400000;
const recordKey=(p,r)=>nightKey(p.start+r*p.recordDuration*1000);
// Come nella v1: solo per questi segnali lo zero può valere "nessuna misura".
const ZEROS=/^(RespRate|TidVol|MinVent)/;
// Come nella v1: senza un file EVE leggibile gli eventi non si sanno, non sono zero.
// Philips: contano solo se gli eventi coprono tutto l'uso e, a differenza della v1, se vengono tutti da sessioni con il riepilogo.
export function eventCounts(night,files){
 const known=night.vendor==='Philips'?night.eventsComplete&&night.events.every(e=>night.sessionSettings.some(s=>s.id===e.sessionId)):night.events.some(e=>/apnea|hypopnea/i.test(e.text))||files.some(f=>f.parsed&&!f.parsed.summary&&/EVE/i.test(f.parsed.name)&&nightKey(f.parsed.start)===night.key);
 if(!known)return null;
 const apnea=night.events.filter(e=>/apnea/i.test(e.text)&&!/hypopnea/i.test(e.text)).length;
 return {apnea,hypopnea:night.events.filter(e=>/hypopnea/i.test(e.text)).length};
}
export function summarizeNight(night,files){
 const channels=Object.fromEntries(Object.entries(night.channels).map(([label,ch])=>
  [label,{unit:displayUnit(ch.unit),all:stats(ch),...(ZEROS.test(label)&&{withoutZeros:stats(ch,true)})}]));
 return {key:night.key,usage:night.usage,intervals:night.intervals,events:eventCounts(night,files),channels};
}
// Giorni terapeutici toccati da un file interpretato. Un giorno in più non fa danni: buildNight torna null.
export function nightKeys(p){
 const keys=new Set();
 if(p.summary){
  const duration=p.signals.find(s=>s.label==='Duration');
  duration?.values.forEach((v,i)=>{if(Number.isFinite(v))keys.add(recordKey(p,Math.floor(i/duration.samplesPerRecord)));});
 }else{
  keys.add(nightKey(p.start));
  const span=(a,b)=>{for(let t=Date.parse(nightKey(a)),end=Date.parse(nightKey(b));t<=end;t+=DAY)keys.add(new Date(t).toISOString().slice(0,10));};
  for(const s of p.signals)span(s.start,s.start+s.values.length*s.dt*1000);
  for(const e of p.events)keys.add(nightKey(e.time));
  // Philips: sessioni e copertura possono finire nella notte dopo.
  for(const s of p.sessions??[])keys.add(nightKey(s.start));
  for(const [a,b] of [...(p.sessions??[]).flatMap(s=>s.intervals),...p.eventCoverage??[]])span(a,b);
 }
 return [...keys].sort();
}
// Dello STR si passano solo i record del giorno.
export function onlyDay(p,key){
 const records=Array.from({length:p.records},(_,r)=>r).filter(r=>recordKey(p,r)===key);
 return records.map(r=>({...p,start:p.start+r*p.recordDuration*1000,records:1,
  signals:p.signals.map(s=>({...s,values:s.values.slice(r*s.samplesPerRecord,(r+1)*s.samplesPerRecord)}))}));
}
// La notte costruita con i soli file che la toccano, nel loro ordine: identica a quella di buildNights su tutti i file.
export function buildNight(key,files){
 const own=files.flatMap(f=>!f.parsed?.summary?[f]:onlyDay(f.parsed,key).map(parsed=>({...f,parsed})));
 return buildNights(own).nights.find(n=>n.key===key)??null;
}
