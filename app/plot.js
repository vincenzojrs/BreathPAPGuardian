// SPDX-License-Identifier: GPL-3.0-or-later
// Il grafico di un segnale in un intervallo. Cursore e selezione stanno sopra il canvas: la curva non si ridisegna.
import {number,clock} from './format.js';
export const LEFT=60;
const RIGHT=12,TOP=10;

// Scala e curva di un segnale. Una scala sola per window e overlay, come li dà getSignalWindow.
function curves(ctx,{view:{window,overlay},xOf,width,css,top,base}){
 const both=[window,overlay].filter(w=>w&&w.lo!==null);
 const lo=both.length?Math.min(...both.map(w=>w.lo)):null,hi=both.length?Math.max(...both.map(w=>w.hi)):null;
 if(lo===null){ctx.textAlign='left';ctx.fillText(window.note??'Nessun dato in questo intervallo.',LEFT+8,(top+base)/2);}
 const pad=lo===hi?1:(hi-lo)*.08,min=lo-pad,max=hi+pad,y=v=>base-(v-min)/(max-min)*(base-top);
 if(lo!==null){
  ctx.textAlign='right';
  for(let i=0;i<5;i++){const v=min+(max-min)*i/4;ctx.fillStyle=css.color;ctx.fillText(number(v),LEFT-6,y(v)+4);ctx.fillStyle=css.getPropertyValue('--line');ctx.fillRect(LEFT,y(v),width,1);}
 }
 ctx.beginPath();ctx.rect(LEFT,top,width,base-top);ctx.clip();
 const curve=({extremes,segments},color)=>{
  ctx.strokeStyle=ctx.fillStyle=css.getPropertyValue(color);
  if(extremes){
   const columns=extremes.length/2,step=width/columns;
   for(let i=0;i<columns;i++){
    let low=extremes[2*i],high=extremes[2*i+1];if(Number.isNaN(low))continue;
    // Due colonne vicine si toccano, come farebbe la linea tra i loro campioni.
    if(i&&!Number.isNaN(extremes[2*i-1])){low=Math.min(low,extremes[2*i-1]);high=Math.max(high,extremes[2*i-2]);}
    ctx.fillRect(LEFT+i*step,y(high)-.5,step,y(low)-y(high)+1);
   }
  }else{
   ctx.beginPath();
   let pen=false;
   for(const s of segments){
    // Un tratto che prosegue il precedente (blocco o file contiguo) non stacca la linea.
    pen&&=!!s.joined;
    // Polar ha l'orario di ogni campione; le finestre HRV anche la fine, gli R-R sono punti.
    const at=i=>s.times?s.times[i]:s.start+i*s.dt*1000;
    if(s.ends){s.values.forEach((v,i)=>{ctx.moveTo(xOf(at(i)),y(v));ctx.lineTo(xOf(s.ends[i]),y(v));});continue;}
    if(s.points){s.values.forEach((v,i)=>ctx.fillRect(xOf(at(i))-1,y(v)-1,2,2));continue;}
    // Un intervallo Philips è un tratto orizzontale lungo quanto dura.
    if(s.step){s.values.forEach((v,i)=>{ctx.moveTo(xOf(s.start+i*s.dt*1000),y(v));ctx.lineTo(xOf(s.start+(i+1)*s.dt*1000),y(v));});continue;}
    s.values.forEach((v,i)=>{
     if(Number.isNaN(v)){pen=false;return;}
     const x=xOf(at(i));
     if(pen)ctx.lineTo(x,y(v));
     // Un campione isolato è un punto, non sparisce.
     else{ctx.fillRect(x-.75,y(v)-.75,1.5,1.5);ctx.moveTo(x,y(v));}
     pen=true;
    });
   }
   ctx.stroke();
  }
 };
 curve(window,'--curve');if(overlay)curve(overlay,'--epap');
}

// onZoom(da, a), onPan(inizio), onCursor(istante|null), onNote(istante). Tempi in ms.
// paint disegna scala e dati; orari, eventi, note, cursore e selezione sono uguali per tutti.
export function createPlot({onZoom,onPan,onCursor,onNote,height=180,paint=curves}){
 const base=height-30;
 const element=document.createElement('div'),canvas=document.createElement('canvas'),ctx=canvas.getContext('2d');
 const line=document.createElement('div'),label=document.createElement('span'),zoom=document.createElement('div');
 element.className='plot';element.style.setProperty('--height',height+'px');line.className='cursor';zoom.className='zoom';line.append(label);line.hidden=zoom.hidden=true;
 element.append(canvas,line,zoom);
 let view=null,drag=null,mark=[null],marks=[];
 const width=()=>element.clientWidth-LEFT-RIGHT;
 const xOf=time=>LEFT+(time-view.start)/(view.end-view.start)*width();
 const timeAt=e=>view.start+Math.max(0,Math.min(1,(e.clientX-element.getBoundingClientRect().left-LEFT)/width()))*(view.end-view.start);

 // shown: {start, end, events, notes} e ciò che serve a paint.
 function show(shown){
  view=shown;
  const {start,end,events}=view,dpr=devicePixelRatio||1,w=element.clientWidth,css=getComputedStyle(element);
  canvas.width=Math.round(w*dpr);canvas.height=Math.round(height*dpr);
  ctx.setTransform(dpr,0,0,dpr,0,0);ctx.font='11px system-ui';ctx.fillStyle=css.color;
  ctx.textAlign='center';
  const hours=width()<400?2:4;
  for(let i=0;i<=hours;i++)ctx.fillText(clock(start+(end-start)*i/hours,end-start<10000),Math.min(w-34,LEFT+width()*i/hours),base+18);
  ctx.save();paint(ctx,{view,xOf,width:width(),css,top:TOP,base});ctx.restore();
  // Sopra la curva: il flusso di una notte intera le coprirebbe.
  ctx.strokeStyle=css.getPropertyValue('--event');ctx.setLineDash([4,4]);ctx.beginPath();
  for(const {time} of events)if(time>=start&&time<=end){ctx.moveTo(xOf(time),TOP);ctx.lineTo(xOf(time),base);}
  ctx.stroke();ctx.setLineDash([]);
  place();
  // La linea resta sul suo istante anche se l'intervallo è cambiato.
  cursor(...mark);
 }
 // Le note stanno sopra il canvas: cambiarle non ridisegna la curva.
 function place(){
  marks.forEach(m=>m.remove());marks=[];
  if(!view)return;
  for(const {start,end} of view.notes){
   if(end<view.start||start>view.end)continue;
   const m=document.createElement('div'),x=xOf(Math.max(start,view.start));
   m.className='note-mark';m.style.left=x+'px';m.style.width=Math.max(0,xOf(Math.min(end,view.end))-x)+'px';
   element.insertBefore(m,line);marks.push(m);
  }
 }
 function notes(list){if(view){view.notes=list;place();}}
 function cursor(time,text=''){
  mark=[time,text];
  line.hidden=!view||time===null||time<view.start||time>view.end;
  if(line.hidden)return;
  const x=xOf(time);
  line.style.left=x+'px';line.classList.toggle('left',x>element.clientWidth/2);label.textContent=text;
 }
 function clear(){view=drag=null;place();canvas.width=canvas.width;cursor(null);zoom.hidden=true;}

 element.onpointerdown=e=>{
  if(!view||e.button)return;
  drag={x:e.clientX,time:timeAt(e),pan:e.shiftKey,start:view.start,span:view.end-view.start};
  element.setPointerCapture(e.pointerId);
 };
 element.onpointermove=e=>{
  if(!view)return;
  onCursor(timeAt(e));
  if(drag?.pan)onPan(drag.start-(e.clientX-drag.x)/width()*drag.span);
  else if(drag){
   const a=xOf(drag.time),b=xOf(timeAt(e));
   zoom.hidden=false;zoom.style.left=Math.min(a,b)+'px';zoom.style.width=Math.abs(a-b)+'px';
  }
 };
 element.onpointerup=e=>{
  const done=drag;drag=null;zoom.hidden=true;
  if(!done||done.pan||Math.abs(e.clientX-done.x)<5)return;
  const time=timeAt(e);onZoom(Math.min(done.time,time),Math.max(done.time,time));
 };
 element.onpointercancel=()=>{drag=null;zoom.hidden=true;};
 element.onpointerleave=()=>{if(!drag)onCursor(null);};
 element.ondblclick=e=>{if(view)onNote(timeAt(e));};

 // Colonne in pixel del dispositivo.
 return {element,show,cursor,notes,clear,get width(){return width();},get pixels(){return Math.max(1,Math.round(width()*(devicePixelRatio||1)));}};
}
