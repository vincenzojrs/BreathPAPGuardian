// SPDX-License-Identifier: GPL-3.0-or-later
// Statistiche, episodi e medie mobili, portati da web/core.js e web/glasgow.js della v1.
const DAY=86400000;
// Media degli ultimi giorni di calendario. rows: in ordine di data, una riga per giorno (come buildNights).
export function movingMean(rows,key,days){
 const times=rows.map(row=>Date.parse(row.key+'T12:00:00Z'));
 let from=0;
 return rows.map((row,i)=>{
  while(times[from]<times[i]-(days-1)*DAY)from++;
  if(!Number.isFinite(row[key]))return {...row,smoothed:null};
  // Somma rifatta a ogni riga: una somma corrente accumula arrotondamenti e non coincide con la v1.
  let sum=0,count=0;
  for(let j=from;j<=i;j++)if(Number.isFinite(rows[j][key])){sum+=rows[j][key];count++;}
  return {...row,smoothed:sum/count};
 });
}
