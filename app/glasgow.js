// SPDX-License-Identifier: GPL-3.0-or-later
// Risultati Glasgow salvati e calcolo in sottofondo di quelli che mancano.
const $=id=>document.getElementById(id);

// onChange(): sono arrivati risultati. Più notti si raccolgono in un avviso solo.
export function createGlasgow({onChange}){
 let archive,revision,flow=new Set(),results=new Map(),worker=null,timer=0,failure='';
 const missing=()=>[...flow].filter(key=>!results.has(key)).length;
 function report(){
  const broken=[...results].filter(([,r])=>r.error).map(([key])=>key).sort().reverse(),left=missing();
  $('glasgow-status').textContent=[failure?`Calcolo di Glasgow interrotto. ${failure}`:left&&`Calcolo di Glasgow: mancano ${left} notti.`+(Number($('smoothing').value)>1?' Le medie mobili sono provvisorie.':''),
   broken.length&&`Glasgow non calcolato per ${broken.length} notti, originale non letto: ${broken.slice(0,5).join(', ')}${broken.length>5?' e altre':''}.`].filter(Boolean).join(' ');
 }
 function stop(){worker?.terminate();worker=null;clearTimeout(timer);timer=0;}
 function changed(){clearTimeout(timer);timer=0;report();onChange();}
 $('smoothing').addEventListener('change',report);
 return {
  // Legge solo ciò che è salvato. Il calcolo parte con resume.
  async load(source,nights){
   stop();archive=source;failure='';
   flow=new Set(nights.filter(n=>n.channels.includes('Flow.40ms')).map(n=>n.key));
   // Prima la revisione: un import in mezzo fa sembrare superati i risultati, mai il contrario.
   revision=await archive.getRevision();
   results=new Map((await archive.getGlasgow()).map(r=>[r.key,r]));
   report();
  },
  // null: la notte non ha flusso. undefined: in calcolo. {error}: non calcolato.
  // current: la revisione della notte mostrata. {outdated}: i risultati sono di un'altra.
  get(key,current=revision){return current!==revision?{outdated:true}:!flow.has(key)?null:results.get(key)??(failure?{error:failure}:undefined);},
  resume(){
   stop();failure='';
   // Ciò che non si era letto si ritenta.
   for(const [key,r] of results)if(r.error)results.delete(key);
   report();
   if(!missing())return;
   const mine=worker=new Worker(new URL('glasgow-worker.js',import.meta.url),{type:'module'});
   const end=message=>{if(worker!==mine)return;failure=message;stop();changed();};
   mine.onerror=e=>end(e.message||'Calcolo non avviato.');
   mine.onmessage=({data:{night,failed}})=>{
    if(worker!==mine)return;
    if(!night)return end(failed??'');
    results.set(night.key,night.result??{error:night.error});
    timer||=setTimeout(changed,250);
   };
   mine.postMessage({});
  },
  stop
 };
}
