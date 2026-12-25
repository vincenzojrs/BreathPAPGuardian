// SPDX-License-Identifier: GPL-3.0-or-later
// Trend: metriche, filtri come nella v1 ed episodi calcolati su richiesta.
import {movingMean} from '../engine/stats.js';
import {createChart} from './chart.js';
import {number,duration,unitName,NAMES} from './format.js';

const $=id=>document.getElementById(id);
const EPISODES=[
 {metric:'snore',label:'Episodi di russamento',unit:'episodi',channel:'Snore.2s',field:'count',input:'snore-threshold'},
 {metric:'snoreMinutes',label:'Russamento sopra soglia',unit:'min',channel:'Snore.2s',field:'minutes',input:'snore-threshold'},
 {metric:'flowLim',label:'Episodi di limitazione di flusso',unit:'episodi',channel:'FlowLim.2s',field:'count',input:'flow-threshold'},
 {metric:'flowLimMinutes',label:'Limitazione di flusso sopra soglia',unit:'min',channel:'FlowLim.2s',field:'minutes',input:'flow-threshold'}];
// Dalle righe delle registrazioni: ci sono solo se qualche notte ha il valore.
const POLAR=[{metric:'polar:hr',label:'FC media (Polar)',unit:'bpm'},{metric:'polar:rmssd',label:'RMSSD media (Polar)',unit:'ms'}];
const STORE='sleep-guardian:trend';

const channelsOf=nights=>[...new Set(nights.flatMap(n=>n.channels))];
// Le metriche che si leggono dal catalogo.
export const catalogMetrics=nights=>['usage','apnea','hypopnea','polar:hr','polar:rmssd',...channelsOf(nights).map(c=>'mean:'+c)];

function saved(){
 try{const {metrics}=JSON.parse(localStorage.getItem(STORE));if(Array.isArray(metrics))return new Set(metrics);}catch{}
 return new Set(['usage','glasgow']);
}

// onOpen(key): si apre la notte scelta nel grafico. glasgow(key): il risultato di una notte, come in glasgow.js.
export function createTrend({onOpen,glasgow}){
 const chosen=saved(),counted=new Map();
 let archive,nights=[],rows=[],units={},definitions=[],active=[],hovered=null,selected=null,job=null,timer=0,failure='',turn=0,withoutZeros=false;
 const chart=createChart({host:$('chart'),onHover:key=>{hovered=key;readout();},onSelect:key=>{selected=key;$('open-night').disabled=key===null;readout();}});
 $('open-night').onclick=()=>onOpen(selected);
 const threshold=d=>Math.max(0,$(d.input).valueAsNumber||0);
 const id=(key,channel,limit)=>`${key}|${channel}|${limit}`;
 const text=(d,v)=>d.metric==='usage'?duration(v):`${number(v)} ${d.unit}`;

 function define(){
  const channels=channelsOf(nights);
  definitions=[{metric:'usage',label:'Uso',unit:'h'},...channels.includes('Flow.40ms')?[{metric:'glasgow',label:'Glasgow',unit:'su 9'}]:[],{metric:'apnea',label:'Apnee',unit:'eventi'},{metric:'hypopnea',label:'Ipopnee',unit:'eventi'},
   ...EPISODES.filter(d=>channels.includes(d.channel)),
   ...POLAR.filter(d=>rows.some(row=>row[d.metric]!==null)),
   ...channels.map(c=>({metric:'mean:'+c,label:`${NAMES[c]??c} - media`,unit:units['mean:'+c]==='index'?'(indice)':unitName(units['mean:'+c])}))];
  $('metrics').replaceChildren(...definitions.map((d,i)=>{
   const label=document.createElement('label'),input=document.createElement('input'),swatch=document.createElement('span');
   input.type='checkbox';input.value=d.metric;input.checked=chosen.has(d.metric);
   input.onchange=()=>{
    chosen[input.checked?'add':'delete'](d.metric);
    try{localStorage.setItem(STORE,JSON.stringify({metrics:[...chosen]}));}catch{}
    refresh();
   };
   swatch.className='swatch';swatch.style.setProperty('--i',i);
   label.append(input,swatch,d.label);
   return label;
  }));
  // I colori stanno nel foglio di stile: il canvas li prende da lì.
  $('metrics').querySelectorAll('.swatch').forEach((swatch,i)=>definitions[i].color=getComputedStyle(swatch).backgroundColor);
 }
 // undefined: ancora da calcolare. null: non disponibile.
 function value(d,row,night){
  if(d.metric==='glasgow'){const found=glasgow(row.key);return found&&(found.status==='ok'?found.overall:null);}
  if(!d.channel)return row[d.metric];
  if(!night.channels.includes(d.channel))return null;
  const found=counted.get(id(row.key,d.channel,threshold(d)));
  return found?found[d.field]??null:found;
 }

 function render(){
  const from=$('from').value,to=$('to').value,days=Number($('smoothing').value);
  const kept=nights.map((night,i)=>({night,row:rows[i]})).filter(({row})=>(!from||row.key>=from)&&(!to||row.key<=to)&&(!$('hide-short').checked||row.usage>=4));
  const keys=kept.map(({row})=>row.key),metrics=kept.length?definitions.filter(d=>chosen.has(d.metric)):[];
  active=metrics.map(d=>{
   const raw=kept.map(({night,row})=>value(d,row,night));
   const values=movingMean(raw.map((v,i)=>({key:keys[i],value:v})),'value',days).map(r=>r.smoothed),known=values.filter(v=>v!==null);
   return {...d,values,waiting:new Set(keys.filter((_,i)=>raw[i]===undefined)),index:new Map(keys.map((k,i)=>[k,i])),
    known:known.length,lo:known.reduce((a,b)=>Math.min(a,b),0),hi:known.reduce((a,b)=>Math.max(a,b),0)};
  });
  $('chart').hidden=!metrics.length;
  $('empty').textContent=!kept.length?'Nessuna notte con questi filtri.':metrics.length?'':'Scegli almeno una metrica.';
  $('ranges').replaceChildren(...active.map(d=>{
   const li=document.createElement('li');li.style.color=d.color;
   li.textContent=`${d.label}: ${d.known?`da ${text(d,d.lo)} a ${text(d,d.hi)}`:d.waiting.size?'in calcolo':'non disponibile'}`;
   return li;
  }));
  chart.show({keys:metrics.length?keys:[],series:active});
  readout();
  compute(kept,metrics,days);
 }
 function readout(){
  const key=hovered??selected;
  $('readout').textContent=key===null||!active[0]?.index.has(key)?'':[key,...active.map(d=>{
   const v=d.values[d.index.get(key)];
   return `${d.label}: ${v!==null?text(d,v):d.waiting.has(key)?'in calcolo':'non disponibile'}`;
  })].join(' · ');
 }

 function compute(kept,metrics,days){
  const wanted=metrics.filter(d=>d.channel),requests=[...new Map(wanted.map(d=>[d.channel,{channel:d.channel,threshold:threshold(d)}])).values()];
  const missing=kept.filter(({night})=>requests.some(r=>night.channels.includes(r.channel)&&!counted.has(id(night.key,r.channel,r.threshold)))).map(({night})=>night.key);
  const broken=kept.filter(({night})=>requests.some(r=>counted.get(id(night.key,r.channel,r.threshold))?.error)).map(({night})=>night.key);
  $('episodes').textContent=[failure||missing.length&&`Calcolo degli episodi: mancano ${missing.length} notti.${days>1?' Le medie mobili sono provvisorie.':''}`,
   broken.length&&`Episodi non calcolati, originale non letto, per ${broken.length} notti: ${broken.slice(-5).reverse().join(', ')}${broken.length>5?' e altre':''}.`].filter(Boolean).join(' ');
  if(!missing.length||failure)return stop();
  const signature=JSON.stringify([requests,kept.map(({night})=>night.key)]);
  if(job?.signature===signature)return;
  stop();
  const worker=new Worker(new URL('episodes-worker.js',import.meta.url),{type:'module'}),mine=job={signature,worker};
  const fail=message=>{if(job!==mine)return;failure=message;stop();render();};
  worker.onerror=e=>fail(e.message||'Calcolo degli episodi non avviato.');
  worker.onmessage=({data:{night,failed}})=>{
   // Un calcolo superato non scrive più nulla.
   if(job!==mine)return;
   if(failed)return fail(failed);
   requests.forEach((r,i)=>counted.set(id(night.key,r.channel,r.threshold),night.error?{error:night.error}:night.values[i]));
   // I risultati arrivano uno per notte: si mostrano a gruppi.
   timer||=setTimeout(()=>{timer=0;render();},250);
  };
  // Dalla più recente: è quella che si vede per prima.
  worker.postMessage({keys:missing.reverse(),requests});
 }
 function stop(){job?.worker.terminate();job=null;clearTimeout(timer);timer=0;}

 // A ogni scelta si ritenta ciò che non era riuscito.
 function refresh(){
  failure='';
  // Il calcolo in corso ha già consegnato quelle notti: va rifatto partire.
  for(const [k,v] of counted)if(v?.error){counted.delete(k);stop();}
  render();
 }
 // Notti ed elenco dei valori vengono da due letture: si abbinano per data.
 function take(list,trend){
  const byKey=new Map(trend.rows.map(row=>[row.key,row]));
  nights=list.filter(n=>byKey.has(n.key));rows=nights.map(n=>byKey.get(n.key));units=trend.units;
 }
 // false: nel frattempo c'è stata una lettura più recente.
 async function reread(){
  const mine=++turn,excludeZeros=$('exclude-zeros').checked,trend=await archive.getTrend({},catalogMetrics(nights),{excludeZeros});
  if(mine!==turn)return false;
  take(nights,trend);withoutZeros=excludeZeros;
  return true;
 }
 for(const name of ['from','to','hide-short','smoothing','snore-threshold','flow-threshold'])$(name).onchange=refresh;
 $('exclude-zeros').onchange=async()=>{
  const mine=turn+1;
  try{if(await reread())refresh();}
  // Lettura fallita: la casella torna a dire ciò che si vede.
  catch(e){if(mine===turn){$('exclude-zeros').checked=withoutZeros;$('episodes').textContent=e.message;}}
 };

 return {
  // trend: le righe di getTrend con catalogMetrics, zeri compresi.
  async load(source,list,trend){
   stop();counted.clear();failure='';
   turn++;archive=source;take(list,trend);withoutZeros=false;
   $('trend').hidden=!nights.length;define();
   if($('exclude-zeros').checked&&!await reread())return;
   render();
  },
  stop,resume:refresh,
  // Sono arrivati risultati Glasgow: si ridisegna solo se si vedono.
  update(){if(chosen.has('glasgow'))render();}
 };
}
