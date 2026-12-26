// SPDX-License-Identifier: GPL-3.0-or-later
// Ciò che serve per disegnare e leggere un tratto di segnale. Valori nell'unità mostrata, originali intatti.
import {factor} from './stats.js';
import {excluded,BIN} from './regular.js';

// Come nella v1: quanto lontano il cursore cerca un campione Polar.
const NEAR={ecg:20,hr:2000,rr:2500};
// Primo indice con times[i]>=t.
export function lower(times,t){
 let a=0,b=times.length;
 while(a<b){const m=a+b>>1;if(times[m]<t)a=m+1;else b=m;}
 return a;
}

// Più di 2 campioni per pixel: minimo e massimo di ogni colonna, NaN se vuota. Altrimenti i campioni, uno in più per lato.
// lo e hi sono la scala dei soli valori nell'intervallo, null se non ce ne sono.
// I tratti step (Philips, finestre HRV) durano quanto il loro intervallo: sempre valori, con quelli in corso ai bordi.
// I segmenti con times (Polar) hanno l'orario di ogni campione: restano times, ed ends per gli intervalli.
// I canali regolari (sensori) danno campioni, con il loro range, oppure bins: un riassunto ogni BIN campioni, dt il
// periodo di un gruppo. joined: il tratto prosegue il precedente senza pausa.
export function signalWindow(channel,start,end,pixels){
 const m=factor(channel.unit),parts=[],intervals=channel.segments.some(s=>s.step);let count=0,lo=Infinity,hi=-Infinity,binned=false;
 for(const s of channel.segments){
  const step=s.dt*1000;
  if(s.times){
   // Una finestra HRV iniziata prima vale ancora.
   let first=lower(s.times,start);while(s.ends&&first&&s.ends[first-1]>start)first--;
   let last=lower(s.times,end);if(s.times[last]!==end)last--;
   parts.push({s,first,last});count+=Math.max(0,last-first+1);
   continue;
  }
  if(s.bins){
   const first=Math.max(0,Math.floor((start-s.start)/step)),last=Math.min(s.bins.length/4-1,Math.floor((end-s.start)/step));
   parts.push({s,step,first,last});if(last>=first){binned=true;count+=(last-first+1)*BIN;}
   continue;
  }
  if(s.step){parts.push({s,step,first:Math.max(0,Math.floor((start-s.start)/step)),last:Math.min(s.values.length-1,Math.ceil((end-s.start)/step)-1)});continue;}
  const first=Math.max(0,Math.ceil((start-s.start)/step)),last=Math.min(s.values.length-1,Math.floor((end-s.start)/step));
  parts.push({s,step,first,last});count+=Math.max(0,last-first+1);
 }
 // Dei sensori i campioni esclusi non allargano la scala; se sono tutti esclusi si vedono comunque.
 let low=Infinity,high=-Infinity;
 const see=(v,excluded)=>{if(excluded){if(v<low)low=v;if(v>high)high=v;}else{if(v<lo)lo=v;if(v>hi)hi=v;}};
 const out=(s,i)=>channel.sensor&&(s.quality?s.quality[i]===0:excluded(s.values[i],s.range));
 const scale=()=>lo<=hi?{lo,hi}:low<=high?{lo:low,hi:high}:{lo:null,hi:null};

 if(binned||!intervals&&count>2*pixels){
  const extremes=new Float64Array(2*pixels).fill(NaN),perMs=pixels/(end-start);
  const column=t=>2*Math.max(0,Math.min(pixels-1,Math.floor((t-start)*perMs)));
  const put=(at,low,high)=>{if(!(extremes[at]<=low))extremes[at]=low;if(!(extremes[at+1]>=high))extremes[at+1]=high;};
  for(const {s,step,first,last} of parts)for(let i=first;i<=last;i++){
   if(s.bins){
    // Tutti i campioni si disegnano; fanno scala quelli validi.
    const [low,high,from,to]=s.bins.subarray(4*i,4*i+4);if(Number.isNaN(low))continue;
    put(column(s.start+i*step),low*m,high*m);
    const none=Number.isNaN(from);
    see((none?low:from)*m,none);see((none?high:to)*m,none);
    continue;
   }
   const v=s.values[i]*m;if(!Number.isFinite(v))continue;
   put(column(s.times?s.times[i]:s.start+i*step),v,v);
   see(v,out(s,i));
  }
  return {...scale(),extremes};
 }

 const segments=[];
 for(const {s,step,first,last} of parts){
  for(let i=first;i<=last;i++)if(Number.isFinite(s.values[i]))see(s.values[i]*m,out(s,i));
  if(s.times){
   const a=s.ends?first:Math.max(0,first-1),b=s.ends?last+1:Math.min(s.values.length,last+2);
   if(a<b)segments.push({start:s.times[a],dt:s.dt,times:s.times.slice(a,b),...(s.ends&&{ends:s.ends.slice(a,b)}),points:!!channel.points||channel.polarType==='rr',values:Float64Array.from(s.values.subarray(a,b),v=>v*m)});
   continue;
  }
  // Un riassunto senza gruppi nella vista non ha campioni.
  if(s.bins)continue;
  const from=s.step?first:Math.max(0,Math.ceil((start-s.start)/step)-1),to=s.step?last+1:Math.min(s.values.length,Math.floor((end-s.start)/step)+2);
  if(from>=to)continue;
  // Infinito nei float è un'assenza.
  const part={start:s.start+from*step,dt:s.dt,...(s.step&&{step:true}),...(s.joined&&!from&&{joined:true}),values:Float64Array.from(s.values.subarray(from,to),v=>Number.isFinite(v)?v*m:NaN)},before=segments.at(-1);
  // Il confine tra due file non interrompe la registrazione.
  if(before?.dt===part.dt&&Math.abs(part.start-before.start-before.values.length*step)<=1)before.values=Float64Array.of(...before.values,...part.values);
  else segments.push(part);
 }
 return {...scale(),segments};
}

// Il campione originale più vicino, o l'intervallo in corso, come nella v1. Fuori dai tratti registrati e sui valori assenti non c'è.
export function sampleAt(channel,time){
 const found=(s,i)=>Number.isFinite(s.values[i])?{time:s.times[i],value:s.values[i]*factor(channel.unit),...(s.quality?.[i]===0&&{excluded:true})}:null;
 // Ogni file Polar è un segmento: tra quelli entro la tolleranza vale il campione più vicino.
 let best=null,away=channel.near??NEAR[channel.polarType]??0;
 for(const s of channel.segments){
  if(s.times){
   let i=lower(s.times,time);
   if(s.ends){
    if(s.times[i]!==time)i--;
    if(i<0||time>=s.ends[i])continue;
    return found(s,i);
   }
   if(i===s.times.length||i&&time-s.times[i-1]<s.times[i]-time)i--;
   const distance=Math.abs(s.times[i]-time);
   if(distance<=away){away=distance;best=found(s,i);}
   continue;
  }
  if(time<s.start||time>=s.start+s.values.length*s.dt*1000)continue;
  const i=Math.min(s.values.length-1,(s.step?Math.floor:Math.round)((time-s.start)/1000/s.dt));
  return Number.isFinite(s.values[i])?{time:s.start+i*s.dt*1000,value:s.values[i]*factor(channel.unit),...(channel.sensor&&excluded(s.values[i],s.range)&&{excluded:true})}:null;
 }
 return best;
}
