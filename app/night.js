// SPDX-License-Identifier: GPL-3.0-or-later
// Vista di una notte: richieste al worker, zoom, cursore, eventi, scelta e ordine dei segnali.
import {createPlot} from './plot.js';
import {createGlasgowPlot,chosen} from './glasgow-plot.js';
import {createNotes} from './notes.js';
import {number,duration,clock,eventName,unitName,glasgowText,shiftText,sensorName,NAMES} from './format.js';
import {offsetText,clockText,milliseconds} from './alignment.js';
import {settingRows,rawRows} from './settings.js';
import {COMPONENTS} from '../engine/glasgow.js';
import {removeEmpty} from '../engine/export.js';

const $=id=>document.getElementById(id);
// Un grafico tra i segnali, ma calcolato dal flusso: non ha campioni né CSV.
const GLASGOW='glasgow';
const STORE='sleep-guardian:night',FIRST=['Flow.40ms','Press.2s','Leak.2s','FlowLim.2s',GLASGOW,'PRS1.Flow','PRS1.Pressure','PRS1.TotalLeak','polar:ecg','polar:hr','polar:rr','polar:hrv'],SHORTEST=200;
// Come nella v1: oltre dieci minuti l'ECG non si legge.
const ECG_LIMIT=600000;
// Sopra la pressione si disegna l'EPAP, come nella v1.
const EPAP='EprPress.2s',PRESSURES={'Press.2s':'IPAP','Press.40ms':'Pressione'};
const nameOf=label=>NAMES[label]??(label.startsWith('sensor:')?sensorName(label):label);
const SENSOR_EVENTS={marcatore:'Marcatore',wifi_spento:'Wi-Fi spento'};
const eventOf=({type})=>Object.hasOwn(SENSOR_EVENTS,type)?SENSOR_EVENTS[type]:type;
const item=text=>{const li=document.createElement('li');li.append(text);return li;};
export const row=(tag,values)=>{const tr=document.createElement('tr');tr.append(...values.map(v=>{const cell=document.createElement(tag);cell.textContent=v;return cell;}));return tr;};
function button(text,label,onclick){const b=document.createElement('button');b.type='button';b.textContent=text;if(label)b.ariaLabel=label;b.onclick=onclick;return b;}

function saved(){
 try{
  const {shown,order,glasgow}=JSON.parse(localStorage.getItem(STORE));
  // Le scelte salvate possono non conoscere i segnali iniziali dell'altra marca.
  if(Array.isArray(shown)&&Array.isArray(order)){const added=FIRST.filter(l=>!order.includes(l));return {shown:new Set([...shown,...added]),order:[...order,...added],choice:chosen(glasgow)};}
 }catch{}
 return {shown:new Set(FIRST),order:[...FIRST],choice:chosen()};
}

// Domande al worker. Una annullata non risponde più, neanche se la risposta era già in viaggio.
function createClient(){
 const waiting=new Map();let worker=null,last=0;
 function start(){
  worker=new Worker(new URL('night-worker.js',import.meta.url),{type:'module'});
  worker.onmessage=({data:{id,result,error,progress}})=>{const w=waiting.get(id);if(progress!==undefined)return w?.progress?.(progress);waiting.delete(id);if(error!==undefined)w?.reject(Error(error));else w?.resolve(result);};
  worker.onerror=e=>{worker.terminate();worker=null;for(const w of waiting.values())w.reject(Error(e.message||'Lettura della notte non avviata.'));waiting.clear();};
 }
 // Un'ultima funzione tra gli argomenti riceve l'avanzamento.
 return (signal,method,...args)=>new Promise((resolve,reject)=>{
  const progress=typeof args.at(-1)==='function'?args.pop():null;
  if(!worker)start();
  const id=++last,cancel=()=>{if(waiting.delete(id)){worker?.postMessage({cancel:id});reject(signal.reason);}};
  // A risposta arrivata non si ascolta più: il cursore fa molte domande nella stessa notte.
  const ending=settle=>value=>{signal.removeEventListener('abort',cancel);settle(value);};
  waiting.set(id,{progress,resolve:ending(resolve),reject:ending(reject)});worker.postMessage({id,method,args});
  signal.addEventListener('abort',cancel);
 });
}

export function createNight({archive,onClose,glasgow,onHide,onExclude,onAlign}){
 const ask=createClient(),{shown,order,choice}=saved(),cards=new Map();
 let keys=[],key=null,night=null,view=null,history=[],opening=new AbortController(),drawing=new AbortController(),cursor=null,answered=null,asking=false,figured,turn=0,dragged=null,width=0,marks=[];
 const notes=createNotes({archive,
  // Un istante si guarda nei due minuti attorno, come un evento.
  go:(start,end)=>{if(view)end>start?go(start,end-start):go(start-60000,120000);},
  onChange(list){marks=list;for(const {plot} of cards.values())plot.notes(list);}});

 const labels=()=>[...night.channels.map(c=>c.label),...night.channels.some(c=>c.label==='Flow.40ms')?[GLASGOW]:[]];
 const rank=label=>{const i=order.indexOf(label);return i<0?order.length:i;};
 const ordered=()=>labels().sort((a,b)=>rank(a)-rank(b));
 const visible=()=>ordered().filter(label=>shown.has(label));
 const pressures=name=>PRESSURES[name]&&labels().includes(EPAP);
 // I segnali da chiedere: quelli scelti e l'EPAP da sovrapporre.
 const needed=list=>[...new Set([...list.filter(name=>name!==GLASGOW),...(list.some(pressures)?[EPAP]:[])])];
 const unitOf=name=>name===GLASGOW?'0-9':night.channels.find(c=>c.label===name).unit;
 const save=()=>{try{localStorage.setItem(STORE,JSON.stringify({shown:[...shown],order,glasgow:choice}));}catch{}};

 // La registrazione che si sta correggendo: {id, from: il pulsante, turn}. held: lo zoom da ritrovare dopo.
 let aligning=null,held=null;
 async function apply(id,options){
  held=view;
  await onAlign(id,options);
  held=null;
 }
 function closeAlignment(){
  const from=aligning?.from;aligning=null;$('align').hidden=true;
  return from;
 }
 async function lookAlignment(){
  const mine=aligning,turn=++mine.turn,{signal}=opening,offset=milliseconds($('align-offset'));
  $('align-confirm').disabled=true;
  let found;
  try{found=await ask(signal,'previewAlignment',mine.id,offset);}
  catch(e){if(!signal.aborted&&aligning===mine&&turn===mine.turn)$('align-times').textContent=e.message;return;}
  if(signal.aborted||aligning!==mine||turn!==mine.turn)return;
  const {start,end,zone,shift,nights,night:best}=found;
  const chosen=nights.some(n=>n.key===key)?key:best;
  $('align-times').textContent=[`Orologio del ventilatore: dalle ${clock(start)} alle ${clock(end)}`,`fuso ${zone}`,shiftText(shift),offsetText(offset),
   nights.length?'':'con questo scarto nessuna notte si sovrappone'].filter(Boolean).join(' · ');
  $('align-night').replaceChildren(...nights.map(n=>new Option(`${n.key} · in comune circa ${duration(n.overlapSeconds/3600)}`,n.key,n.key===chosen,n.key===chosen)));
  $('align-confirm').disabled=!nights.length;
 }
 function correct(recording,name,from){
  aligning={id:recording.id,from,turn:0};
  $('align-legend').textContent=`Correggere l'orario di ${name}`;
  $('align-offset').value=recording.offset/1000;$('align-night').replaceChildren();$('align-times').textContent='';
  $('align').hidden=false;$('align-offset').focus();
  lookAlignment();
 }
 // Di nuovo i tempi iniziali: nella notte aperta se si sovrappone ancora, altrimenti in quella proposta.
 async function restore(recording){
  const {signal}=opening;
  let found;
  try{found=await ask(signal,'previewAlignment',recording.id,0);}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;return;}
  if(signal.aborted)return;
  if(!found.nights.length)return void($('night-status').textContent='Con i tempi iniziali nessuna notte si sovrappone: non è cambiato nulla.');
  const target=found.nights.some(n=>n.key===key)?key:found.night;
  if(confirm(`Ripristinare i tempi iniziali${target===key?'':` e spostare la registrazione alla notte del ${target}`}?`))apply(recording.id,{offset:0,night:target});
 }
 // I comandi sull'orario di una registrazione, accanto a "Nascondi".
 function timing(li,recording,name){
  const correcting=button('Correggi l\'orario',`Correggi l'orario di ${name}`,()=>correct(recording,name,correcting));
  li.append(correcting);
  if(recording.offset)li.append(' ',button('Ripristina i tempi iniziali',`Ripristina i tempi iniziali di ${name}`,()=>restore(recording)));
  li.append(' ');
 }

 function wipe(){
  opening.abort();drawing.abort();closeAlignment();
  night=view=cursor=answered=null;history=[];
  notes.clear();$('night-notes').hidden=true;
  for(const {plot,csv} of cards.values()){plot.clear();csv?.clear();}
  $('night-body').hidden=true;$('night-summary').textContent='';$('night-problems').replaceChildren();
  $('night-stats').hidden=true;$('night-glasgow').hidden=true;$('night-polar').hidden=true;$('night-sensors').hidden=true;clearSettings('');
 }
 async function open(wanted,focus=true,keep=null){
  wipe();key=wanted;
  const {signal}=opening=new AbortController(),i=keys.indexOf(key);
  $('night').hidden=false;$('night-title').textContent='Notte del '+key;if(focus)$('night-title').focus();
  $('night-previous').disabled=i<=0;$('night-next').disabled=i===keys.length-1;
  $('night-status').textContent='Lettura della notte.';
  try{night=await ask(signal,'getNight',key);}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;return;}
  describe();
  stats();
  figures();
  band();
  sensors();
  $('night-notes').hidden=false;notes.open(night);
  if(night.channels.length){
   $('night-body').hidden=false;
   meet();choices();events();arrange();
   (keep?go(keep.start,keep.end-keep.start,false):go(night.origin,night.end-night.origin,false)).then(()=>{settings(signal);breaths(signal);});
  }else settings(signal);
 }
 function describe(){
  const {usage,intervals,origin,end,channels,missing,gaps}=night;
  $('night-summary').textContent=`${duration(usage)} ${night.estimated?'registrate, riepilogo assente':'di uso'}`+(intervals.length?` · ${intervals.length} ${intervals.length===1?'tratto':'tratti'} · dalle ${clock(origin)} alle ${clock(end)}, ora dell'apparecchio`:'');
  $('night-status').textContent=channels.length?'':missing.length||gaps.length?'Nessun segnale leggibile per questa notte.':'Di questa notte c\'è solo il riepilogo: nessun segnale da mostrare.';
  $('night-problems').replaceChildren(...missing.map(({path,message})=>item(`Originale non letto: ${path}. ${message}`)),
   // Per Philips non si sa se il flusso di quelle ore ci fosse.
   ...gaps.map(([a,b])=>item(night.vendor==='Philips'?`Dati non disponibili dalle ${clock(a)} alle ${clock(b)}.`:`Dati mancanti dalle ${clock(a)} alle ${clock(b)}: all'import c'erano.`)),
   ...night.unsummarized.map(([a,b])=>item(`Registrazione senza riepilogo dalle ${clock(a)} alle ${clock(b)}: non conta nell'uso.`)));
 }
 function band(){
  $('night-polar').hidden=!night.polar.length;
  $('polar-list').replaceChildren(...night.polar.map(recording=>{
   const {id,start,end,zone,shift,summary,offset,change}=recording,name=`la registrazione delle ${clock(start)}`;
   const li=item([`${clock(start)} - ${clock(end)}`,`fuso ${change?.zone??zone}`,shiftText(shift),offsetText(offset),clockText(change),`FC media ${number(summary.meanHR)} bpm`,
    `RMSSD media ${number(summary.meanRMSSD)} ms`,`in comune con il ventilatore circa ${duration(summary.overlapSeconds/3600)}`].filter(Boolean).join(' · ')+' ');
   timing(li,recording,name);
   li.append(button('Nascondi',`Nascondi ${name}`,()=>{if(confirm('Nascondere questa registrazione Polar? Gli originali restano nell\'archivio.'))onHide(id);}));
   return li;
  }));
 }
 // Un canale mai visto compare già scelto.
 function meet(){
  const added=labels().filter(l=>l.startsWith('sensor:')&&!order.includes(l));
  if(!added.length)return;
  for(const label of added){order.push(label);shown.add(label);}
  save();
 }
 function sensors(){
  $('night-sensors').hidden=!night.sensors.length;
  $('sensor-list').replaceChildren(...night.sensors.map(recording=>{
   const {id,start,end,zone,shift,source,anchor,channels,events,warnings,offset,change,pauses={count:0,list:[]}}=recording,name=`${source.name} delle ${clock(start)}`;
   const origin=anchor.kind==='manual'?'ora inserita a mano':anchor.deviationMs?`le due ore del logger differiscono di ${number(anchor.deviationMs)} ms`:'';
   const summary=channels.map(c=>`${c.name}: media ${number(c.summary.mean)} ${unitName(c.unit)}`+(c.summary.excluded?`, ${c.summary.excluded} campioni esclusi`:'')+(c.problemCount?`, ${c.problemCount} righe scartate o illeggibili`:''));
   const more=pauses.count>pauses.list.length?`pause: ${pauses.count}, in elenco le prime ${pauses.list.length}`:'';
   const li=item([source.name,`${clock(start)} - ${clock(end)}`,`fuso ${change?.zone??zone}`,shiftText(shift),offsetText(offset),clockText(change),origin,...summary,more,...warnings].filter(Boolean).join(' · ')+' ');
   timing(li,recording,name);
   li.append(button('Nascondi',`Nascondi ${name}`,()=>{if(confirm('Nascondere questa registrazione? Gli originali restano nell\'archivio.'))onHide(id);}));
   // Eventi e pause, in ordine di tempo: ognuno porta ai due minuti attorno.
   const jumps=[...events.map(e=>[e.time,eventOf(e)]),...pauses.list.map(p=>[p.start,`pausa di ${number((p.end-p.start)/1000)} s`])].sort(([a],[b])=>a-b);
   if(jumps.length){
    const list=document.createElement('ul');list.className='sensor-events';
    list.append(...jumps.map(([time,text])=>item(button(`${clock(time)} · ${text}`,'',()=>go(time-60000,120000)))));
    li.append(list);
   }
   return li;
  }));
 }
 // Gli eventi del ventilatore stanno su tutti i grafici, quelli di un sensore solo sui suoi.
 const marksOf=name=>night.sensors.filter(r=>r.channels.some(c=>name===`sensor:${c.unit}:${c.name}`)).flatMap(r=>r.events);
 function events(){
  $('events-note').textContent=!night.events?'Eventi non disponibili.':night.partialEvents?'Elenco incompleto: mancano gli eventi di una parte della notte.':night.events.length?'':'Nessun evento registrato.';
  $('events').replaceChildren(...(night.events??[]).map(({time,duration,text})=>
   item(button(`${clock(time)} · ${eventName(text)}${duration?` · ${number(duration)} s`:''}`,'',()=>go(time-60000,120000)))));
 }

 // Dal catalogo: la notte intera, qualunque sia lo zoom.
 function stats(){
  const list=Object.entries(night.stats),values=c=>$('stats-zeros').checked&&c.withoutZeros!==undefined?c.withoutZeros:c.all;
  $('night-stats').hidden=!list.length;
  $('stats').tBodies[0].replaceChildren(...list.map(([name,c])=>row('td',[nameOf(name),unitName(c.unit),...['min','med','p95','p995','mean'].map(k=>number(values(c)?.[k]))])));
 }
 // Totale e componenti salvati. Si riscrivono quando arrivano.
 function figures(){
  const found=glasgow(key,night.revision),ok=found?.status==='ok';
  figured=found;
  $('night-glasgow').hidden=false;
  $('glasgow-note').textContent=glasgowNote(found);
  $('glasgow-parts').hidden=!ok;$('glasgow-breaths').hidden=true;$('glasgow-breaths-note').textContent='';
  $('glasgow').tBodies[0].replaceChildren(...ok?COMPONENTS.map(([name,label])=>row('td',[label,number(found.components[name])])):[]);
 }
 // I difetti di ogni inspirazione non sono salvati: si ricalcolano, dopo i grafici.
 async function breaths(signal){
  if(signal.aborted||figured?.status!=='ok')return;
  let found;
  try{found=await ask(signal,'getGlasgowDetail',key);}
  catch(e){found={reason:e.message};}
  if(signal.aborted)return;
  // Un import da un'altra scheda durante la lettura.
  const {stats,reason}=found.revision===undefined||found.revision===night.revision?found:{reason:glasgowNote({outdated:true})};
  $('glasgow-breaths').hidden=!stats;
  $('glasgow-breaths-note').textContent=stats?'':`Statistiche per respiro non disponibili: ${glasgowText(reason)}`;
  if(stats)$('glasgow-breaths').tBodies[0].replaceChildren(row('td',['Difetti per inspirazione',...['min','med','p95','p995','mean'].map(k=>number(stats[k]))]));
 }
 // Il riepilogo della notte, o perché manca.
 function glasgowNote(found){
  if(found?.outdated)return 'L\'archivio è cambiato in un\'altra scheda: ricarica la pagina per vedere Glasgow.';
  if(night.vendor==='Philips')return 'Glasgow non disponibile: richiede il flusso ResMed a 25 Hz, quello Philips è a 5 Hz.';
  if(found===null)return 'Glasgow non disponibile: '+glasgowText('High-resolution flow unavailable. Import BRP EDF data.');
  if(!found)return 'Glasgow in calcolo.';
  if(found.error)return 'Glasgow non calcolato. '+found.error;
  const warnings=found.warnings.map(glasgowText).join(' ');
  if(found.status!=='ok')return `Glasgow non disponibile: ${glasgowText(found.reason)} ${warnings}`.trim();
  return `Glasgow ${number(found.overall)} su 9 · ${found.inspirations} inspirazioni · analizzate ${duration(found.seconds/3600)} di ${duration(night.usage)} di uso. ${warnings}`.trim();
 }
 function clearSettings(note){
  $('settings-note').textContent=note;$('raw-settings').hidden=true;
  for(const id of ['settings','raw-table'])$(id).tBodies[0].replaceChildren();
 }
 // Dopo i grafici, per non farli aspettare.
 async function settings(signal){
  if(signal.aborted)return;
  clearSettings('Lettura delle impostazioni.');
  let found;
  try{found=await ask(signal,'getSettings',key);}
  catch(e){if(!signal.aborted)clearSettings(`Impostazioni non lette. ${e.message}`);return;}
  if(!found)return clearSettings('Impostazioni non disponibili per questa notte.');
  $('settings-note').textContent=found.vendor!=='Philips'?'':(found.sessions.length>1?'Impostazioni dell\'ultima sessione: le altre sono nell\'elenco completo. ':'')
   +'Le perdite totali comprendono lo sfiato della maschera. La pressione Flex è una media, non un\'EPAP misurata.';
  $('settings').tBodies[0].replaceChildren(...settingRows(found).map(r=>row('td',r)));
  $('raw-table').tBodies[0].replaceChildren(...rawRows(found).map(r=>row('td',r)));
  $('raw-settings').hidden=false;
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
 // I due CSV di un grafico. L'esportazione finisce con la notte da cui è partita.
 function exporter(name){
  const bar=document.createElement('p'),note=document.createElement('span');
  bar.className='export';note.role='status';
  let stop=null;
  const run=async whole=>{
   const wanted=key,{signal}=opening,range=whole?[null,null]:[view.start,view.end];
   const file=`${wanted}_${nameOf(name)}_${whole?'intero':'finestra'}`.replace(/[^\p{L}\p{N}-]+/gu,'_')+'.csv';
   let handle=null;
   // Va chiesto subito, finché vale il clic.
   if(window.showSaveFilePicker){
    try{handle=await showSaveFilePicker({suggestedName:file,types:[{description:'CSV',accept:{'text/csv':['.csv']}}]});}
    catch(e){if(e.name!=='AbortError')note.textContent=e.message;return;}
    if(signal.aborted)return removeEmpty(handle);
   }
   stop=new AbortController();
   const both=AbortSignal.any([signal,stop.signal]);
   starters.forEach(b=>{b.disabled=true;});cancel.hidden=false;
   note.textContent='Scrittura del CSV.';
   try{
    const {rows,partial,blob}=await ask(both,'exportSignal',wanted,name,...range,handle,done=>{note.textContent=`Scrittura del CSV: ${Math.floor(done*100)}%.`;});
    if(blob){
     const link=document.createElement('a'),url=URL.createObjectURL(blob);
     link.href=url;link.download=file;link.click();
     setTimeout(()=>URL.revokeObjectURL(url),60000);
    }
    note.textContent=`CSV ${blob?'pronto':'salvato'}: ${number(rows)} righe.`+(partial?' Attenzione: mancano dati di questo segnale, il file può essere incompleto.':'');
   }catch(e){
    note.textContent=stop.signal.aborted?'Esportazione annullata.':!signal.aborted?`CSV non scritto. ${e.message}`:key===wanted?'Esportazione interrotta: la notte è stata riletta.':'';
   }
   starters.forEach(b=>{b.disabled=false;});cancel.hidden=true;
  };
  const starters=[['CSV della finestra',false],['CSV del segnale intero',true]].map(([text,whole])=>button(text,`${text}: ${nameOf(name)}`,()=>run(whole)));
  const cancel=button('Annulla',`Annulla l'esportazione: ${nameOf(name)}`,()=>stop.abort());
  cancel.hidden=true;
  bar.append(...starters,cancel,note);
  return {bar,clear(){note.textContent='';}};
 }
 function card(name){
  if(cards.has(name))return cards.get(name);
  const element=document.createElement('section'),header=document.createElement('header'),title=document.createElement('h3'),handle=document.createElement('span');
  const handlers={onZoom:(from,to)=>go(from,to-from),onPan:start=>go(start,view.end-view.start,false),onCursor:time=>{cursor=time;follow();},onNote:time=>notes.add(time,time)},plot=name===GLASGOW?createGlasgowPlot({...handlers,choice,onChoice(){save();drawGlasgow();}}):createPlot(handlers);
  const step=(text,label,by)=>{const b=button(text,`${label}: ${nameOf(name)}`,()=>{const list=visible();move(name,list[list.indexOf(name)+by]);b.focus();});return b;};
  element.className='signal';element.dataset.signal=name;
  handle.className='handle';handle.textContent='::';handle.ariaHidden='true';handle.title='Trascina per riordinare';handle.draggable=true;
  handle.ondragstart=e=>{dragged=name;e.dataTransfer.setData('text/plain',name);e.dataTransfer.effectAllowed='move';};
  handle.ondragend=()=>{dragged=null;$('plots').querySelector('.target')?.classList.remove('target');};
  element.ondragover=e=>{if(dragged){e.preventDefault();element.classList.add('target');}};
  element.ondragleave=e=>{if(!element.contains(e.relatedTarget))element.classList.remove('target');};
  element.ondrop=e=>{if(!dragged)return;e.preventDefault();element.classList.remove('target');move(dragged,name);};
  header.append(handle,title,step('↑','Sposta su',-1),step('↓','Sposta giù',1));const csv=name===GLASGOW?null:exporter(name);element.append(header,plot.element,...csv?[csv.bar]:[]);
  cards.set(name,{element,plot,title,csv});
  return cards.get(name);
 }
 function arrange(){
  const list=visible();
  $('plots').replaceChildren(...list.map(name=>{
   const {element,title,plot}=card(name);
   // Tornando visibile non mostra l'intervallo di quando era stato tolto.
   if(!element.isConnected)plot.clear();
   title.textContent=`${nameOf(name)} (${unitName(unitOf(name))})`;
   element.querySelector('.legend')?.remove();
   if(pressures(name)){
    const legend=document.createElement('p');legend.className='legend';
    legend.append(...[[PRESSURES[name],'curve'],['EPAP','epap']].map(([text,color])=>{const span=document.createElement('span');span.className=color;span.textContent=text;return span;}));
    plot.element.before(legend);
   }
   return element;
  }));
  if(!list.length)$('plots').textContent='Scegli almeno un segnale.';
 }

 function go(start,span,remember=true){
  const total=night.end-night.origin;
  if(remember){history.push(view);history=history.slice(-50);}
  span=Math.min(total,Math.max(SHORTEST,span));start=Math.max(night.origin,Math.min(night.end-span,start));
  view={start,end:start+span};
  $('goto-note').textContent='';
  const whole=span===total,fixed=[...$('span').options].some(o=>Number(o.value)*1000===span);
  $('span').value=whole?'all':fixed?String(span/1000):'custom';
  $('range').textContent=`${clock(start,span<10000)} - ${clock(view.end,span<10000)}`;
  $('undo-zoom').disabled=!history.length;$('earlier').disabled=start<=night.origin;$('later').disabled=view.end>=night.end;
  return draw();
 }
 const whole=()=>{if(view&&view.end-view.start<night.end-night.origin)go(night.origin,Infinity);};
 const shift=by=>go(view.start+by*.8*(view.end-view.start),view.end-view.start,false);
 // I grafici cambiano insieme, quando ci sono tutti. Una richiesta nuova annulla quella in corso.
 async function draw(){
  drawing.abort();
  width=$('plots').clientWidth;
  if(!view||!width)return;
  const {signal}=drawing=new AbortController(),{start,end}=view,list=visible(),asked=needed(list),events=night.events??[];
  // I grafici sono larghi uguali. L'EPAP sovrapposta può non averne uno suo.
  const pixels=list.length?card(list[0]).plot.pixels:0;
  let windows;
  const none=note=>({lo:null,hi:null,segments:[],note});
  const read=name=>{
   if(name==='polar:ecg'&&end-start>ECG_LIMIT)return none('Ingrandisci fino a 10 minuti per vedere l\'ECG.');
   const found=ask(signal,'getSignalWindow',key,name,start,end,pixels);
   // Un originale di fascia o sensore che non si legge non toglie gli altri grafici.
   const what=name.startsWith('polar:')?'Dati Polar':name.startsWith('sensor:')?'Dati del sensore':null;
   return what?found.catch(e=>{if(signal.aborted)throw e;return none(`${what} non letti. ${e.message}`);}):found;
  };
  try{windows=await Promise.all(asked.map(read));}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;return;}
  // Anche se le risposte erano già arrivate tutte quando è stata annullata.
  if(signal.aborted)return;
  $('night-status').textContent='';
  const of=name=>windows[asked.indexOf(name)];
  for(const name of list)if(name!==GLASGOW)card(name).plot.show({start,end,window:of(name),overlay:pressures(name)?of(EPAP):null,events:[...events,...marksOf(name)],notes:marks});
  answered=null;follow();
  drawGlasgow();
 }
 // Dopo i segnali: la prima volta il dettaglio per respiro va calcolato, e non devono aspettarlo.
 async function drawGlasgow(){
  if(!view||!visible().includes(GLASGOW))return;
  // Il cambio di tipo non annulla la richiesta di prima: vale solo l'ultima.
  const mine=++turn,{signal}=drawing,{start,end}=view,{plot}=card(GLASGOW);
  let answer;
  if(figured?.status!=='ok')answer={note:glasgowNote(figured)};
  else try{
   const {bins,reason,revision}=await ask(signal,'getGlasgowBins',key,start,end,plot.columns(end-start));
   answer=revision!==night?.revision?{note:glasgowNote({outdated:true})}:bins?{bins}:{note:`Glasgow non disponibile: ${glasgowText(reason)}`};
  }catch(e){answer={note:`Glasgow non letto. ${e.message}`};}
  if(signal.aborted||mine!==turn)return;
  plot.show({start,end,...answer,events:night.events??[],notes:marks});
  answered=null;follow();
 }
 // Linea, ora e valori si spostano insieme, a risposta arrivata: mai il valore di un altro punto.
 // Una domanda per volta, poi solo l'ultima posizione.
 async function follow(){
  if(cursor===null){answered=null;for(const {plot} of cards.values())plot.cursor(null);return;}
  if(asking||cursor===answered)return;
  const time=answered=cursor,{signal}=opening;
  asking=true;
  const list=visible(),long=view.end-view.start>ECG_LIMIT,asked=needed(list).filter(name=>!(long&&name==='polar:ecg'));
  let samples=null;
  try{samples=await ask(signal,'getSamples',key,asked,time);}
  catch(e){if(!signal.aborted)$('night-status').textContent=e.message;}
  asking=false;
  if(!signal.aborted&&cursor!==null&&samples){
   const at=clock(time,view.end-view.start<60000);
   const value=name=>{
    const found=samples[asked.indexOf(name)],unit=unitOf(name);
    if(!asked.includes(name))return 'ingrandisci per leggere';
    return found?number(found.value)+(unit==='index'?'':' '+unitName(unit))+(found.excluded?' (escluso dal controllo di qualità)':''):'nessun dato';
   };
   for(const name of list)card(name).plot.cursor(time,name===GLASGOW?at:[at,...pressures(name)?[`${PRESSURES[name]} ${value(name)}`,`EPAP ${value(EPAP)}`]:[value(name)]].join(' · '));
  }
  follow();
 }

 function close(){wipe();key=null;$('night').hidden=true;onClose();}
 $('night-close').onclick=close;
 // Senza segnali vale la notte intera, o il mezzogiorno del suo giorno.
 $('note-add').onclick=()=>{const noon=Date.parse(key+'T12:00:00Z'),start=view?.start??night.origin??noon;notes.add(start,view?.end??night.end??start);};
 $('night-exclude').onclick=()=>{if(confirm(`Escludere la notte del ${key}? Non comparirà più, nemmeno reimportando la scheda SD. I suoi dati restano nell'archivio e puoi ripristinarla dalla pagina iniziale.`))onExclude(key);};
 $('night-previous').onclick=()=>open(keys[keys.indexOf(key)-1]);
 $('night-next').onclick=()=>open(keys[keys.indexOf(key)+1]);
 $('align-offset').onchange=()=>{if(aligning)lookAlignment();};
 $('align-cancel').onclick=()=>closeAlignment()?.focus();
 $('align-confirm').onclick=async()=>{
  // Un secondo clic salverebbe due volte.
  $('align-confirm').disabled=true;
  await apply(aligning.id,{offset:milliseconds($('align-offset')),night:$('align-night').value});
  if(aligning)$('align-confirm').disabled=false;
 };
 $('stats-zeros').onchange=stats;
 $('span').onchange=()=>go(view.start,$('span').value==='all'?Infinity:$('span').value*1000);
 $('earlier').onclick=()=>shift(-1);
 $('later').onclick=()=>shift(1);
 // L'ora dell'apparecchio: prima dell'inizio della notte vuol dire il giorno dopo. Dalla notte intera si stringe a dieci minuti.
 $('goto').onsubmit=e=>{
  e.preventDefault();
  const {origin,end}=night,[h,m,s=0]=$('goto-time').value.split(':').map(Number),day=new Date(origin);
  let time=day.setUTCHours(h,m,s,0);
  if(time<origin)time+=86400000;
  if(time>end)return void($('goto-note').textContent=`L'orario non rientra in questa notte: va dalle ${clock(origin)} alle ${clock(end)}.`);
  const shown=view.end-view.start,span=shown===end-origin?600000:shown;
  go(time-span/2,span);
 };
 $('undo-zoom').onclick=()=>{const {start,end}=history.pop();go(start,end-start,false);};
 document.addEventListener('keydown',e=>{
  // Nel modulo di una nota e nei lettori i tasti restano loro.
  if(!view||e.altKey||e.ctrlKey||e.metaKey||e.defaultPrevented||document.querySelector('dialog[open]')||e.target.closest?.('audio,video'))return;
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
  // Arrivano i risultati di tutte le notti: si ridisegna solo se è cambiato quello di questa.
  glasgow(){if(!night||glasgow(key,night.revision)===figured)return;figures();drawGlasgow();breaths(opening.signal);},
  // Notti nell'archivio dopo un avvio o un import. Quella aperta si rilegge.
  async load(list){
   keys=list;
   if(key===null)return;
   if(!keys.includes(key))return close();
   // Durante la lettura i comandi spariscono e perdono il fuoco: si restituisce, o va al titolo se non si può più.
   const focused=document.activeElement;
   await open(key,false,held);
   if([document.body,focused].includes(document.activeElement))(focused.isConnected&&!focused.disabled?focused:$('night-title')).focus();
  }
 };
}
