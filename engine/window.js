// SPDX-License-Identifier: GPL-3.0-or-later
// Ciò che serve per disegnare e leggere un tratto di segnale. Valori nell'unità mostrata, originali intatti.
import {factor} from './stats.js';

// Più di 2 campioni per pixel: minimo e massimo di ogni colonna, NaN se vuota. Altrimenti i campioni, uno in più per lato.
// lo e hi sono la scala dei soli valori nell'intervallo, null se non ce ne sono.
// I tratti step (Philips) durano quanto il loro intervallo: sempre valori, con quelli in corso ai bordi.
export function signalWindow(channel,start,end,pixels){
 const m=factor(channel.unit),parts=[],intervals=channel.segments.some(s=>s.step);let count=0,lo=Infinity,hi=-Infinity;
 for(const s of channel.segments){
  const step=s.dt*1000;
  if(s.step){parts.push({s,step,first:Math.max(0,Math.floor((start-s.start)/step)),last:Math.min(s.values.length-1,Math.ceil((end-s.start)/step)-1)});continue;}
  const first=Math.max(0,Math.ceil((start-s.start)/step)),last=Math.min(s.values.length-1,Math.floor((end-s.start)/step));
  parts.push({s,step,first,last});count+=Math.max(0,last-first+1);
 }
 const see=v=>{if(v<lo)lo=v;if(v>hi)hi=v;};
 const scale=()=>lo>hi?{lo:null,hi:null}:{lo,hi};

 if(!intervals&&count>2*pixels){
  const extremes=new Float64Array(2*pixels).fill(NaN),perMs=pixels/(end-start);
  for(const {s,step,first,last} of parts)for(let i=first;i<=last;i++){
   const v=s.values[i]*m;if(!Number.isFinite(v))continue;
   const at=2*Math.min(pixels-1,Math.floor((s.start+i*step-start)*perMs));
   if(!(extremes[at]<=v))extremes[at]=v;
   if(!(extremes[at+1]>=v))extremes[at+1]=v;
   see(v);
  }
  return {...scale(),extremes};
 }

 const segments=[];
 for(const {s,step,first,last} of parts){
  for(let i=first;i<=last;i++)if(Number.isFinite(s.values[i]))see(s.values[i]*m);
  const from=s.step?first:Math.max(0,Math.ceil((start-s.start)/step)-1),to=s.step?last+1:Math.min(s.values.length,Math.floor((end-s.start)/step)+2);
  if(from>=to)continue;
  const part={start:s.start+from*step,dt:s.dt,...(s.step&&{step:true}),values:Float64Array.from(s.values.subarray(from,to),v=>v*m)},before=segments.at(-1);
  // Il confine tra due file non interrompe la registrazione.
  if(before?.dt===part.dt&&Math.abs(part.start-before.start-before.values.length*step)<=1)before.values=Float64Array.of(...before.values,...part.values);
  else segments.push(part);
 }
 return {...scale(),segments};
}

// Il campione originale più vicino, o l'intervallo in corso, come nella v1. Fuori dai tratti registrati e sui valori assenti non c'è.
export function sampleAt(channel,time){
 for(const s of channel.segments){
  if(time<s.start||time>=s.start+s.values.length*s.dt*1000)continue;
  const i=Math.min(s.values.length-1,(s.step?Math.floor:Math.round)((time-s.start)/1000/s.dt));
  return Number.isFinite(s.values[i])?{time:s.start+i*s.dt*1000,value:s.values[i]*factor(channel.unit)}:null;
 }
 return null;
}
