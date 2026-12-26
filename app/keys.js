// SPDX-License-Identifier: GPL-3.0-or-later
// La chiave di recupero nella pagina, per cartella sincronizzata e backup: crearla o riscriverla.
import {createKeys,unlock} from '../archive/seal.js';
import {saveKey} from '../archive/keys.js';

function control(name,text){const found=document.createElement(name);found.textContent=text;return found;}
export function button(text,onclick){const found=control('button',text);found.type='button';found.onclick=onclick;return found;}
function entry(prefix,text){
 const field=document.createElement('input');field.id=prefix+'-key';field.size=72;field.autocomplete='off';field.spellcheck=false;
 const label=control('label',text);label.append(field);
 return {field,label};
}

// Chiede la chiave di un archivio che c'è già. opened(master): cosa farne.
export function askKey({say,actions,prefix,header,opened,cancel}){
 say('Scrivi la chiave di recupero di questo archivio.');
 const {field,label}=entry(prefix,'Chiave di recupero ');
 actions(label,button('Apri',async()=>{
  try{
   const master=await unlock(header,field.value);
   field.value='';
   await saveKey(header.id,master);
   await opened(master);
  }catch(e){say(e.message);}
 }),cancel);
}

// Un archivio nuovo: la chiave si mostra una volta e si fa riscrivere. confirmed(header, master): cosa farne.
export async function newKey({say,actions,prefix,confirmed,cancel}){
 const keys=await createKeys();
 say('Conserva questa chiave nel gestore di password o su carta, fuori dalla cartella. Senza, e senza questo dispositivo, i dati cifrati sono persi.');
 const shown=control('code',keys.recovery);shown.id=prefix+'-recovery';
 const {field,label}=entry(prefix,'Riscrivila per conferma ');
 actions(shown,label,button('Conferma',async()=>{
  try{
   const master=await unlock(keys.header,field.value);
   await saveKey(keys.header.id,master);
   await confirmed(keys.header,master);
  }catch(e){say(e.code==='WRONG_KEY'?'Non è la chiave mostrata: ricontrolla.':e.message);}
 }),cancel);
}
