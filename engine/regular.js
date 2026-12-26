// SPDX-License-Identifier: GPL-3.0-or-later
// Canali regolari binari (ADR 0004): tipi, riassunto per la vista larga e blocchi compressi dell'originale.
import {hex,through} from './polar-blocks.js';

// Campioni per gruppo del riassunto e per blocco salvato.
export const BIN=128,BLOCK=65536;
export const DTYPES={int16:Int16Array,uint16:Uint16Array,int32:Int32Array,float32:Float32Array,float64:Float64Array};
export const decode=(bytes,dtype)=>new DTYPES[dtype](bytes);
// Un campione che raggiunge un limite dichiarato è di qualità insufficiente.
export const excluded=(v,range)=>!!range&&(v<=range[0]||v>=range[1]);

// Quattro valori per gruppo: minimo e massimo di tutti i campioni, poi dei soli validi. NaN se non ce ne sono.
export function envelope(values,range){
 const out=new Float64Array(4*Math.ceil(values.length/BIN)).fill(NaN);
 for(let i=0;i<values.length;i++){
  const v=values[i];if(!Number.isFinite(v))continue;
  const at=4*Math.floor(i/BIN);
  if(!(out[at]<=v))out[at]=v;
  if(!(out[at+1]>=v))out[at+1]=v;
  if(excluded(v,range))continue;
  if(!(out[at+2]<=v))out[at+2]=v;
  if(!(out[at+3]>=v))out[at+3]=v;
 }
 return out;
}

// bytes: il file originale. -> {stored, blocks:[{at, length, sha256}]}; at e length sono nel file compresso.
export async function packBlocks(bytes,dtype){
 const size=BLOCK*DTYPES[dtype].BYTES_PER_ELEMENT,blocks=[],parts=[];let at=0;
 for(let from=0;from<bytes.byteLength;from+=size){
  const raw=new Uint8Array(bytes,from,Math.min(size,bytes.byteLength-from));
  const packed=await through(raw,new CompressionStream('deflate')),sha256=await hex(raw);
  // L'originale resta solo compresso: prima di salvarlo si controlla che torni identico.
  if(await hex(await through(packed,new DecompressionStream('deflate')))!==sha256)throw Error('La compressione non restituisce l\'originale. Niente è stato salvato.');
  blocks.push({at,length:packed.byteLength,sha256});parts.push(packed);at+=packed.byteLength;
 }
 return {stored:new Blob(parts),blocks};
}
export async function readBlock(packed,sha256,dtype){
 const broken=()=>Error('Blocco del sensore alterato o illeggibile: reimporta la registrazione.');
 const raw=await through(packed,new DecompressionStream('deflate')).catch(()=>{throw broken();});
 if(await hex(raw)!==sha256)throw broken();
 return decode(raw,dtype);
}
