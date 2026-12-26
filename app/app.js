// SPDX-License-Identifier: GPL-3.0-or-later
// Pagina: import dalla cartella della SD, grafico e tabella delle notti letti dal catalogo, vista di una notte.
import {openArchive} from '../archive/open.js';
import {createTrend,catalogMetrics} from './trend.js';
import {createNight,row} from './night.js';
import {createGlasgow} from './glasgow.js';
import {createPolarImport} from './polar.js';
import {createSensorImport} from './sensors.js';
import {createFolderPanel} from './folder.js';
import {createBackupPanel} from './backup.js';
import {number,duration,unitName} from './format.js';

const $=id=>document.getElementById(id);
const status=text=>$('status').textContent=text;
const COLUMNS=[['apnea','Apnee'],['hypopnea','Ipopnee'],['mean:Press.2s','Pressione media'],['mean:Leak.2s','Perdite medie'],['mean:FlowLim.2s','Limitazione di flusso media']];
const PHILIPS=[['apnea','Apnee'],['hypopnea','Ipopnee'],['mean:PRS1.Pressure','Pressione media'],['mean:PRS1.TotalLeak','Perdite totali medie']];

const glasgow=createGlasgow({onChange(){trend.update();night.glasgow();}});
let archive,onHide,onAlign,onExclude,onRestore;
const night=createNight({archive:()=>archive,glasgow:glasgow.get,onClose(){$('home').hidden=false;$('open-night').focus();},onHide:id=>onHide(id),onAlign:(id,options)=>onAlign(id,options),onExclude:key=>onExclude(key)});
const trend=createTrend({glasgow:glasgow.get,onOpen(key){$('home').hidden=true;night.open(key);}});

async function show(archive){
 const nights=await archive.listNights(),columns=nights.some(n=>n.channels.some(c=>c.startsWith('PRS1.')))?PHILIPS:COLUMNS;
 const read=await archive.getTrend({},[...new Set([...catalogMetrics(nights),...columns.map(([metric])=>metric)])]),{units,rows}=read;
 const heading=([metric,name])=>metric.startsWith('mean:')&&units[metric]?`${name} (${unitName(units[metric])})`:name;
 $('nights').tHead.replaceChildren(row('th',['Notte','Uso','Dati',...columns.map(heading)]));
 const data=nights.map((night,i)=>row('td',[night.key,duration(night.usage),night.channels.length?night.channels.length+' segnali':'solo riepilogo',
  ...columns.map(([metric])=>number(rows[i][metric]))]));
 $('nights').tBodies[0].replaceChildren(...data.reverse());
 $('nights').hidden=!nights.length;
 excludedList(await archive.getExcluded());
 await glasgow.load(archive,nights);
 night.load(nights.map(n=>n.key));
 await trend.load(archive,nights,read);
 glasgow.resume();
}

function excludedList(keys){
 $('excluded').hidden=!keys.length;
 $('excluded').querySelector('legend').textContent=`Notti escluse (${keys.length})`;
 $('excluded').querySelector('ul').replaceChildren(...keys.map(key=>{
  const li=document.createElement('li'),restore=document.createElement('button');
  restore.type='button';restore.textContent='Ripristina';restore.ariaLabel=`Ripristina la notte del ${key}`;restore.onclick=()=>onRestore(key);
  li.append(key+' ',restore);
  return li;
 }));
}

const excluded=errors=>$('errors').replaceChildren(...errors.map(({path,message})=>{const li=document.createElement('li');li.textContent=`${path}: ${message}`;return li;}));

// Un lavoro in un worker: avanzamento e poi risultato o errore.
function run(script,message,onProgress){
 const worker=new Worker(new URL(script,import.meta.url),{type:'module'});
 return new Promise((resolve,reject)=>{
  worker.onerror=e=>reject(Error(e.message||'Import non avviato'));
  worker.onmessage=({data:{progress,result,error}})=>{
   if(progress)onProgress(progress);
   else if(result)resolve(result);else reject(Object.assign(Error(error.message),error));
  };
  worker.postMessage(message);
 }).finally(()=>worker.terminate());
}

async function main(){
 archive=await openArchive();
 $('where').textContent=archive.where;
 await show(archive);
 // Una scrittura per volta: i calcoli in sottofondo si fermano e ripartono dopo.
 const writable=value=>{$('folder').disabled=$('night-exclude').disabled=$('excluded').disabled=!value;polar.disabled(!value);sensors.disabled(!value);synced.disabled(!value);backup.disabled(!value);};
 // La cartella sincronizzata si ferma durante le altre scritture, e riprende da sé.
 const busy=()=>{writable(false);excluded([]);trend.stop();glasgow.stop();synced.stop();};
 const free=()=>{writable(true);synced.resume();backup.resume();};
 const failed=text=>{status(text);trend.resume();glasgow.resume();free();};
 const importing={run,status,busy,failed,async done(text){await show(archive);status(text);free();}};
 const polar=createPolarImport(importing),sensors=createSensorImport(importing);
 const synced=await createFolderPanel({archive,...importing});
 const backup=await createBackupPanel({archive,...importing});
 const write=async(run,done)=>{
  busy();
  try{await run();await show(archive);status(done);}
  catch(e){failed(e.message);return false;}
  free();
  return true;
 };
 // Il comando usato sparisce: il fuoco va sul primo "Ripristina", o sulla scelta della cartella.
 const refocus=()=>($('excluded').querySelector('button')??$('folder')).focus();
 onHide=id=>write(()=>archive.hidePolar(id),'Registrazione nascosta. Per ricollegarla importala di nuovo.');
 onAlign=(id,options)=>write(()=>archive.alignRecording(id,options),
  options.offset?`Scarto salvato: la registrazione è nella notte del ${options.night}.`:`Tempi iniziali ripristinati: la registrazione è nella notte del ${options.night}.`);
 onExclude=async key=>{if(await write(()=>archive.excludeNight(key),`Notte del ${key} esclusa.`))refocus();};
 onRestore=async key=>{if(await write(()=>archive.restoreNight(key),`Notte del ${key} ripristinata.`))refocus();};
 free();
 $('folder').onchange=async()=>{
  const files=[...$('folder').files].map(file=>({path:file.webkitRelativePath||file.name,file}));
  if(!files.length)return;
  busy();
  try{
   status('Import in corso: tieni aperta la pagina.');
   const persisted=await archive.persist();
   const result=await run('import-worker.js',{files},progress=>status(`${progress.phase==='files'?'Lettura file':'Preparazione notte'} ${progress.done+1} di ${progress.total}`));
   excluded(result.errors);
   await show(archive);
   status(`Importate ${result.added} notti nuove e aggiornate ${result.updated}, da ${result.saved} file (${result.replaced} sostituiti). Già presenti ${result.present} file. Ignorati ${result.ignored} file estranei, ${result.empty} senza registrazioni, ${result.errors.length} esclusi.`
    +(result.excluded?` ${result.excluded} ${result.excluded===1?'resta esclusa':'restano escluse'}.`:'')
    +(persisted?'':' Il browser non garantisce di conservare i dati.'));
  }catch(e){excluded(e.errors??[]);status(e.message);trend.resume();glasgow.resume();}
  finally{$('folder').value='';free();}
 };
}

main().then(()=>{$('folder').disabled=false;},e=>status(e.message));
