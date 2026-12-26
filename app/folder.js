// SPDX-License-Identifier: GPL-3.0-or-later
// Riquadro della cartella sincronizzata: collegarla, pubblicare da sé, caricare e scegliere le versioni (ADR 0006).
import {createKeys,unlock} from '../archive/seal.js';
import {saveKey,loadKey} from '../archive/keys.js';

const $=id=>document.getElementById(id);
const when=iso=>new Date(iso).toLocaleString('it-IT',{dateStyle:'medium',timeStyle:'short'});
// Si pubblica dopo cinque secondi senza altre modifiche; si guarda ogni due.
const QUIET=5000,EVERY=2000;

function button(text,onclick){const b=document.createElement('button');b.type='button';b.textContent=text;b.onclick=onclick;return b;}
const element=(name,text)=>{const found=document.createElement(name);found.textContent=text;return found;};

// Ciò che una versione ha e le altre no: notti, e note scritte o cambiate.
function onlyIn(version,others){
 const note=n=>JSON.stringify(n),nights=version.nights.filter(k=>others.some(o=>!o.nights.includes(k)));
 const notes=version.notes.filter(n=>others.some(o=>!o.notes.some(m=>note(m)===note(n))));
 return [nights.length&&`notti solo qui: ${nights.join(', ')}`,notes.length&&`note solo qui: ${notes.map(n=>`${n.night} ${n.title||n.text.slice(0,40)||'senza titolo'}`).join(', ')}`].filter(Boolean).join(' · ');
}

export async function createFolderPanel({archive,busy,done,failed}){
 const panel=$('sync');
 panel.hidden=false;
 const {picker,docker}=archive.folder?await (await fetch('/api/status',{headers:{'X-Sleep-Guardian':'1'}})).json():{};
 if(!picker||docker){
  $('sync-status').textContent='La cartella sincronizzata serve il server di Sleep Guardian avviato sul Mac: qui (browser o Docker) non c\'è.';
  return {stop(){},resume(){},disabled(){}};
 }
 // form: si sta scrivendo la chiave, e niente la ridisegna. tried: l'ultimo contatore di modifiche già provato.
 let worker=null,abort=null,stopped=true,info=null,result=null,form=false,seen={changes:null,at:0},tried=null,last='';

 // Un lavoro per volta; stop() lo interrompe.
 function call(action,args=[],onProgress){
  const mine=worker=new Worker(new URL('folder-worker.js',import.meta.url),{type:'module'});
  return new Promise((resolve,reject)=>{
   abort=()=>reject(Object.assign(Error('Interrotto'),{code:'STOPPED'}));
   mine.onerror=e=>reject(Error(e.message||'Operazione non avviata.'));
   mine.onmessage=({data:{progress,result,error}})=>{
    if(progress)onProgress?.(progress);
    else if(result)resolve(result);else reject(Object.assign(Error(error.message),error));
   };
   mine.postMessage({action,args});
  }).finally(()=>{mine.terminate();if(worker===mine)worker=abort=null;});
 }

 const say=text=>$('sync-status').textContent=text;
 const clear=()=>{for(const id of ['sync-actions','sync-versions','sync-missing'])$(id).replaceChildren();};
 const actions=(...list)=>$('sync-actions').replaceChildren(...list.filter(Boolean));
 const chooseAgain=()=>button(info?.folder?'Cambia cartella':'Scegli la cartella',choose);

 function render(){
  clear();form=false;
  if(!info.folder){say('Nessuna cartella collegata. Scegli una cartella di Proton Drive, Google Drive o Dropbox: l\'archivio ci va cifrato.');actions(chooseAgain());return;}
  const dirty=info.changes!==info.published,publish=button('Pubblica ora',()=>sync(true));
  if(!result){say('Controllo della cartella.');actions(chooseAgain());return;}
  if(result.error){say(result.error);actions(publish,chooseAgain());return;}
  const {state,data,blocked,missing=[],versions=[]}=result;
  $('sync-missing').replaceChildren(...missing.map(m=>element('li',`Perso e non nella copia: ${m.path}. ${m.message}`)));
  if(state==='remote'){
   say('La cartella ha una versione più recente, fatta su un altro Mac.'+(blocked?' Fino al caricamento le modifiche sono bloccate.':''));
   const sure=document.createElement('input');sure.type='checkbox';
   const label=element('label',' Ho chiuso Sleep Guardian sull\'altro Mac e il cloud ha finito di sincronizzare');label.prepend(sure);
   const [version]=versions,apply=button('Carica la versione dell\'altro Mac',()=>work('load',[version.name],'Versione caricata.'));
   apply.disabled=true;sure.onchange=()=>{apply.disabled=!sure.checked;};
   actions(element('span',`Versione del ${when(version.created)}, ${version.nights.length} notti.`),label,apply,chooseAgain());
  }else if(state==='diverged'){
   say(`Nella cartella ci sono ${versions.length} versioni modificate in parallelo. Scegline una: le altre restano nella cartella, ma ciò che hanno solo loro non passa in quella scelta.`);
   $('sync-versions').replaceChildren(...versions.map(version=>{
    const who=version.name===result.base?'Questo Mac':'Altro Mac';
    if(version.broken)return element('li',`${who}: versione non ancora arrivata per intero. Resta nella cartella.`);
    const li=element('li',`${who}, ${when(version.created)}, ${version.nights.length} notti. ${onlyIn(version,versions.filter(v=>v!==version&&!v.broken))} `);
    // Se è l'unica arrivata per intero ed è già la propria, non c'è niente da scegliere.
    if(version.name!==result.base||versions.some(v=>v!==version&&!v.broken))li.append(button('Scegli questa',()=>work('resolve',[version.name,versions.filter(v=>!v.broken).map(v=>v.name)],'Versione scelta.')));
    return li;
   }));
   actions(dirty&&publish,chooseAgain());
  }else if(state==='waiting'||state==='behind'){
   say(state==='waiting'?'La cartella è arrivata a metà: aspetta che il cloud finisca di sincronizzare. Nel frattempo non si pubblica.'
    :'La cartella mostra una versione più vecchia o incompleta di quella di questo Mac: non si pubblica.');
   const onward=data?(state==='waiting'?'Continua da questo Mac':'Ripubblica da questo Mac'):state==='waiting'&&result.pending>0&&'Ignora ciò che è incompleto';
   actions(button('Ricontrolla',()=>sync(true)),onward&&button(onward,()=>work('republish',[],data?'Ripubblicato.':'Versioni incomplete lasciate da parte.')),chooseAgain());
  }else{
   say(state==='empty'?'Cartella collegata: si pubblica dopo il primo import.':dirty&&data?'Modifiche da pubblicare.':`Pubblicato nella cartella ${info.folder}.${last&&' Ultima pubblicazione: '+last+'.'}`);
   actions(data&&publish,chooseAgain());
  }
 }

 // Guarda la cartella e pubblica ciò che manca.
 async function sync(asked){
  if(worker||stopped||form||!info?.folder)return;
  const changes=info.changes;
  if(asked)say('Controllo della cartella.');
  try{
   const found=await call('sync');
   // Intanto si è aperto un modulo: non si ridisegna.
   if(form)return;
   result=found;tried=changes;
   if(result.published)last=when(new Date().toISOString());
   info=await archive.folder.info();
  }catch(e){
   if(e.code==='STOPPED')return;
   if(e.code==='LOCKED')return ask();
   tried=changes;result={error:e.message};
  }
  if(!stopped&&!form)render();
 }

 // Un'azione dell'utente: ferma import e calcoli, poi rilegge la pagina.
 async function work(action,args,text){
  busy();clear();say('In corso: tieni aperta la pagina.');
  try{
   result=await call(action,args,({done,total})=>say(`Caricamento: file ${done+1} di ${total}. Tieni aperta la pagina.`));
   if(result.published)last=when(new Date().toISOString());
   info=await archive.folder.info();
   // load non dice lo stato: lo si rilegge.
   if(!result.state)result=await call('status');
   await done(text);
  }catch(e){result={error:e.message};failed(e.message);}
  render();
 }

 // Chiede la chiave di recupero. header: quello dell'archivio; then(master): cosa farne.
 function ask(header=info.header,then){
  clear();form=true;say('Scrivi la chiave di recupero di questo archivio.');
  const field=document.createElement('input');field.id='sync-key';field.size=72;field.autocomplete='off';field.spellcheck=false;
  const label=element('label','Chiave di recupero ');label.append(field);
  actions(label,button('Apri',async()=>{
   try{
    const master=await unlock(header,field.value);
    field.value='';
    await saveKey(header.id,master);
    if(then)await then();
    await connected();
   }catch(e){say(e.message);}
  }),chooseAgain());
 }

 // Un archivio nuovo: la chiave si mostra una volta e si fa riscrivere.
 async function create(){
  const keys=await createKeys();
  clear();form=true;say('Conserva questa chiave nel gestore di password o su carta, fuori dalla cartella. Senza, e senza questo Mac, i dati cifrati sono persi.');
  const shown=element('code',keys.recovery);shown.id='sync-recovery';shown.className='recovery';
  const field=document.createElement('input');field.id='sync-key';field.size=72;field.autocomplete='off';field.spellcheck=false;
  const label=element('label','Riscrivila per conferma ');label.append(field);
  actions(shown,label,button('Conferma',async()=>{
   try{
    const master=await unlock(keys.header,field.value);
    await saveKey(keys.header.id,master);
    await archive.folder.connect(keys.header);
    await connected();
   }catch(e){say(e.code==='WRONG_KEY'?'Non è la chiave mostrata: ricontrolla.':e.message);}
  }),button('Annulla',render));
 }

 async function connected(){
  info=await archive.folder.info();result=null;render();await sync(true);
 }

 async function choose(){
  if(worker)return;
  try{
   // Tornando dalla finestra il riquadro non si ridisegna.
   form=true;
   say('Scegli la cartella nella finestra del Mac.');
   const chosen=await archive.folder.choose();
   if(!chosen.folder)return render();
   let header=null;
   try{header=JSON.parse(new TextDecoder().decode(await archive.folder.read('archive.json',true)));}
   catch(e){if(e.code!=='MISSING')throw e;}
   // La chiave può averla creata intanto il backup.
   info=await archive.folder.info();
   if(!header){
    // Un archivio ha una chiave sola: quella del backup, se non c'è mai stata una cartella (ADR 0007).
    if(chosen.empty&&info.header&&!info.folder){
     const same=()=>archive.folder.connect(info.header);
     if(await loadKey(info.header.id)){await same();return connected();}
     return ask(info.header,same);
    }
    if(chosen.empty)return create();
    form=false;say('La cartella non è vuota e non contiene un archivio: scegline una vuota.');return;
   }
   const hasData=(await archive.getRevision())>0;
   if(hasData&&header.id!==info.header?.id){form=false;say('La cartella contiene un altro archivio e su questo Mac ci sono già dati: non viene toccata.');return;}
   const connect=()=>archive.folder.connect(header);
   if(await loadKey(header.id)){await connect();return connected();}
   ask(header,connect);
  }catch(e){form=false;say(e.message);}
 }

 // Ogni due secondi: solo lo stato di questo Mac. La cartella si rilegge dopo una pausa nelle modifiche.
 async function tick(){
  if(worker||stopped||form||!info?.folder)return;
  let now;
  try{now=await archive.folder.info();}catch{return;}
  if(form)return;
  if(now.changes!==seen.changes)seen={changes:now.changes,at:Date.now()};
  const changed=now.changes!==info.changes;
  info=now;
  if(changed&&result&&!result.error)render();
  if(now.changes!==now.published&&now.changes!==tried&&Date.now()-seen.at>=QUIET)await sync();
 }
 setInterval(tick,EVERY);
 // Tornando sulla pagina si guarda se l'altro Mac ha pubblicato.
 window.addEventListener('focus',()=>sync());
 window.addEventListener('beforeunload',e=>{if(info?.folder&&result?.data&&info.changes!==info.published)e.preventDefault();});

 info=await archive.folder.info();
 return {
  stop(){stopped=true;abort?.();worker?.terminate();worker=abort=null;},
  resume(){
   stopped=false;
   // Dopo un import o un'esclusione lo stato si rilegge.
   archive.folder.info().then(now=>{info=now;if(!form)render();sync();},()=>{});
  },
  disabled(value){panel.disabled=value;}
 };
}
