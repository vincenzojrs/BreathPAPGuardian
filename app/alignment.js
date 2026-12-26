// SPDX-License-Identifier: GPL-3.0-or-later
// Scarto scritto a mano e domanda sul cambio d'ora: i campi delle due anteprime e i testi usati anche nella notte.
import {number} from './format.js';

const $=id=>document.getElementById(id);
const CHOICES={before:'rimasto sull\'ora di prima',after:'già sull\'ora nuova',follow:'cambiato durante la notte'};
export const offsetText=ms=>ms?`scarto a mano di ${number(ms/1000)} s`:'';
export const droppedText=ms=>ms?`la correzione di ${number(ms/1000)} s è azzerata: i tempi di partenza sono cambiati`:'';
export const clockText=change=>change?.choice?`orologio del ventilatore al cambio d'ora: ${CHOICES[change.choice]}`:'';
export const changeText=change=>change?`l'ora cambia durante o poco prima della registrazione, da ${change.before} a ${change.after}: scegli come si è comportato l'orologio`:'';
// Il valore di un campo in secondi, in millisecondi. Vuoto non è zero.
export const milliseconds=input=>input.value===''?NaN:Number(input.value)*1000;

// I campi `${prefix}-offset` e `${prefix}-clock` di un'anteprima. look() la rifà.
export function alignmentFields(prefix,look){
 const offset=$(prefix+'-offset'),clock=$(prefix+'-clock'),field=$(prefix+'-clock-field');
 // Finché non lo tocchi, lo scarto è quello proposto dall'archivio.
 let touched=false;
 // Vale già mentre si scrive: un'anteprima in arrivo non deve cancellarlo.
 offset.oninput=()=>{touched=true;};
 offset.onchange=()=>{touched=true;look();};
 clock.onchange=look;
 return {
  reset(){touched=false;offset.value='0';clock.value='';field.hidden=true;},
  options:()=>({...(touched&&{offset:milliseconds(offset)}),...(clock.value&&{clock:clock.value})}),
  show(found){
   field.hidden=!found.change;
   if(!touched)offset.value=found.offset/1000;
  }
 };
}
