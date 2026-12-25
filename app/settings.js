// SPDX-License-Identifier: GPL-3.0-or-later
// Impostazioni dell'apparecchio in righe leggibili, con le voci e i codici della v1. Un codice senza nome noto resta un codice.
import {number,clock} from './format.js';

const code=names=>v=>names[v]??'Codice '+number(v);
const unit=name=>v=>`${number(v)} ${name}`;
const pressure=unit('cmH2O'),toggle=code({0:'Spento',1:'Acceso'});
const resmed=mode=>{
 const prefix=mode===8?'S.AA.':'S.AV.';
 return [['Mode','Modalità',code({7:'ASV',8:'ASVAuto'})],
  ...[['EPAP','EPAP'],['MinEPAP','EPAP minima'],['MaxEPAP','EPAP massima'],['MinPS','PS minima'],['MaxPS','PS massima']].map(([key,label])=>[prefix+key,label,pressure]),
  ['maxIPAP','IPAP massima (calcolata)',pressure],
  ['S.Mask','Maschera',code({1:'Oronasale'})],['S.RampEnable','Rampa',toggle],['S.RampTime','Durata della rampa',unit('min')],
  ['S.HumLevel','Livello di umidità',number],['S.HumEnable','Umidificatore',toggle],['S.SmartStart','SmartStart',toggle],['S.ABFilter','Filtro antibatterico',toggle],
  ['S.Temp','Temperatura',v=>`${number(v)} °C / ${number(v*9/5+32)} °F`],['S.ClimateControl','Controllo del clima',code({0:'Automatico'})],
  ['S.PtAccess','Essentials',code({0:'Plus'})],['S.TempEnable','Temperatura attiva',code({0:'Spento',1:'Acceso',2:'Automatico'})]];
};
const word=v=>({Off:'Spento',Linear:'Lineare',Unknown:'Sconosciuto'}[v]??v);
const PHILIPS=[['Mode','Modalità',word],['Pressure','Pressione',pressure],['MinPressure','Pressione minima',pressure],['MaxPressure','Pressione massima',pressure],['EPAP','EPAP',pressure],['IPAP','IPAP',pressure],
 ['MinEPAP','EPAP minima',pressure],['MaxIPAP','IPAP massima',pressure],['MinPS','PS minima',pressure],['MaxPS','PS massima',pressure],['AutoTrialDays','Giorni di Auto-Trial',number],
 ['RampType','Tipo di rampa',word],['RampMinutes','Durata della rampa',unit('min')],['RampPressure','Pressione della rampa',pressure],['FlexMode','Modalità Flex',word],['FlexLevel','Livello Flex',number]];

// found: ciò che dà getSettings. -> [[voce, valore]]
export function settingRows({vendor,settings}){
 if(vendor==='Philips')return PHILIPS.filter(([key])=>settings[key]!==undefined).map(([key,label,text])=>[label,text(settings[key])]);
 const all={...settings,...(settings.Mode===7&&{maxIPAP:settings['S.AV.EPAP']+settings['S.AV.MaxPS']})};
 return resmed(settings.Mode).filter(([key])=>Number.isFinite(all[key])).map(([key,label,text])=>[label,text(all[key])]);
}
// Tutti i campi, come li dà l'apparecchio.
export function rawRows({vendor,summary,sessions}){
 const text=v=>Array.isArray(v)?v.map(number).join(', '):typeof v==='number'?number(v):String(v);
 if(vendor!=='Philips')return Object.entries(summary).map(([field,v])=>[field,text(v)]);
 return sessions.flatMap(({id,start,settings,rawSettings})=>[...Object.entries(settings),...Object.entries(rawSettings)].map(([field,v])=>[`${clock(start)} · sessione ${id}`,field,text(v)]));
}
