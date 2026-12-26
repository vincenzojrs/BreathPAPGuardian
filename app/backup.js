// SPDX-License-Identifier: GPL-3.0-or-later
// Riquadro del backup indipendente: salvarlo in una cartella a parte e ripartire da lì (ADR 0007).
import {createKeys,unlock} from '../archive/seal.js';
import {saveKey,loadKey} from '../archive/keys.js';
import {directoryTarget} from '../archive/backup.js';

const $=id=>document.getElementById(id);
const when=iso=>new Date(iso).toLocaleString('it-IT',{dateStyle:'medium',timeStyle:'medium'});
const size=bytes=>bytes>=1e9?(bytes/1e9).toLocaleString('it-IT',{maximumFractionDigits:1})+' GB':Math.ceil(bytes/1e6).toLocaleString('it-IT')+' MB';
const element=(name,text)=>{const found=document.createElement(name);found.textContent=text;return found;};
function button(text,onclick){const b=element('button',text);b.type='button';b.onclick=onclick;return b;}
const parse=bytes=>{try{return JSON.parse(new TextDecoder().decode(bytes));}catch{throw Error('L\'intestazione del backup (archive.json) non si legge.');}};

export async function createBackupPanel({archive,busy,done,failed}){
 const {backup}=archive;
 // form: c'è una scelta aperta, e niente la ridisegna. worker: un lavoro in corso.
 let worker=null,form=false,running=false;
 const say=text=>{$('backup-status').textContent=text;};
 const actions=(...list)=>$('backup-actions').replaceChildren(...list.filter(Boolean));
 const problems=list=>$('backup-problems').replaceChildren(...list.map(text=>element('li',text)));

 function call(action,message,onProgress){
  const mine=worker=new Worker(new URL('backup-worker.js',import.meta.url),{type:'module'});
  return new Promise((resolve,reject)=>{
   mine.onerror=e=>reject(Error(e.message||'Operazione non avviata.'));
   mine.onmessage=({data})=>{
    if(data.progress)onProgress?.(data.progress);
    else if(data.error)reject(Object.assign(Error(data.error.message),data.error));
    else resolve(data.result);
   };
   mine.postMessage({action,...message});
  }).finally(()=>{mine.terminate();worker=null;});
 }

 async function render(text){
  form=false;
  let free,revision;
  try{[{free},revision]=await Promise.all([backup.info(),archive.getRevision()]);}
  catch(e){
   if(form||running)return;
   say(text&&text!==e.message?`${text} ${e.message}`:e.message);actions(button('Riprova',()=>{problems([]);render();}));
   return;
  }
  // Intanto si è aperta una scelta: non si ridisegna.
  if(form||running)return;
  const room=` Spazio libero per l'archivio: ${size(free)}.`;
  if(revision){
   const can=backup.choose||window.showDirectoryPicker;
   say((text??(can?'Una copia cifrata a parte, meglio su un disco esterno.':'Questo browser non può scrivere in una cartella: per fare un backup usa Chrome o Edge.'))+room);
   actions(can&&button('Scegli dove salvare',attempt(choose)));
   return;
  }
  say((text??'L\'archivio è vuoto: puoi ripartire da un backup, o da una cartella sincronizzata.')+room);
  const input=document.createElement('input');input.type='file';input.webkitdirectory=true;input.multiple=true;input.id='backup-folder';
  input.onchange=()=>attempt(restore)([...input.files].map(file=>({path:file.webkitRelativePath,file})));
  const label=element('label','Cartella del backup ');label.append(input);
  actions(label);
 }
 const cancel=()=>button('Annulla',()=>{problems([]);render();});
 // Una scelta alla volta; un errore si mostra e si torna all'inizio.
 const attempt=run=>async(...args)=>{
  if(worker||running)return;
  form=true;problems([]);
  try{await run(...args);}
  catch(e){
   if(e.name==='AbortError')return render();
   problems([e.message]);await render();
  }
 };

 // Un lavoro lungo: ferma le altre scritture, si può annullare, poi la pagina si rilegge.
 async function work(action,message,progressText,finish){
  running=true;busy();problems([]);
  const stop=button('Annulla',()=>{stop.disabled=true;say('Annullamento in corso.');worker?.postMessage({cancel:true});});
  actions(stop);say('In corso: tieni aperta la pagina.');
  let text,errors=[];
  try{
   const result=await call(action,message,({done,total})=>{if(!stop.disabled)say(`${progressText}: file ${done+1} di ${total}. Tieni aperta la pagina.`);});
   ({text,errors}=finish(result));
   running=false;
   await done(text);
  }catch(e){
   running=false;
   text=e.code==='STOPPED'?'Annullato.':e.message;
   failed(text);
  }
  problems(errors);
  await render(text);
 }

 // La chiave di un archivio che questo dispositivo non ha ancora aperto.
 async function withKey(header,then,extra){
  if(await loadKey(header.id))return then();
  const [field,label]=keyField('Chiave di recupero ');
  say('Scrivi la chiave di recupero di questo archivio.');
  actions(label,button('Apri',async()=>{
   try{await saveKey(header.id,await unlock(header,field.value));}
   catch(e){problems([e.message]);return;}
   await attempt(then)();
  }),extra,cancel());
 }
 function keyField(text){
  const field=document.createElement('input');field.id='backup-key';field.size=72;field.autocomplete='off';field.spellcheck=false;
  const label=element('label',text);label.append(field);
  return [field,label];
 }
 async function newKey(then){
  const {header,recovery}=await createKeys(),shown=element('code',recovery),[field,label]=keyField('Riscrivila per conferma ');
  shown.id='backup-recovery';shown.className='recovery';problems([]);
  say('Conserva questa chiave nel gestore di password o su carta, non insieme al backup. Senza, il backup non si apre.');
  actions(shown,label,button('Conferma',async()=>{
   try{
    const master=await unlock(header,field.value);
    await saveKey(header.id,master);
    await backup.remember(header);
   }catch(e){problems([e.code==='WRONG_KEY'?'Non è la chiave mostrata: ricontrolla.':e.message]);return;}
   await attempt(()=>then(header))();
  }),cancel());
 }

 async function choose(){
  let handle,chosen,read;
  if(backup.choose){
   say('Scegli la cartella nella finestra del Mac.');actions();
   chosen=await backup.choose();
   if(!chosen.folder)return render();
   read=backup.target(chosen.folder).read;
  }else{
   handle=await showDirectoryPicker({id:'sleep-guardian-backup',mode:'readwrite'});
   const target=directoryTarget(handle);
   chosen={empty:await target.empty()};
   read=target.read;
  }
  const found=await read('archive.json'),{header,folder}=await backup.info();
  if(found&&parse(found).id!==header?.id)throw Error('La cartella contiene il backup di un altro archivio: scegline una vuota.');
  if(!found&&!chosen.empty)throw Error('La cartella non è vuota e non contiene un backup: scegline una vuota.');
  const ready=async header=>{
   say('Calcolo dello spazio.');actions();
   const bytes=await call('needed',{header,handle,folder:chosen.folder});
   say(`Servono al massimo ${size(bytes)}. `+(chosen.free===undefined?'Il browser non dice quanto spazio è libero nella destinazione.':`Nella destinazione sono liberi ${size(chosen.free)}.`));
   problems([bytes>chosen.free&&'Lo spazio potrebbe non bastare. I backup di prima restano comunque.',
    chosen.same_disk&&'La cartella è sullo stesso disco dell\'archivio: un guasto li perderebbe entrambi.'].filter(Boolean));
   // Con la cartella sincronizzata la chiave è la sua; in un posto con altri backup è quella di quei backup.
   const lost=!found&&!folder&&button('Non ho più la chiave di recupero: creane una nuova',()=>attempt(newKey)(ready));
   actions(button('Fai il backup',()=>work('exportBackup',{header,handle,folder:chosen.folder},'Backup',({missing})=>(
    {text:`Backup concluso il ${when(new Date().toISOString())}.`+(missing.length?` ${missing.length} file erano già persi e non ci sono.`:''),
     errors:missing.map(m=>`Perso e non nel backup: ${m.path}. ${m.message}`)}))),lost,cancel());
  };
  if(!header)return newKey(ready);
  await withKey(header,()=>ready(header),!found&&!folder&&button('Non ho più la chiave di recupero: creane una nuova',()=>attempt(newKey)(ready)));
 }

 async function restore(files){
  if(!files.length)return render();
  const found=files.find(f=>f.path.split('/').slice(1).join('/')==='archive.json');
  if(!found)throw Error('Nella cartella scelta non c\'è un backup di Sleep Guardian: scegli quella che contiene archive.json.');
  const header=parse(await found.file.arrayBuffer());
  await withKey(header,async()=>{
   say('Lettura del backup.');actions();
   const {versions,broken}=await call('versions',{header,files});
   if(!versions.length)throw Error('Nella cartella non c\'è nessuna versione leggibile.');
   const pick=document.createElement('select');pick.id='backup-version';
   pick.append(...versions.map(v=>Object.assign(element('option',when(v.created)),{value:v.name})));
   const label=element('label','Versione del ');label.append(pick);
   const apply=button('Ripristina',async()=>{
    apply.disabled=true;
    const persisted=await archive.persist();
    await work('restoreBackup',{header,files,name:pick.value},'Ripristino',({lost})=>(
    {text:'Backup ripristinato.'+(persisted?'':' Il browser non garantisce di conservare i dati.'),errors:lost.map(path=>`Era già perso quando è stato fatto il backup: ${path}`)}));
   }),stop=cancel();
   const look=attempt(async()=>{
    pick.disabled=apply.disabled=stop.disabled=true;say('Lettura della versione.');
    let text,notes=broken?[`${broken} versioni non si leggono.`]:[];
    try{
     const {nights,notes:count,bytes,complete}=await call('inspect',{header,files,name:pick.value}),{free}=await backup.info();
     text=`${nights.length} notti, ${count} note. Servono ${size(bytes)}, sono liberi ${size(free)}.`;
     if(!complete)notes.push('In questa versione mancano dei file: scegline un\'altra.');
     else{
      // Lo spazio vero lo controlla l'inizio del ripristino, dopo aver tolto i resti di uno interrotto.
      if(bytes>free)notes.push('Lo spazio potrebbe non bastare. Se non basta, l\'archivio resta vuoto.');
      apply.disabled=false;
     }
    }catch(e){text='Questa versione non si legge.';notes.push(e.message);}
    pick.disabled=stop.disabled=false;say(text);problems(notes);
   });
   pick.onchange=look;
   actions(label,apply,stop);
   await look();
  });
 }

 return {
  // Durante il proprio lavoro resta attivo "Annulla".
  disabled(value){$('backup').disabled=value&&!running;if(!value&&!form&&!running)render();}
 };
}
