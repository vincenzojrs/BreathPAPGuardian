// SPDX-License-Identifier: GPL-3.0-or-later
// Numeri, durate, orari e nomi come li mostra la pagina.
export const number=v=>Number.isFinite(v)?v.toLocaleString('it-IT',{maximumFractionDigits:2,signDisplay:'negative'}):'-';
export function duration(hours){const minutes=Math.round(hours*60);return `${Math.floor(minutes/60)} h ${String(minutes%60).padStart(2,'0')} min`;}
// Ora dell'apparecchio, senza conversioni di fuso.
export const clock=(time,thousandths=false)=>new Date(time).toISOString().slice(11,thousandths?23:19).replace('.',',');
export const NAMES={'Flow.40ms':'Flusso','Press.40ms':'Pressione ad alta risoluzione','MaskPress.2s':'Pressione in maschera','Press.2s':'Pressione IPAP','EprPress.2s':'Pressione EPAP','Leak.2s':'Perdite','RespRate.2s':'Frequenza respiratoria','TidVol.2s':'Volume corrente','MinVent.2s':'Ventilazione al minuto','TgtVent.2s':'Ventilazione obiettivo','Snore.2s':'Russamento','FlowLim.2s':'Limitazione di flusso',
 'PRS1.Flow':'Flusso','PRS1.Pressure':'Pressione impostata','PRS1.EPAP':'EPAP impostata','PRS1.IPAP':'IPAP impostata','PRS1.MaskPressure':'Pressione in maschera','PRS1.TotalLeak':'Perdite totali, sfiato compreso','PRS1.SnoreCount':'Russamenti','PRS1.FlexPressure':'Pressione Flex media','PRS1.AveragePressure':'Pressione media',
 'glasgow':'Glasgow','polar:ecg':'ECG','polar:hr':'Frequenza cardiaca','polar:rr':'Intervalli R-R','polar:hrv':'HRV (RMSSD, candidato)'};
// I canali dei sensori si chiamano sensor:<unità>:<nome>.
export const sensorName=label=>label.split(':').slice(2).join(':');
const UNITS={index:'indice','count/interval':'per intervallo'};
export const unitName=unit=>UNITS[unit]??unit;
// Motivi e avvisi di Glasgow, scritti in inglese nel motore come nella v1.
const GLASGOW={'High-resolution flow unavailable. Import BRP EDF data.':'manca il flusso ad alta risoluzione (file BRP).',
 'No analyzable 25 Hz flow with complete inspirations.':'nessun flusso a 25 Hz con inspirazioni complete.',
 'Skipped flow segment: expected 25 Hz.':'Escluso un tratto di flusso non a 25 Hz.',
 'No complete inspirations in a flow run; its duration is excluded.':'Un tratto senza inspirazioni complete non è contato.',
 'Flow run shorter than 51 samples excluded.':'Escluso un tratto di flusso più corto di 51 campioni.',
 'Manca una parte del flusso.':'manca una parte del flusso.',
 'Less than five minutes analyzed; interpret short runs cautiously.':'Meno di cinque minuti analizzati: leggere con cautela.'};
export const glasgowText=text=>GLASGOW[text]??text.replace('Unsupported flow unit:','unità del flusso non supportata:');
// Lo scarto che l'esportatore ha già messo negli orari.
export const shiftText=({applied,offsetNs})=>applied?`scarto di ${number(Number(BigInt(offsetNs))/1e9)} s già applicato`:'nessuno scarto applicato dall\'esportatore';
// Errori del lettore PolarPAP, scritti in inglese nel motore come nella v1.
const POLAR=[[/session\.json not found/,'manca session.json: scegli una cartella di sessione completa o il suo ZIP.'],[/^Missing (\w+) CSV/,'manca il file $1.'],
 [/^Duplicate file name.*: /,'file ripetuto: '],[/^Invalid time zone/,'fuso non valido.'],[/not monotonic/,'gli orari tornano indietro sull\'orologio del ventilatore: la registrazione va divisa al cambio d\'ora.'],
 [/^Unsupported PolarPAP session schema/,'versione di PolarPAP non supportata.']];
export function polarText(message){
 const found=POLAR.find(([pattern])=>pattern.test(message));
 return found?'Registrazione Polar: '+message.match(found[0])[0].replace(found[0],found[1])+(found[0].source.endsWith(': ')?message.replace(found[0],''):''):message;
}
const EVENTS={'Obstructive apnea':'Apnea ostruttiva','Central apnea':'Apnea centrale','Apnea':'Apnea','Hypopnea':'Ipopnea',
 'RERA':'RERA','Clear airway apnea':'Apnea a vie aperte','Flow limitation':'Limitazione di flusso','Vibratory snore':'Russamento vibratorio','Variable breathing':'Respiro variabile','Periodic breathing':'Respiro periodico','Large leak':'Perdita elevata','Pressure pulse':'Impulso di pressione'};
export const eventName=text=>Object.hasOwn(EVENTS,text)?EVENTS[text]:text;
