// SPDX-License-Identifier: GPL-3.0-or-later
// Trend: metriche, filtri come nella v1 ed episodi calcolati su richiesta.
import {movingMean} from '../engine/stats.js';
import {createChart} from './chart.js';
import {number,duration} from './format.js';

const $=id=>document.getElementById(id);
const NAMES={'Flow.40ms':'Flusso','Press.40ms':'Pressione ad alta risoluzione','MaskPress.2s':'Pressione in maschera','Press.2s':'Pressione IPAP','EprPress.2s':'Pressione EPAP','Leak.2s':'Perdite','RespRate.2s':'Frequenza respiratoria','TidVol.2s':'Volume corrente','MinVent.2s':'Ventilazione al minuto','TgtVent.2s':'Ventilazione obiettivo','Snore.2s':'Russamento','FlowLim.2s':'Limitazione di flusso'};
const EPISODES=[
 {metric:'snore',label:'Episodi di russamento',unit:'episodi',channel:'Snore.2s',field:'count',input:'snore-threshold'},
 {metric:'snoreMinutes',label:'Russamento sopra soglia',unit:'min',channel:'Snore.2s',field:'minutes',input:'snore-threshold'},
 {metric:'flowLim',label:'Episodi di limitazione di flusso',unit:'episodi',channel:'FlowLim.2s',field:'count',input:'flow-threshold'},
 {metric:'flowLimMinutes',label:'Limitazione di flusso sopra soglia',unit:'min',channel:'FlowLim.2s',field:'minutes',input:'flow-threshold'}];
const STORE='sleep-guardian:trend';

const channelsOf=nights=>[...new Set(nights.flatMap(n=>n.channels))];
// Le metriche che si leggono dal catalogo.
export const catalogMetrics=nights=>['usage','apnea','hypopnea',...channelsOf(nights).map(c=>'mean:'+c)];

function saved(){
 try{const {metrics}=JSON.parse(localStorage.getItem(STORE));if(Array.isArray(metrics))return new Set(metrics);}catch{}
 return new Set(['usage']);
}

export function createTrend(){
 const chosen=saved(),counted=new Map();
 let archive,nights=[],rows=[],units={},definitions=[],active=[],hovered=null,selected=null,job=null,timer=0,failure='';
 const chart=createChart({host:$('chart'),onHover:key=>{hovered=key;readout();},onSelect:key=>{selected=key;readout();}});
 const threshold=d=>Math.max(0,$(d.input).valueAsNumber||0);
 const id=(key,channel,limit)=>`${key}|${channel}|${limit}`;
 const text=(d,v)=>d.metric==='usage'?duration(v):`${number(v)} ${d.unit}`;

 function define(){
  const channels=channelsOf(nights);
  definitions=[{metric:'usage',label:'Uso',unit:'h'},{metric:'apnea',label:'Apnee',unit:'eventi'},{metric:'hypopnea',label:'Ipopnee',unit:'eventi'},
   ...EPISODES.filter(d=>channels.includes(d.channel)),
   ...channels.map(c=>({metric:'mean:'+c,label:`${NAMES[c]??c} - media`,unit:units['mean:'+c]==='index'?'(indice)':units['mean:'+c]}))];
  $('metrics').replaceChildren(...definitions.map((d,i)=>{
   const label=document.createElement('label'),input=document.createElement('input'),swatch=document.createElement('span');
   input.type='checkbox';input.value=d.metric;input.checked=chosen.has(d.metric);
   input.onchange=()=>{
    failure='';
    chosen[input.checked?'add':'delete'](d.metric);
    try{localStorage.setItem(STORE,JSON.stringify({metrics:[...chosen]}));}catch{}
    render();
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
   broken.length&&`Episodi non calcolati per un originale illeggibile: ${broken.join(', ')}.`].filter(Boolean).join(' ');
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

 const reread=async()=>{({units,rows}=await archive.getTrend({},catalogMetrics(nights),{excludeZeros:$('exclude-zeros').checked}));};
 for(const name of ['from','to','hide-short','smoothing'])$(name).onchange=render;
 for(const name of ['snore-threshold','flow-threshold'])$(name).onchange=()=>{failure='';render();};
 $('exclude-zeros').onchange=async()=>{
  try{await reread();render();}catch(e){$('episodes').textContent=e.message;}
 };

 return {
  // trend: le righe di getTrend con catalogMetrics, zeri compresi.
  async load(source,list,trend){
   stop();counted.clear();failure='';
   archive=source;nights=list;({units,rows}=trend);
   if($('exclude-zeros').checked)await reread();
   $('trend').hidden=!nights.length;
   define();render();
  },
  stop,resume:render
 };
}
