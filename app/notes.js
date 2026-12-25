// SPDX-License-Identifier: GPL-3.0-or-later
// Note della notte aperta: elenco, modulo per scriverle e loro allegati.
import {clock} from './format.js';

const $=id=>document.getElementById(id);
function button(text,label,onclick){const b=document.createElement('button');b.type='button';b.textContent=text;b.ariaLabel=label;b.onclick=onclick;return b;}
// Gli orari sono quelli dell'apparecchio: nei campi si scrivono senza fuso.
const toField=time=>new Date(time).toISOString().slice(0,23);
const fromField=value=>Date.parse(value+'Z');
const span=({start,end})=>end>start?`${clock(start)} - ${clock(end)}`:clock(start);

// archive(): l'archivio aperto. go(da, a): porta i grafici sulla nota. onChange(note): sono cambiate quelle della notte.
export function createNotes({archive,go,onChange}){
 let night=null,list=[],loading=new AbortController(),urls=[],form=null,dirty=false;

 // Segnalata, mai spostata: può succedere dopo un import che cambia la notte.
 const outside=({start,end})=>night.origin!==null&&(start<night.origin||end>night.end
  ||night.intervals.length>0&&!night.intervals.some(([a,b])=>end>=a&&start<=b));

 function release(){loading.abort();urls.forEach(URL.revokeObjectURL);urls=[];}
 function clear(){release();night=null;list=[];$('note-list').replaceChildren();$('note-status').textContent='';onChange(list);}

 async function load(){
  const wanted=night;
  let found;
  try{found=await archive().getAnnotations(wanted.key);}
  catch(e){if(night===wanted)$('note-status').textContent='Note non lette. '+e.message;return;}
  if(night!==wanted)return;
  list=found;render();onChange(list);
 }

 function render(){
  release();loading=new AbortController();
  $('note-status').textContent=list.length?'':'Nessuna nota. Doppio clic su un grafico per aggiungerne una.';
  $('note-list').replaceChildren(...list.map(note=>{
   const li=document.createElement('li'),title=document.createElement('strong'),details=document.createElement('details'),summary=document.createElement('summary'),name=note.title||'senza titolo';
   title.textContent=`${span(note)} · ${name}`;
   const about=`la nota delle ${clock(note.start)}: ${name}`;
   li.append(title,' ',button('Vai','Vai al'+about,()=>go(note.start,note.end)),' ',button('Modifica','Modifica '+about,()=>edit(note,note.revision)),
    ' ',button('Rimuovi','Rimuovi '+about,()=>remove(note)));
   if(outside(note)){const p=document.createElement('p');p.className='warning';p.textContent='Fuori dai tratti registrati: controlla l\'orario.';li.append(p);}
   summary.textContent='Testo'+(note.media.length?` e ${note.media.length} ${note.media.length===1?'allegato':'allegati'}`:'');
   const text=document.createElement('p');text.className='note-text';text.textContent=note.text;
   details.append(summary,text);
   // Gli allegati si leggono solo aprendo la nota.
   details.ontoggle=()=>{if(details.open&&!details.dataset.loaded){details.dataset.loaded='yes';show(note.media,details);}};
   li.append(details);
   return li;
  }));
 }

 async function show(media,into){
  const {signal}=loading;
  for(const item of media){
   const box=document.createElement('figure'),caption=document.createElement('figcaption');
   caption.textContent=item.name;box.append(caption);into.append(box);
   let blob;
   try{blob=await archive().loadMedia(item,signal);}
   catch(e){if(signal.aborted)return;caption.textContent=`${item.name}: ${e.message}`;continue;}
   if(signal.aborted)return;
   const url=URL.createObjectURL(blob),kind=item.type.split('/')[0];urls.push(url);
   const view=document.createElement(kind==='image'?'img':kind);
   const link=document.createElement('a');link.href=url;link.download=item.name;link.textContent='Scarica '+item.name;
   view.onerror=()=>{view.remove();caption.textContent=`${item.name}: il browser non sa mostrare questo formato.`;};
   if(kind==='image')view.alt=item.name;else{view.controls=true;view.preload='metadata';}
   view.src=url;box.append(view,link);
  }
 }

 function edit(note,expected){
  form={id:note.id,night:night.key,media:note.media,expected};dirty=false;
  $('note-form').reset();
  $('note-heading').textContent=expected?'Modifica la nota':'Nuova nota';
  $('note-title').value=note.title;$('note-text').value=note.text;
  $('note-start').value=toField(note.start);$('note-end').value=toField(note.end);
  $('note-error').textContent='';$('note-fields').disabled=false;
  attached();
  $('note-dialog').showModal();
 }
 function attached(){
  $('note-attached').replaceChildren(...form.media.map(item=>{
   const li=document.createElement('li');
   // Il pulsante sparisce: il fuoco resta nel modulo, e con lui i tasti.
   li.append(item.name+' ',button('Togli','Togli '+item.name,()=>{form.media=form.media.filter(m=>m!==item);dirty=true;attached();$('note-files').focus();}));
   return li;
  }));
 }
 async function remove({id,title,start,revision}){
  if(!confirm(`Rimuovere la nota delle ${clock(start)}${title?`, ${title}`:''}? Testo e allegati spariscono e non si possono recuperare.`))return;
  try{await archive().removeAnnotation(id,revision);}
  catch(e){await load();$('note-status').textContent=e.message;return;}
  await load();
  $('note-add').focus();
 }

 const leave=()=>!dirty||confirm('Chiudere senza salvare la nota?');
 $('note-form').oninput=()=>{dirty=true;};
 // Mentre si salva il modulo è fermo: ciò che si scrivesse dopo andrebbe perso.
 const cancel=()=>{if(!$('note-fields').disabled&&leave())$('note-dialog').close();};
 $('note-cancel').onclick=cancel;
 // Chromium non lascia rifiutare l'evento cancel più volte di fila: Esc si ferma al tasto.
 document.addEventListener('keydown',e=>{if(e.key==='Escape'&&$('note-dialog').open){e.preventDefault();cancel();}});
 // Anche il campo file emette cancel, e risale fin qui: conta solo quello del dialogo.
 $('note-dialog').oncancel=e=>{if(e.target===e.currentTarget){e.preventDefault();cancel();}};
 $('note-form').onsubmit=async e=>{
  e.preventDefault();
  const saving=form,files=[...$('note-files').files];
  $('note-fields').disabled=true;$('note-error').textContent='';
  try{
   await archive().saveAnnotation({id:saving.id,night:saving.night,start:fromField($('note-start').value),end:fromField($('note-end').value),
    title:$('note-title').value,text:$('note-text').value,media:[...saving.media,...files]},saving.expected);
   $('note-dialog').close();
  }catch(error){
   // Ciò che è scritto resta nel modulo.
   $('note-error').textContent=error.code==='CONFLICT'?'La nota è cambiata in un\'altra scheda: copia ciò che ti serve, annulla e riaprila.':error.message;
  }
  $('note-fields').disabled=false;
  if($('note-dialog').open)$('note-save').focus();
  if(!night)return;
  await load();
  // Il comando usato è stato ridisegnato: il fuoco non resta nel vuoto.
  if(document.activeElement===document.body)$('note-add').focus();
 };

 return {
  // Una notte aperta, o riletta dopo un import.
  open(opened){clear();night=opened;return load();},
  clear,
  add(start,end){if(night)edit({id:crypto.randomUUID(),title:'',text:'',start:Math.round(start),end:Math.round(end),media:[]},0);}
 };
}
