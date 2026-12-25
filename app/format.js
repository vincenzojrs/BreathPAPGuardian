// SPDX-License-Identifier: GPL-3.0-or-later
// Numeri, durate, orari e nomi come li mostra la pagina.
export const number=v=>v===null?'-':v.toLocaleString('it-IT',{maximumFractionDigits:2});
export function duration(hours){const minutes=Math.round(hours*60);return `${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;}
// Ora dell'apparecchio, senza conversioni di fuso.
export const clock=(time,thousandths=false)=>new Date(time).toISOString().slice(11,thousandths?23:19).replace('.',',');
export const NAMES={'Flow.40ms':'Flusso','Press.40ms':'Pressione ad alta risoluzione','MaskPress.2s':'Pressione in maschera','Press.2s':'Pressione IPAP','EprPress.2s':'Pressione EPAP','Leak.2s':'Perdite','RespRate.2s':'Frequenza respiratoria','TidVol.2s':'Volume corrente','MinVent.2s':'Ventilazione al minuto','TgtVent.2s':'Ventilazione obiettivo','Snore.2s':'Russamento','FlowLim.2s':'Limitazione di flusso'};
const EVENTS={'Obstructive apnea':'Apnea ostruttiva','Central apnea':'Apnea centrale','Apnea':'Apnea','Hypopnea':'Ipopnea'};
export const eventName=text=>Object.hasOwn(EVENTS,text)?EVENTS[text]:text;
