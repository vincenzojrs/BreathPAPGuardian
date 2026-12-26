// SPDX-License-Identifier: GPL-3.0-or-later
// CSV di un segnale alla risoluzione di origine, un pezzo alla volta.
import {factor,displayUnit} from './stats.js';
import {excluded} from './regular.js';
import {lower} from './window.js';

export const HEADER='time_device,seconds_from_night_start,value,unit,signal,duration_seconds,excluded,offset_seconds\n';
// Ora dell'apparecchio senza fuso, al microsecondo.
const stamp=t=>{const us=Math.round(t*1000);return new Date(Math.floor(us/1000)).toISOString().slice(0,23)+String(us%1000).padStart(3,'0');};
// Un nome che comincia come una formula non deve essere eseguito da un foglio di calcolo.
const quoted=text=>`"${String(text).replace(/^[=+\-@\t\r]/,"'$&").replaceAll('"','""')}"`;

// Righe dei campioni di channel che cadono in [from,to), dentro la richiesta [begin,end).
// Un intervallo sta nel pezzo in cui comincia (tagliato a begin) e finisce al più a end.
export function csvRows(channel,label,{from,to,begin,end,origin}){
 const m=factor(channel.unit),names=`${quoted(displayUnit(channel.unit))},${quoted(label)}`,rows=[];
 for(const s of channel.segments){
  const step=s.dt*1000,offset=(s.offset??0)/1000,interval=s.step||!!s.ends;
  let first,last=s.values.length-1;
  if(s.times){
   first=lower(s.times,from);
   while(s.ends&&first&&s.ends[first-1]>from)first--;
  }else{
   first=Math.max(0,Math.floor((from-s.start)/step)-1);
   last=Math.min(last,Math.ceil((to-s.start)/step)+1);
  }
  for(let i=first;i<=last;i++){
   let t=s.times?s.times[i]:s.start+i*step,length='';
   if(interval){
    const finish=Math.min(s.ends?s.ends[i]:t+step,end);
    t=Math.max(t,begin);
    if(finish<=t)continue;
    length=(finish-t)/1000;
   }
   if(t<from)continue;
   if(t>=to)break;
   const v=s.values[i],known=Number.isFinite(v);
   const out=s.quality?s.quality[i]===0:channel.sensor&&known&&excluded(v,s.range);
   rows.push(`${stamp(t)},${((t-origin)/1000).toFixed(6)},${known?v*m:''},${names},${length},${out?1:''},${offset}\n`);
  }
 }
 return {text:rows.join(''),count:rows.length};
}

// "Salva con nome" crea il file, o lo svuota, prima di scrivere: se l'esportazione non finisce non deve restare vuoto.
// Un file con del contenuto non si tocca.
export async function removeEmpty(handle){
 try{if(!(await handle.getFile()).size)await handle.remove();}catch{}
}
