// SPDX-License-Identifier: GPL-3.0-or-later
// Statistiche, episodi e medie mobili, portati da web/core.js e web/glasgow.js della v1.
const DAY=86400000;
export function factor(unit){return unit==='L/s'?60:unit==='L'?1000:1;}
export function displayUnit(unit){return unit==='L/s'?'L/min':unit==='L'?'mL':unit||'index';}
// min, mediana, percentili e media nell'unità mostrata. I tratti step (Philips) pesano per durata.
export function stats(ch,excludeZeros=false){
 if(!ch)return null;
 const intervalData=ch.segments.some(s=>s.step);
 let values=intervalData?[]:new Float64Array(ch.segments.reduce((n,s)=>n+s.values.length,0)),count=0,sum=0,weight=0;
 for(const s of ch.segments)for(const v of s.values){if(!Number.isFinite(v)||excludeZeros&&v===0)continue;values[count++]=intervalData?{v,w:s.dt}:v;sum+=v*s.dt;weight+=s.dt;}
 if(!count)return null;
 values=intervalData?values.sort((a,b)=>a.v-b.v):values.subarray(0,count).sort();
 const at=i=>intervalData?values[i].v:values[i];
 const q=p=>{
  if(intervalData){let cumulative=0;for(const x of values){cumulative+=x.w;if(cumulative>=p*weight)return x.v;}return at(count-1);}
  const x=(count-1)*p,a=Math.floor(x);return at(a)+(at(Math.ceil(x))-at(a))*(x-a);
 };
 const m=factor(ch.unit);return {min:at(0)*m,med:q(.5)*m,p95:q(.95)*m,p995:q(.995)*m,mean:sum/weight*m,count};
}
// Tratti consecutivi sopra la soglia. Un vuoto oltre 1 ms chiude l'episodio.
export function episodes(ch,threshold=0){
 if(!ch)return null;let count=0,seconds=0,on=false,lastEnd=null;
 for(const s of ch.segments){
  if(lastEnd===null||Math.abs(s.start-lastEnd)>1)on=false;
  for(const v of s.values){const yes=Number.isFinite(v)&&v>threshold;if(yes&&!on)count++;if(yes)seconds+=s.dt;on=yes;}
  lastEnd=s.start+s.values.length*s.dt*1000;
 }
 return {count,minutes:seconds/60};
}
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
