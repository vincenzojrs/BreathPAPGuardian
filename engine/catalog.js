// SPDX-License-Identifier: GPL-3.0-or-later
// Riepiloghi per notte del catalogo: ciò che serve per mostrare i trend senza rileggere i campioni.
import {stats,displayUnit} from './stats.js';
import {nightKey} from './nights.js';
// Come nella v1: solo per questi segnali lo zero può valere "nessuna misura".
const ZEROS=/^(RespRate|TidVol|MinVent)/;
// Come nella v1: senza un file EVE leggibile gli eventi non si sanno, non sono zero.
function eventCounts(night,files){
 const known=night.events.length||files.some(f=>f.parsed&&!f.parsed.summary&&/EVE/i.test(f.parsed.name)&&nightKey(f.parsed.start)===night.key);
 if(!known)return null;
 const apnea=night.events.filter(e=>/apnea/i.test(e.text)&&!/hypopnea/i.test(e.text)).length;
 return {apnea,hypopnea:night.events.filter(e=>/hypopnea/i.test(e.text)).length};
}
export function summarizeNight(night,files){
 const channels=Object.fromEntries(Object.entries(night.channels).map(([label,ch])=>
  [label,{unit:displayUnit(ch.unit),all:stats(ch),...(ZEROS.test(label)&&{withoutZeros:stats(ch,true)})}]));
 return {key:night.key,usage:night.usage,intervals:night.intervals,events:eventCounts(night,files),channels};
}
