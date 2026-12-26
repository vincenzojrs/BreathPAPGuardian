// SPDX-License-Identifier: GPL-3.0-or-later
// Dati di un sensore esterno: anteprima, mappatura di colonne e unità, conferma dei canali e import.
import {clock,duration,number,shiftText} from './format.js';
import {alignmentFields,offsetText,droppedText,changeText} from './alignment.js';

const $=id=>document.getElementById(id);
const KINDS={manifest:'Registrazione con manifest',logger:'CSV del logger',plain:'CSV'};
const item=text=>{const li=document.createElement('li');li.textContent=text;return li;};

// run(worker, messaggio, avanzamento) -> risultato. busy(): inizia una scrittura. done(testo): finita; failed(testo): non riuscita.
export function createSensorImport({run,status,busy,done,failed}){
 // current: ciò che si vede corrisponde a ciò che si salverebbe.
 let files=[],found=null,turn=0,current=false,edits=new Map();
 const inputs=[$('sensor-files'),$('sensor-folder')];
 const ask=(method,options,progress)=>run('polar-worker.js',{method,files,options},progress);
 const close=()=>{turn++;files=[];found=null;$('sensor-preview').hidden=true;};
 // Durante l'import la scelta è fatta: non si annulla e non si cambia.
 const lock=value=>{$('sensor-preview').disabled=value;};
 const show=(id,value)=>{$(id+'-field').hidden=!value;};

 // Ciò che si è scritto: vale dalla seconda anteprima.
 function options(){
  if(!found){const zone=$('sensor-zone').value.trim();return {...(zone&&{zone}),...fields.options()};}
  const zone=$('sensor-zone').value.trim(),start=$('sensor-start').value,rate=$('sensor-rate').value;
  return {zone,...fields.options(),...(start&&{start:Date.parse(start+'Z')}),...(found.kind!=='manifest'&&{rate:Number(rate)>0?Number(rate):null}),
   ...(found.kind==='plain'&&{time:{column:$('sensor-time').value,unit:$('sensor-time-unit').value}})};
 }
 const fields=alignmentFields('sensor',()=>look());
 async function look(){
  const mine=++turn,asked=options();
  current=false;
  $('sensor-confirm').disabled=true;status('Lettura dei dati del sensore.');
  try{
   const read=await ask('previewSensor',asked);
   if(mine!==turn)return;
   found=read;current=true;render();status('');
  }catch(e){if(mine===turn)status(e.message);}
 }
 function channelRow(c){
  const edit=edits.get(c.column)??{checked:!c.error,name:c.name,unit:c.unit};
  edits.set(c.column,edit);
  const tr=document.createElement('tr'),cells=[0,1,2,3].map(()=>tr.appendChild(document.createElement('td')));
  const check=document.createElement('input'),label=document.createElement('label'),name=document.createElement('input'),unit=document.createElement('input');
  check.type='checkbox';check.checked=edit.checked&&!c.error;check.disabled=!!c.error;check.onchange=()=>{edit.checked=check.checked;ready();};
  label.append(check,c.column);cells[0].append(label);
  for(const [input,key,text,cell] of [[name,'name','Nome',cells[1]],[unit,'unit','Unità',cells[2]]]){
   input.value=edit[key];input.ariaLabel=`${text} del canale ${c.column}`;input.disabled=!!c.error;input.oninput=()=>{edit[key]=input.value;ready();};cell.append(input);
  }
  const {count,excluded,absent,min,max}=c.summary;
  cells[3].append(c.error??`${count} campioni da ${number(min)} a ${number(max)}`+(excluded?`, ${excluded} esclusi`:'')+(absent?`, ${absent} assenti`:''));
  if(c.problemCount){
   const list=document.createElement('ul');list.className='warning';
   list.append(...c.problems.map(p=>item(`${p.file?p.file+', ':''}riga ${p.line}: ${p.message}`)));
   if(c.problemCount>c.problems.length)list.append(item(`Altri ${c.problemCount-c.problems.length} problemi.`));
   cells[3].append(list);
  }
  return tr;
 }
 const selected=()=>(found?.channels??[]).filter(c=>!c.error&&edits.get(c.column).checked)
  .map(c=>({column:c.column,name:edits.get(c.column).name.trim()||c.column,unit:edits.get(c.column).unit.trim()}));
 const open=()=>!!found.change&&!found.change.choice;
 function ready(){$('sensor-confirm').disabled=!current||!found.nights.length||open()||!selected().length;}
 function render(){
  const {kind,zone,start,end,shift,anchor,needsStart,warnings,events,pauses,channels,nights,night,known,columns,time,change,offset,dropped}=found;
  const manual=anchor.kind==='manual';
  $('sensor-times').textContent=[KINDS[kind],
   needsStart?'manca l\'ora: scrivi quando è iniziata la registrazione':start===null?'nessun campione leggibile':`orologio del ventilatore: dalle ${clock(start)} alle ${clock(end)}`,
   shiftText(shift),offsetText(offset),droppedText(dropped),open()?changeText(change):'',
   !needsStart&&manual?'ora inserita a mano':'',
   anchor.deviationMs?`le due ore del logger differiscono di ${number(anchor.deviationMs)} ms: vale la prima`:'',
   events?`eventi: ${events}`:'',
   pauses.count?`pause: ${pauses.count}`:'',
   known?`già collegata alla notte del ${known.night}: si aggiorna`:''].filter(Boolean).join(' · ');
  fields.show(found);
  $('sensor-warnings').replaceChildren(...warnings.map(item));
  show('sensor-zone',!manual);show('sensor-start',manual);show('sensor-rate',kind!=='manifest');show('sensor-time',kind==='plain');show('sensor-unit',kind==='plain');
  $('sensor-zone').value=zone;
  if(kind!=='manifest')$('sensor-rate').value=channels[0]?.rate??'';
  if(kind==='plain'){$('sensor-time').replaceChildren(...columns.map(c=>new Option(c,c,false,c===time.column)));$('sensor-time-unit').value=time.unit;}
  $('sensor-channels').tBodies[0].replaceChildren(...channels.map(channelRow));
  const chosen=nights.some(n=>n.key===known?.night)?known.night:night;
  $('sensor-night').replaceChildren(...nights.length?nights.map(n=>new Option(`${n.key} · in comune circa ${duration(n.overlapSeconds/3600)}`,n.key,n.key===chosen,n.key===chosen))
   :[new Option(needsStart?'scrivi prima l\'ora di inizio':'nessuna notte si sovrappone','')]);
  ready();
 }
 for(const input of inputs)input.onchange=()=>{
  if(!input.files.length)return;
  files=[...input.files];input.value='';found=null;current=false;edits=new Map();lock(false);
  for(const id of ['sensor-zone','sensor-start','sensor-rate'])$(id).value='';
  $('sensor-times').textContent='';$('sensor-warnings').replaceChildren();$('sensor-channels').tBodies[0].replaceChildren();$('sensor-night').replaceChildren();
  $('sensor-preview').hidden=false;show('sensor-zone',true);fields.reset();
  look();
 };
 for(const id of ['sensor-zone','sensor-start','sensor-rate','sensor-time','sensor-time-unit'])$(id).onchange=look;
 $('sensor-cancel').onclick=()=>{close();status('');};
 $('sensor-confirm').onclick=async()=>{
  const night=$('sensor-night').value,chosen={...options(),night,channels:selected()};
  busy();lock(true);
  try{
   await ask('importSensor',chosen,({done,total})=>status(`Import del sensore: file ${done+1} di ${total}. Tieni aperta la pagina.`));
   close();
   await done(`Dati del sensore collegati alla notte del ${night}.`);
  }catch(e){lock(false);failed(e.message);}
 };
 return {disabled(value){for(const input of inputs)input.disabled=value;}};
}
