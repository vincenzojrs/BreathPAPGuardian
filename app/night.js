// SPDX-License-Identifier: GPL-3.0-or-later
// Vista di una notte: richieste al worker, zoom, cursore, eventi, scelta e ordine dei segnali.
import {createPlot} from './plot.js';
import {number,duration,clock,eventName,NAMES} from './format.js';

const $=id=>document.getElementById(id);
const STORE='sleep-guardian:night',FIRST=['Flow.40ms','Press.2s','Leak.2s','FlowLim.2s'],SHORTEST=200;
const nameOf=label=>NAMES[label]??label;
const item=text=>{const li=document.createElement('li');li.append(text);return li;};
function button(text,label,onclick){const b=document.createElement('button');b.type='button';b.textContent=text;if(label)b.ariaLabel=label;b.onclick=onclick;return b;}

function saved(){
 try{
  const {shown,order}=JSON.parse(localStorage.getItem(STORE));
  if(Array.isArray(shown)&&Array.isArray(order))return {shown:new Set(shown),order};
 }catch{}
 return {shown:new Set(FIRST),order:[...FIRST]};
}

// Domande al worker. Una annullata non risponde più, neanche se la risposta era già in viaggio.
function createClient(){
 const waiting=new Map();let worker=null,last=0;
 function start(){
  worker=new Worker(new URL('night-worker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data:{id,result,error}})=>{const w=waiting.get(id);waiting.delete(id);if(error!==undefined)w?.reject(Error(error));else w?.resolve(result);};
  worker.onerror=e=>{worker.terminate();worker=null;for(const w of waiting.values())w.reject(Error(e.message||'Lettura della notte non avviata.'));waiting.clear();};
 }
 return (signal,method,...args)=>new Promise((resolve,reject)=>{
  if(!worker)start();
  const id=++last,cancel=()=>{if(waiting.delete(id)){worker?.postMessage({cancel:id});reject(signal.reason);}};
  // A risposta arrivata non si ascolta più: il cursore fa molte domande nella stessa notte.
  const ending=settle=>value=>{signal.removeEventListener('abort',cancel);settle(value);};
  waiting.set(id,{resolve:ending(resolve),reject:ending(reject)});worker.postMessage({id,method,args});
  signal.addEventListener('abort',cancel);
 });
}

export function createNight({onClose}){
 const ask=createClient(),{shown,order}=saved(),cards=new Map();
 let keys=[],key=null,night=null,view=null,history=[],opening=new AbortController(),drawing=new AbortController(),cursor=null,answered=null,asking=false,dragged=null,width=0;

 const labels=()=>night.channels.map(c=>c.label);
 const rank=label=>{const i=order.indexOf(label);return i<0?order.length:i;};
 const ordered=()=>labels().sort((a,b)=>rank(a)-rank(b));
 const visible=()=>ordered().filter(label=>shown.has(label));
 const save=()=>{try{localStorage.setItem(STORE,JSON.stringify({shown:[...shown],order}));}catch{}};

 function wipe(){
  opening.abort();drawing.abort();
  night=view=cursor=answered=null;history=[];
  for(const {plot} of cards.values())plot.clear();
  $('night-body').hidden=true;$('night-summary').textContent='';$('night-problems').replaceChildren();
 }
 async function open(wanted,focus=true){
  wipe();key=wanted;
  const {signal}=opening=new AbortController(),i=keys.indexOf(key);
  $('night').hidden=false;$('night-title').textContent='Notte del '+key;if(focus)$('night-title').focus();
  $('night-previous').disabled=i<=0;$('night-next').disabled=i===keys.length-1;
  $('night-status').textContent='Lettura della notte.';
  try{night=await ask(signal,'getNight',key);}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;return;}
  describe();
  if(!night.channels.length)return;
  $('night-body').hidden=false;
  choices();events();arrange();go(night.origin,night.end-night.origin,false);
 }
 function describe(){
  const {usage,intervals,origin,end,channels,missing,gaps}=night;
  $('night-summary').textContent=`${duration(usage)} di uso`+(intervals.length?` · ${intervals.length} ${intervals.length===1?'tratto':'tratti'} · dalle ${clock(origin)} alle ${clock(end)}, ora dell'apparecchio`:'');
  $('night-status').textContent=channels.length?'':missing.length||gaps.length?'Nessun segnale leggibile per questa notte.':'Di questa notte c\'è solo il riepilogo: nessun segnale da mostrare.';
  $('night-problems').replaceChildren(...missing.map(({path,message})=>item(`Originale non letto: ${path}. ${message}`)),
   ...gaps.map(([a,b])=>item(`Dati mancanti dalle ${clock(a)} alle ${clock(b)}: all'import c'erano.`)));
 }
 function events(){
  $('events-note').textContent=!night.events?'Eventi non disponibili.':night.partialEvents?'Elenco incompleto: manca un file degli eventi.':night.events.length?'':'Nessun evento registrato.';
  $('events').replaceChildren(...(night.events??[]).map(({time,duration,text})=>
   item(button(`${clock(time)} · ${eventName(text)}${duration?` · ${number(duration)} s`:''}`,'',()=>go(time-60000,120000)))));
 }

 function choices(){
  $('signals').replaceChildren(...labels().map(name=>{
   const label=document.createElement('label'),input=document.createElement('input');
   input.type='checkbox';input.value=name;input.checked=shown.has(name);
   input.onchange=()=>{shown[input.checked?'add':'delete'](name);save();arrange();draw();};
   label.append(input,nameOf(name));
   return label;
  }));
 }
 // source prende il posto di target. Restano al loro posto anche i segnali che questa notte non ha.
 function move(source,target){
  if(!target||source===target)return;
  const all=[...new Set([...order,...ordered()])],to=all.indexOf(target);
  all.splice(all.indexOf(source),1);all.splice(to,0,source);order.splice(0,Infinity,...all);
  save();arrange();
 }
 function card(name){
  if(cards.has(name))return cards.get(name);
  const element=document.createElement('section'),header=document.createElement('header'),title=document.createElement('h3'),handle=document.createElement('span');
  const plot=createPlot({onZoom:(from,to)=>go(from,to-from),onPan:start=>go(start,view.end-view.start,false),onCursor:time=>{cursor=time;follow();}});
  const step=(text,label,by)=>{const b=button(text,`${label}: ${nameOf(name)}`,()=>{const list=visible();move(name,list[list.indexOf(name)+by]);b.focus();});return b;};
  element.className='signal';element.dataset.signal=name;
  handle.className='handle';handle.textContent='::';handle.ariaHidden='true';handle.title='Trascina per riordinare';handle.draggable=true;
  handle.ondragstart=e=>{dragged=name;e.dataTransfer.setData('text/plain',name);e.dataTransfer.effectAllowed='move';};
  handle.ondragend=()=>{dragged=null;$('plots').querySelector('.target')?.classList.remove('target');};
  element.ondragover=e=>{if(dragged){e.preventDefault();element.classList.add('target');}};
  element.ondragleave=e=>{if(!element.contains(e.relatedTarget))element.classList.remove('target');};
  element.ondrop=e=>{if(!dragged)return;e.preventDefault();element.classList.remove('target');move(dragged,name);};
  header.append(handle,title,step('↑','Sposta su',-1),step('↓','Sposta giù',1));element.append(header,plot.element);
  cards.set(name,{element,plot,title});
  return cards.get(name);
 }
 function arrange(){
  const list=visible();
  $('plots').replaceChildren(...list.map(name=>{
   const {element,title,plot}=card(name),{unit}=night.channels.find(c=>c.label===name);
   // Tornando visibile non mostra l'intervallo di quando era stato tolto.
   if(!element.isConnected)plot.clear();
   title.textContent=nameOf(name)+(unit==='index'?' (indice)':` (${unit})`);
   return element;
  }));
  if(!list.length)$('plots').textContent='Scegli almeno un segnale.';
 }

 function go(start,span,remember=true){
  const total=night.end-night.origin;
  if(remember){history.push(view);history=history.slice(-50);}
  span=Math.min(total,Math.max(SHORTEST,span));start=Math.max(night.origin,Math.min(night.end-span,start));
  view={start,end:start+span};
  const whole=span===total,fixed=[...$('span').options].some(o=>Number(o.value)*1000===span);
  $('span').value=whole?'all':fixed?String(span/1000):'custom';
  $('range').textContent=`${clock(start,span<10000)} - ${clock(view.end,span<10000)}`;
  $('undo-zoom').disabled=!history.length;$('earlier').disabled=start<=night.origin;$('later').disabled=view.end>=night.end;
  draw();
 }
 const whole=()=>{if(view&&view.end-view.start<night.end-night.origin)go(night.origin,Infinity);};
 const shift=by=>go(view.start+by*.8*(view.end-view.start),view.end-view.start,false);
 // I grafici cambiano insieme, quando ci sono tutti. Una richiesta nuova annulla quella in corso.
 async function draw(){
  drawing.abort();
  width=$('plots').clientWidth;
  if(!view||!width)return;
  const {signal}=drawing=new AbortController(),{start,end}=view,list=visible(),events=night.events??[];
  let windows;
  try{windows=await Promise.all(list.map(name=>ask(signal,'getSignalWindow',key,name,start,end,card(name).plot.pixels)));}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;return;}
  // Anche se le risposte erano già arrivate tutte quando è stata annullata.
  if(signal.aborted)return;
  $('night-status').textContent='';
  list.forEach((name,i)=>card(name).plot.show({start,end,window:windows[i],events}));
  answered=null;follow();
 }
 // Linea, ora e valori si spostano insieme, a risposta arrivata: mai il valore di un altro punto.
 // Una domanda per volta, poi solo l'ultima posizione.
 async function follow(){
  if(cursor===null){answered=null;for(const {plot} of cards.values())plot.cursor(null);return;}
  if(asking||cursor===answered)return;
  const time=answered=cursor,{signal}=opening;
  asking=true;
  const list=visible();
  let samples=[];
  try{samples=await ask(signal,'getSamples',key,list,time);}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;}
  asking=false;
  if(!signal.aborted&&cursor!==null&&samples.length)list.forEach((name,i)=>{
   const {unit}=night.channels.find(c=>c.label===name),at=clock(time,view.end-view.start<60000);
   card(name).plot.cursor(time,`${at} · ${samples[i]?number(samples[i].value)+(unit==='index'?'':' '+unit):'nessun dato'}`);
  });
  follow();
 }

 function close(){wipe();key=null;$('night').hidden=true;onClose();}
 $('night-close').onclick=close;
 $('night-previous').onclick=()=>open(keys[keys.indexOf(key)-1]);
 $('night-next').onclick=()=>open(keys[keys.indexOf(key)+1]);
 $('span').onchange=()=>go(view.start,$('span').value==='all'?Infinity:$('span').value*1000);
 $('earlier').onclick=()=>shift(-1);
 $('later').onclick=()=>shift(1);
 $('undo-zoom').onclick=()=>{const {start,end}=history.pop();go(start,end-start,false);};
 document.addEventListener('keydown',e=>{
  if(!view||e.altKey||e.ctrlKey||e.metaKey)return;
  if(e.key==='Escape')whole();
  else if(/^(INPUT|SELECT)$/.test(e.target.tagName))return;
  else if(e.key==='ArrowLeft')shift(-1);
  else if(e.key==='ArrowRight')shift(1);
 });
 new ResizeObserver(()=>{if($('plots').clientWidth!==width)draw();}).observe($('plots'));
 // Cambia la densità dei pixel, per esempio con lo zoom del browser.
 addEventListener('resize',draw);

 return {
  open,
  // Notti nell'archivio dopo un avvio o un import. Quella aperta si rilegge.
  async load(list){
   keys=list;
   if(key===null)return;
   if(!keys.includes(key))return close();
   // Durante la lettura i comandi spariscono e perdono il fuoco: si restituisce, o va al titolo se non si può più.
   const focused=document.activeElement;
   await open(key,false);
   if([document.body,focused].includes(document.activeElement))(focused.isConnected&&!focused.disabled?focused:$('night-title')).focus();
  }
 };
}
