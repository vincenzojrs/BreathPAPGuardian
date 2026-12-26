// SPDX-License-Identifier: GPL-3.0-or-later
// Riquadro del backup: una copia cifrata a parte, e il ripristino in un archivio vuoto (ADR 0007).
import {openSource} from '../archive/backup.js';
import {loadKey} from '../archive/keys.js';
import {askKey,newKey,button} from './keys.js';

const $=id=>document.getElementById(id);
const when=iso=>new Date(iso).toLocaleString('it-IT',{dateStyle:'medium',timeStyle:'short'});
const size=bytes=>`${Math.max(1,Math.ceil(bytes/1e6)).toLocaleString('it-IT')} MB`;
const element=(name,text)=>{const found=document.createElement(name);found.textContent=text;return found;};
const nightsText=n=>n===1?'1 notte':`${n} notti`;
// Il file provvisorio dello ZIP (app/backup-worker.js).
// Si toglie solo se nessuna scheda ne sta mostrando il collegamento.
const ZIP_LOCK='sleep-guardian:zip';
const dropZip=()=>navigator.locks.request(ZIP_LOCK,{ifAvailable:true},async lock=>{
 if(lock)await (await navigator.storage.getDirectory()).removeEntry('backup.zip');
}).catch(()=>{});

export async function createBackupPanel({archive,busy,done,failed}){
 const panel=$('backup');
 const state=async()=>archive.folder?(await fetch('/api/status',{headers:{'X-Sleep-Guardian':'1'}})).json():{};
 const {picker,docker}=await state();
 // Con il server sul Mac si scrive in una cartella; altrove in un file ZIP.
 const toFolder=!!picker&&!docker;
 // worker: un lavoro in corso. form: c'è un modulo aperto, niente lo ridisegna.
 let worker=null,form=false,target=null;
 await dropZip();

 const say=text=>$('backup-status').textContent=text;
 const clear=()=>{for(const id of ['backup-actions','backup-versions','backup-missing'])$(id).replaceChildren();};
 const actions=(...list)=>$('backup-actions').replaceChildren(...list.filter(Boolean));
 const back=()=>button('Annulla',render);
 // Lo ZIP è uno solo: chi lo prepara lo tiene finché ne mostra il collegamento.
 let release=async()=>{};
 const takeZip=()=>new Promise(resolve=>{
  const held=navigator.locks.request(ZIP_LOCK,{ifAvailable:true},lock=>{
   if(!lock)return resolve(false);
   return new Promise(done=>{release=()=>{done();return held;};resolve(true);});
  });
 });
 const free=async()=>{
  if(archive.folder)return (await state()).free;
  const {quota,usage}=await navigator.storage.estimate();
  return quota-usage;
 };
 const room=(needed,available)=>`Spazio richiesto: al massimo ${size(needed)}. Libero: ${size(available)}.`
  +(needed>available?' Potrebbe non bastare.':'');

 async function render(){
  if(worker)return;
  release();clear();form=false;
  let data;
  try{data=await archive.getRevision()>0;}catch(e){return say(e.message);}
  say(data?'Il ripristino vale solo per un archivio vuoto: per provarlo usa un altro profilo del browser, o sul Mac un\'altra cartella dati (--data-dir).'
   :'Archivio vuoto: puoi ripristinare un backup.');
  if(data)return actions(button('Crea backup',start));
  const pick=(text,folder)=>{
   const input=document.createElement('input');input.type='file';input.id=folder?'backup-folder':'backup-zip';
   if(folder){input.webkitdirectory=true;input.multiple=true;}else input.accept='.zip';
   const label=element('label',text+' ');label.append(input);
   input.onchange=()=>open([...input.files].map(file=>({path:file.webkitRelativePath||file.name,file})));
   return label;
  };
  actions(pick('Ripristina da un file ZIP',false),pick('oppure da una cartella',true));
 }

 // Un lavoro nel worker, con "Annulla".
 async function call(message,text){
  // Prima il worker: il proprio riquadro non si disattiva, ha "Annulla".
  const mine=worker=new Worker(new URL('backup-worker.js',import.meta.url),{type:'module'});
  busy();
  clear();say(text+' Tieni aperta la pagina.');
  actions(button('Annulla',()=>mine.postMessage({cancel:true})));
  try{
   return await new Promise((resolve,reject)=>{
    mine.onerror=e=>reject(Error(e.message||'Operazione non avviata.'));
    mine.onmessage=({data:{progress,result,error}})=>{
     if(progress)say(`${text} File ${progress.done+1} di ${progress.total}. Tieni aperta la pagina.`);
     else if(result)resolve(result);else reject(Object.assign(Error(error.message),error));
    };
    mine.postMessage(message);
   });
  }finally{mine.terminate();worker=null;clear();}
 }

 // Dopo un errore o un annullamento: il messaggio resta nel riquadro, con il modo di ricominciare.
 function stopped(e){
  release();
  const text=e.code==='STOPPED'?'Annullato: niente è cambiato.':e.message;
  failed(text);form=true;say(text);actions(button('Chiudi',render));
 }

 async function start(){
  form=true;
  try{
   let available;
   if(toFolder){
    say('Scegli la cartella del backup nella finestra del Mac.');
    const chosen=await archive.backup.choose();
    if(!chosen.folder)return render();
    available=chosen.free;target=chosen.folder;
   }else{
    // Lo ZIP si prepara nel browser, anche quando l'archivio sta sul server (Docker).
    const {quota,usage}=await navigator.storage.estimate();
    available=quota-usage;
   }
   clear();
   say(`${toFolder?'Backup nella cartella scelta.':'Backup in un file ZIP da scaricare.'} ${room(await archive.backup.estimate(),available)}`);
   actions(button('Avvia il backup',withKey),back());
  }catch(e){form=true;say(e.message);actions(button('Chiudi',render));}
 }

 // La chiave dell'archivio: quella che c'è, da riscrivere se manca su questo dispositivo, o una nuova.
 async function withKey(){
  const header=await archive.backup.header();
  if(!header)return newKey({say,actions,prefix:'backup',cancel:back(),async confirmed(created){await archive.backup.connect(created);await create(created);}});
  if(await loadKey(header.id))return create(header);
  askKey({say,actions,prefix:'backup',header,cancel:back(),opened:()=>create(header)});
 }

 async function create(header){
  try{
   await release();
   if(!toFolder&&!await takeZip())throw Error('C\'è già un file ZIP pronto in un\'altra scheda: chiudilo lì e riprova.');
   const found=await call({action:'create',header,zip:!toFolder,folder:target},'Backup in corso.');
   const text=`Backup completato: ${nightsText(found.nights)}.`;
   await done(text);
   form=true;say(text);
   $('backup-missing').replaceChildren(...found.missing.map(m=>element('li',`Perso e non nel backup: ${m.path}. ${m.message}`)));
   if(found.file){
    const link=element('a','Scarica il file ZIP');
    link.href=URL.createObjectURL(found.file);link.download=`sleep-guardian-backup-${new Date().toISOString().slice(0,10)}.zip`;
    actions(link,button('Chiudi',render));link.click();
   }else actions(button('Chiudi',render));
  }catch(e){stopped(e);}
 }

 // Il ripristino: prima la chiave, poi le versioni tra cui scegliere.
 async function open(files){
  if(!files.length)return;
  form=true;
  try{
   const source=await openSource(files),header=JSON.parse(new TextDecoder().decode(await source.read('archive.json')));
   clear();
   const list=()=>versions(files);
   if(await loadKey(header.id))return list();
   askKey({say,actions,prefix:'backup',header,cancel:back(),opened:list});
  }catch(e){say(e.message);actions(button('Chiudi',render));}
 }

 async function versions(files){
  try{
   const {versions:found}=await call({action:'versions',files},'Lettura del backup.');
   const available=await free();
   await done('');
   form=true;say(found.length?'Scegli la versione da ripristinare.':'Nel backup non c\'è nessuna versione.');
   $('backup-versions').replaceChildren(...found.map(version=>{
    if(version.broken)return element('li',`${version.created?`Versione del ${when(version.created)}`:'Versione illeggibile'}: incompleta, non si può ripristinare.`);
    const item=element('li',`${when(version.created)}, ${nightsText(version.nights.length)}, ${version.notes} note. ${room(version.size+(archive.folder?0:version.originals),available)} `);
    item.append(button('Ripristina questa versione',()=>restore(files,version.name)));
    return item;
   }));
   actions(back());
  }catch(e){stopped(e);}
 }

 async function restore(files,name){
  try{
   await call({action:'restore',files,name},'Ripristino in corso.');
   form=false;
   await done('Archivio ripristinato.');
  }catch(e){stopped(e);}
 }

 await render();
 return {
  resume(){if(!form)render();},
  // Durante il proprio lavoro il riquadro resta attivo: c'è "Annulla".
  disabled(value){panel.disabled=value&&!worker;}
 };
}
