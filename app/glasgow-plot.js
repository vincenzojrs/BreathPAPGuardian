// SPDX-License-Identifier: GPL-3.0-or-later
// Il grafico Glasgow della notte: una mappa con una striscia per il totale e una per componente, oppure le curve. Assi, cursore e selezione sono quelli dei segnali.
import {createPlot,LEFT} from './plot.js';
import {number} from './format.js';
import {COMPONENTS} from '../engine/glasgow.js';
const ROWS=[['overall','Totale'],...COMPONENTS],ROW=26,HEIGHT=ROWS.length*ROW+40;
// Il totale va da 0 a 9, le componenti da 0 a 1.
const share=(bin,key)=>key==='overall'?bin.overall/9:bin[key];

// Il nome sta sopra la sua striscia: così il margine è quello degli altri grafici e gli orari sono allineati.
function map(ctx,{view:{bins},width,css,top}){
 // Bordi sui pixel dello schermo: altrimenti due colonne vicine si coprono in parte e nascono strisce che non esistono.
 const dpr=devicePixelRatio||1,x=i=>Math.round((LEFT+i*width/bins.length)*dpr)/dpr;
 const violet=css.getPropertyValue('--glasgow'),paper=css.getPropertyValue('--paper');
 ctx.textAlign='left';
 ROWS.forEach(([key,label],row)=>{
  const y=top+row*ROW;
  ctx.fillStyle=css.color;ctx.fillText(label,LEFT,y+10);
  ctx.fillStyle=css.getPropertyValue('--selected');ctx.fillRect(LEFT,y+13,width,12);
  bins.forEach((bin,i)=>{
   if(!bin.count)return;
   // Zero si distingue dal vuoto: un viola appena visibile sul bianco.
   const strip=[x(i),y+13,x(i+1)-x(i),12];
   ctx.fillStyle=paper;ctx.fillRect(...strip);
   ctx.globalAlpha=.08+.92*share(bin,key);ctx.fillStyle=violet;ctx.fillRect(...strip);ctx.globalAlpha=1;
  });
 });
}

// Il totale si legge a sinistra (0-9), le componenti a destra (0-1). Una colonna vuota interrompe la curva.
function curves(ctx,{view:{bins},width,css,top,base},series){
 const y=v=>base-v*(base-top),x=i=>LEFT+(i+.5)*width/bins.length;
 for(let i=0;i<4;i++){
  ctx.fillStyle=css.getPropertyValue('--line');ctx.fillRect(LEFT,y(i/3),width,1);
  ctx.fillStyle=css.color;ctx.textAlign='right';ctx.fillText(number(i*3),LEFT-6,y(i/3)+4);ctx.fillText(number(i/3),LEFT+width-2,y(i/3)+(i===3?12:-4));
 }
 ROWS.forEach(([key],row)=>{
  if(!series.includes(key))return;
  ctx.strokeStyle=ctx.fillStyle=css.getPropertyValue(`--glasgow-${row}`);ctx.lineWidth=2;ctx.beginPath();
  bins.forEach((bin,i)=>{if(bin.count)ctx[bins[i-1]?.count?'lineTo':'moveTo'](x(i),y(share(bin,key)));});
  ctx.stroke();
  bins.forEach((bin,i)=>{if(bin.count)ctx.fillRect(x(i)-2,y(share(bin,key))-2,4,4);});
 });
}

// Le scelte salvate, o quelle iniziali della v1.
export const chosen=saved=>({mode:saved?.mode==='curves'?'curves':'map',
 series:Array.isArray(saved?.series)?saved.series.filter(key=>ROWS.some(([known])=>known===key)):['overall','flatTop','topHeavy']});

// Stesse funzioni di createPlot. choice: {mode, series}, che si cambia qui; onChoice() quando cambia. show riceve anche bins, come li dà getGlasgowBins, oppure note: il motivo per cui mancano.
export function createGlasgowPlot({choice,onChoice,...handlers}){
 const element=document.createElement('div'),hint=document.createElement('p');
 const plot=createPlot({...handlers,height:HEIGHT,paint:(ctx,space)=>{if(space.view.bins)choice.mode==='map'?map(ctx,space):curves(ctx,space,choice.series);}});
 let shown=null;
 const select=document.createElement('select'),kind=document.createElement('label'),list=document.createElement('fieldset');
 select.ariaLabel='Tipo di grafico Glasgow';select.append(new Option('Mappa','map'),new Option('Curve','curves'));select.value=choice.mode;
 select.onchange=()=>{choice.mode=select.value;list.hidden=choice.mode==='map';onChoice();};
 list.className='series';list.ariaLabel='Curve Glasgow';list.hidden=choice.mode==='map';
 list.append(...ROWS.map(([key,name],row)=>{
  const label=document.createElement('label'),input=document.createElement('input'),swatch=document.createElement('span');
  input.type='checkbox';input.value=key;input.checked=choice.series.includes(key);
  input.onchange=()=>{choice.series=ROWS.map(([k])=>k).filter(k=>k===key?input.checked:choice.series.includes(k));onChoice();};
  swatch.className='swatch';swatch.style.background=`var(--glasgow-${row})`;
  label.append(input,swatch,name);
  return label;
 }));
 // Che cosa si sta guardando, o perché non si vede.
 const explain=({bins,note})=>note??(!bins.some(b=>b.count)?'Nessuna inspirazione inizia in questo intervallo.'
  :choice.mode==='map'?'Più scuro: più respiri con quel difetto. Grigio: nessuna inspirazione.'
  :choice.series.length?'Ogni punto è la media dei respiri vicini. Totale a sinistra (0-9), componenti a destra (0-1).':'Scegli almeno una curva.');
 hint.className='hint';hint.role='status';kind.className='hint';kind.append('Grafico ',select);element.append(kind,list,hint,plot.element);
 return {
  element,notes:plot.notes,get pixels(){return plot.pixels;},
  // Quante colonne chiedere, come nella v1: una curva ha un punto ogni 4 pixel e mai sotto i 30 secondi.
  // La mappa una colonna per pixel CSS, ma mai sotto i dieci secondi: tra un respiro e l'altro sembrerebbe una pausa.
  columns:span=>Math.max(1,choice.mode==='map'?Math.min(plot.width,Math.floor(span/10000)):Math.min(Math.floor(plot.width/4),Math.floor(span/30000))),
  show(next){
   shown=next;
   hint.textContent=explain(next);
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
