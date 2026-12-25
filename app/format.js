// SPDX-License-Identifier: GPL-3.0-or-later
// Numeri, durate, orari e nomi come li mostra la pagina.
export const number=v=>Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:2,signDisplay:'negative'}):'-';
export function duration(hours){const minutes=Math.round(hours*60);return `${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;}
// Ora dell'apparecchio, senza conversioni di fuso.
export const clock=(time,thousandths=false)=>new Date(time).toISOString().slice(11,thousandths?23:19).replace('.',',');
export const NAMES={'Flow.40ms':'Flusso','Press.40ms':'Pressione ad alta risoluzione','MaskPress.2s':'Pressione in maschera','Press.2s':'Pressione IPAP','EprPress.2s':'Pressione EPAP','Leak.2s':'Perdite','RespRate.2s':'Frequenza respiratoria','TidVol.2s':'Volume corrente','MinVent.2s':'Ventilazione al minuto','TgtVent.2s':'Ventilazione obiettivo','Snore.2s':'Russamento','FlowLim.2s':'Limitazione di flusso',
 'PRS1.Flow':'Flusso','PRS1.Pressure':'Pressione impostata','PRS1.EPAP':'EPAP impostata','PRS1.IPAP':'IPAP impostata','PRS1.MaskPressure':'Pressione in maschera','PRS1.TotalLeak':'Perdite totali, sfiato compreso','PRS1.SnoreCount':'Russamenti','PRS1.FlexPressure':'Pressione Flex media','PRS1.AveragePressure':'Pressione media'};
const UNITS={index:'indice','count/interval':'per intervallo'};
export const unitName=unit=>UNITS[unit]??unit;
const EVENTS={'Obstructive apnea':'Apnea ostruttiva','Central apnea':'Apnea centrale','Apnea':'Apnea','Hypopnea':'Ipopnea',
 'RERA':'RERA','Clear airway apnea':'Apnea a vie aperte','Flow limitation':'Limitazione di flusso','Vibratory snore':'Russamento vibratorio','Variable breathing':'Respiro variabile','Periodic breathing':'Respiro periodico','Large leak':'Perdita elevata','Pressure pulse':'Impulso di pressione'};
export const eventName=text=>Object.hasOwn(EVENTS,text)?EVENTS[text]:text;
