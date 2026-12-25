// SPDX-License-Identifier: GPL-3.0-or-later
// Scelta di una registrazione Polar: anteprima, conferma della notte e import.
import {clock,duration,shiftText,polarText} from './format.js';
import {alignmentFields,offsetText,droppedText,changeText} from './alignment.js';

const $=id=>document.getElementById(id);
const ZONE='sleep-guardian:polar-zone';
const savedZone=()=>{try{return localStorage.getItem(ZONE)||'Europe/Rome';}catch{return 'Europe/Rome';}};

// run(worker, messaggio, avanzamento) -> risultato. busy(): inizia una scrittura. done(testo): finita; failed(testo): non riuscita.
export function createPolarImport({run,status,busy,done,failed}){
 // asked: le opzioni dell'anteprima che si vede, le stesse dell'import.
 let files=[],found=null,asked=null,turn=0;
 const inputs=[$('polar-files'),$('polar-folder')];
 const ask=(method,options,progress)=>run('polar-worker.js',{method,files,options},progress);
 const close=()=>{turn++;files=[];found=null;$('polar-preview').hidden=true;};
 // Durante l'import la scelta è fatta: non si annulla e non si cambia.
 const lock=value=>{for(const id of ['polar-confirm','polar-cancel','polar-zone','polar-night','polar-offset','polar-clock'])$(id).disabled=value;};

 const fields=alignmentFields('polar',()=>look());
 async function look(){
  const mine=++turn,options={zone:$('polar-zone').value.trim(),...fields.options()};
  found=null;$('polar-confirm').disabled=true;status('Lettura della registrazione Polar.');
  try{
   const read=await ask('previewPolar',options);
   if(mine!==turn)return;
   found=read;asked=options;
  }catch(e){if(mine===turn)status(polarText(e.message));return;}
  const {start,end,shift,change,offset,dropped,known,night,nights}=found,open=change&&!change.choice;
  $('polar-times').textContent=[`Orologio del ventilatore: dalle ${clock(start)} alle ${clock(end)}`,shiftText(shift),offsetText(offset),droppedText(dropped),
   open?changeText(change):'',known?`già collegata alla notte del ${known.night}: si aggiorna`:''].filter(Boolean).join(' · ');
  fields.show(found);
  const chosen=nights.some(n=>n.key===known?.night)?known.night:night;
  $('polar-night').replaceChildren(...nights.length?nights.map(n=>new Option(`${n.key} · in comune circa ${duration(n.overlapSeconds/3600)}`,n.key,n.key===chosen,n.key===chosen))
   :[new Option('nessuna notte si sovrappone','')]);
  $('polar-confirm').disabled=!nights.length||!!open;status('');
 }
 for(const input of inputs)input.onchange=()=>{
  if(!input.files.length)return;
  files=[...input.files];input.value='';lock(false);
  $('polar-zone').value=savedZone();$('polar-times').textContent='';$('polar-night').replaceChildren();$('polar-preview').hidden=false;fields.reset();
  look();
 };
 $('polar-zone').onchange=look;
 $('polar-cancel').onclick=()=>{close();status('');};
 $('polar-confirm').onclick=async()=>{
  const night=$('polar-night').value,zone=found.zone;
  busy();lock(true);
  try{
   await ask('importPolar',{...asked,zone,night},({done,total})=>status(`Import Polar: file ${done+1} di ${total}. Tieni aperta la pagina.`));
   try{localStorage.setItem(ZONE,zone);}catch{}
   close();
   await done(`Registrazione Polar collegata alla notte del ${night}.`);
  }catch(e){lock(false);failed(polarText(e.message));}
 };
 return {disabled(value){for(const input of inputs)input.disabled=value;}};
}
