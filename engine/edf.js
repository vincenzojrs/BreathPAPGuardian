// SPDX-License-Identifier: GPL-3.0-or-later
// Lettore EDF ResMed, portato da web/core.js della v1.
export const VERSION='resmed-edf-v1';
// Il riepilogo STR ha un record per giorno.
export const isSummary=name=>/^STR(?:\(|\.|$)/i.test(name);
export function readEDF(buffer,name){
 const bytes=new Uint8Array(buffer),dv=new DataView(buffer),dec=new TextDecoder('utf-8'),txt=(p,n)=>dec.decode(bytes.subarray(p,p+n)).trim();
 if(bytes.length<256)throw Error('Incomplete EDF header');
 const ns=Number(txt(252,4)),nr=Number(txt(236,8)),duration=Number(txt(244,8)),header=Number(txt(184,8));
 if(!Number.isInteger(ns)||ns<1||ns>1000||!Number.isInteger(nr)||(nr<0&&!(nr===-1&&bytes.length<=header))||header!==256+256*ns)throw Error('Unsupported EDF structure');
 // Header-only files (possibly with signal headers not yet written) are sessions the device never finalized.
 if(bytes.length<=header&&(nr===-1||nr===0)){const error=Error('EDF contains only its header: no recorded samples yet. Reimport after the recording is finalized.');error.code='EDF_NO_DATA';throw error;}
 const date=txt(168,8).split('.').map(Number),time=txt(176,8).split('.').map(Number),year=date[2]>=85?1900+date[2]:2000+date[2],start=Date.UTC(year,date[1]-1,date[0],...time);
 if(!Number.isFinite(start)||duration<0)throw Error('Invalid EDF times');let pos=256;const fields=[];
 for(const width of [16,80,8,8,8,8,8,80,8,32]){fields.push(Array.from({length:ns},(_,i)=>txt(pos+i*width,width)));pos+=ns*width;}
 const counts=fields[8].map(Number);if(counts.some(n=>!Number.isInteger(n)||n<0))throw Error('Invalid sample count');const stride=counts.reduce((a,b)=>a+b,0)*2;
 if(header+nr*stride!==bytes.length)throw Error('Inconsistent EDF size');const signals=[],events=[];let offset=0;
 const summary=isSummary(name);
 for(let c=0;c<ns;c++){const label=fields[0][c],n=counts[c];
 if(label==='EDF Annotations'){for(let r=0;r<nr;r++){const raw=dec.decode(bytes.subarray(header+r*stride+offset,header+r*stride+offset+n*2));for(const tal of raw.split('\0')){const chunks=tal.split('\x14'),tim=chunks.shift().split('\x15');for(const text of chunks.filter(Boolean)){const onset=Number(tim[0]);if(Number.isFinite(onset))events.push({time:start+onset*1000,duration:Number(tim[1]||0),text});}}}}
 else if(label!=='Crc16'&&duration>0&&n>0){const [pmin,pmax,dmin,dmax]=[3,4,5,6].map(j=>Number(fields[j][c]));if(dmin===dmax)throw Error('Invalid EDF scale');const values=new Float64Array(n*nr);for(let r=0;r<nr;r++)for(let j=0;j<n;j++){const raw=dv.getInt16(header+r*stride+offset+j*2,true);values[r*n+j]=summary&&raw===-1?NaN:pmin+(raw-dmin)*(pmax-pmin)/(dmax-dmin);}signals.push({label,unit:fields[2][c],dt:duration/n,start,values,name,samplesPerRecord:n});}offset+=n*2;}
 return {name,start,duration:nr*duration,recordDuration:duration,records:nr,summary,signals,events};
}
// Righe "#CHIAVE valore" di Identification.tgt.
export function readTags(buffer){
 const tags={};for(const m of new TextDecoder().decode(buffer).matchAll(/#(\w+)\s+([^\r\n]+)/g))tags[m[1]]=m[2].trim();
 return tags;
}
