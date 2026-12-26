// SPDX-License-Identifier: GPL-3.0-or-later
// Il grafico Glasgow della notte: una striscia per il totale e una per componente. Assi, cursore e selezione sono quelli dei segnali.
import {createPlot,LEFT} from './plot.js';
import {number} from './format.js';
import {COMPONENTS} from '../engine/glasgow.js';
const ROWS=[['overall','Totale'],...COMPONENTS],ROW=26,HEIGHT=ROWS.length*ROW+40;
// Il totale va da 0 a 9, le componenti da 0 a 1.
const share=(bin,key)=>key==='overall'?bin.overall/9:bin[key];

// Il nome sta sopra la sua striscia: così il margine è quello degli altri grafici e gli orari sono allineati.
function map(ctx,{view:{bins},width,css,top}){
 const x=i=>LEFT+Math.round(i*width/bins.length),violet=css.getPropertyValue('--glasgow');
 ctx.textAlign='left';
 ROWS.forEach(([key,label],row)=>{
  const y=top+row*ROW;
  ctx.fillStyle=css.color;ctx.fillText(label,LEFT,y+10);
  ctx.fillStyle=css.getPropertyValue('--selected');ctx.fillRect(LEFT,y+13,width,12);
  bins.forEach((bin,i)=>{
   if(!bin.count)return;
   // Zero si distingue dal vuoto: un viola appena visibile sul bianco.
   const strip=[x(i),y+13,x(i+1)-x(i),12];
   ctx.fillStyle=css.getPropertyValue('--paper');ctx.fillRect(...strip);
   ctx.globalAlpha=.08+.92*share(bin,key);ctx.fillStyle=violet;ctx.fillRect(...strip);ctx.globalAlpha=1;
  });
 });
}

// Stesse funzioni di createPlot. show riceve anche bins, come li dà getGlasgowBins, oppure note: il motivo per cui mancano.
export function createGlasgowPlot(handlers){
 const element=document.createElement('div'),hint=document.createElement('p');
 const plot=createPlot({...handlers,height:HEIGHT,paint:(ctx,space)=>{if(space.view.bins)map(ctx,space);}});
 let shown=null;
 hint.className='hint';hint.role='status';element.append(hint,plot.element);
 return {
  element,notes:plot.notes,get pixels(){return plot.pixels;},
  // Quante colonne chiedere. Una per pixel CSS, come nella v1, ma mai sotto i dieci secondi: tra un respiro e l'altro sembrerebbe una pausa.
  columns:span=>Math.max(1,Math.min(plot.width,Math.floor(span/10000))),
  show(next){
   shown=next;
   hint.textContent=next.note??(next.bins.some(b=>b.count)?'Più scuro: più respiri con quel difetto. Grigio: nessuna inspirazione.':'Nessuna inspirazione inizia in questo intervallo.');
   plot.show(next);
  },
  cursor(time,at){
   if(time===null||!shown?.bins)return plot.cursor(time,at);
   const {start,end,bins}=shown,bin=bins[Math.min(bins.length-1,Math.floor((time-start)/(end-start)*bins.length))];
   plot.cursor(time,`${at} · ${bin?.count?`Glasgow medio ${number(bin.overall)}`:'nessuna inspirazione'}`);
  },
  clear(){shown=null;hint.textContent='';plot.clear();}
 };
}
