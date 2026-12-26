// SPDX-License-Identifier: GPL-3.0-or-later
// Scarto scritto a mano tra l'orologio di una registrazione e quello del ventilatore, positivo verso destra.
// La riga conserva i tempi iniziali: lo scarto si somma leggendo, gli originali non cambiano.
import {fail} from './archive.js';

// Le notti del catalogo che [start,end] sovrappone, con i secondi in comune.
export const overlaps=async(backend,start,end)=>(await backend.catalog()).map(({key,intervals})=>({key,overlapSeconds:intervals.reduce((sum,[a,b])=>sum+Math.max(0,Math.min(b,end)-Math.max(a,start)),0)/1000}))
 .filter(n=>n.overlapSeconds>0);
export const mostShared=nights=>nights.reduce((best,n)=>n.overlapSeconds>best.overlapSeconds?n:best).key;

const offsetOf=value=>{
 // Oltre un secolo un istante non è più una data.
 if(!Number.isFinite(value)||Math.abs(value)>4e12)throw fail('OFFSET','Lo scarto non è un numero.');
 return value;
};
export const clockChosen=change=>{
 if(change&&!change.choice)throw fail('CLOCK_CHANGE','Scegli come si è comportato l\'orologio del ventilatore al cambio d\'ora.');
};

// La riga com'è da vedere: inizio, fine ed eventi allineati.
export function aligned(row){
 const o=row.offset??0;
 return {...row,offset:o,start:row.start+o,end:row.end+o,
  ...(row.events&&{events:row.events.map(e=>({...e,time:e.time+o,...(e.end!==undefined&&{end:e.end+o})}))}),
  ...(row.pauses&&{pauses:{...row.pauses,list:row.pauses.list.map(p=>({start:p.start+o,end:p.end+o}))}})};
}

// Lo scarto da proporre all'import. base: ciò da cui dipendono i tempi iniziali; se è cambiato la correzione di prima
// non vale più (dropped). start null: i tempi non si sanno ancora.
export async function propose(backend,{previous,base,asked,change,start,end}){
 const open=!!change&&!change.choice||start===null;
 // Le righe di prima del formato 8 non hanno base: vale l'inizio.
 const kept=open||!!previous&&(previous.base===undefined?previous.start===start:previous.base===base);
 const offset=offsetOf(asked===undefined?(!open&&kept?previous?.offset??0:0):asked);
 const nights=start===null?[]:await overlaps(backend,start+offset,end+offset);
 return {offset,dropped:kept?0:previous?.offset??0,known:previous?{night:previous.night}:null,
  start:start===null?null:start+offset,end:start===null?null:end+offset,nights,night:nights.length?mostShared(nights):null};
}

// Correzione di una registrazione già collegata, Polar o sensore.
export function createAlignment(backend){
 async function find(id){
  const row=(await backend.polar()).find(r=>r.id===id);
  if(!row||row.hidden)throw fail('NO_RECORDING','La registrazione non c\'è più.');
  return row;
 }
 async function look(row,offset){
  const start=row.start+offsetOf(offset),end=row.end+offset,nights=await overlaps(backend,start,end);
  return {start,end,offset,zone:row.change?.zone??row.zone,shift:row.shift,nights,night:nights.length?mostShared(nights):null};
 }
 const preview=async(id,offset)=>look(await find(id),offset);
 async function align(id,{offset,night}){
  const {revision}=await backend.state(),row=await find(id),{nights}=await look(row,offset),chosen=nights.find(n=>n.key===night);
  if(!chosen)throw fail('NO_OVERLAP',nights.length?`La registrazione non si sovrappone alla notte ${night}.`:'Con questo scarto nessuna notte dell\'archivio si sovrappone: non è cambiato nulla.');
  const changed={...row,night,offset,...(row.summary&&{summary:{...row.summary,overlapSeconds:chosen.overlapSeconds}})};
  await backend.savePolar(revision,changed);
  return changed;
 }
 return {preview,align};
}
