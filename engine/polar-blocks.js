// SPDX-License-Identifier: GPL-3.0-or-later
// ECG Polar a blocchi compressi indipendenti, su righe intere, con l'indice degli orari.
// Ricomposti sono il file originale byte per byte; una finestra ne apre solo quelli che tocca.
import {channels} from './polar.js';

export const ROWS=16384;
// Oltre ai bordi serve un campione per la linea e per il cursore.
const MARGIN=100;

export const hex=async bytes=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),x=>x.toString(16).padStart(2,'0')).join('');
export const through=(bytes,transform)=>new Response(new Blob([bytes]).stream().pipeThrough(transform)).arrayBuffer();
const parse=async(blob,zone,signal)=>(await channels({blobs:{'000_ecg.csv':blob},zone},['ecg'],signal)).ecg;

// -> {ecg:{header, blocks:[{at, length, sha256, first, last}]}, stored, edges}. at e length sono nel file compresso.
// edges ha solo la prima e l'ultima riga: basta al lettore per controllare l'ordine tra i file.
export async function packECG(blob,zone,rows=ROWS){
 const bytes=new Uint8Array(await blob.arrayBuffer()),channel=await parse(blob,zone);
 const times=channel.segments.flatMap(s=>Array.from(s.times));
 // Fine di ogni riga, intestazione compresa.
 const ends=[];
 for(let i=0;i<bytes.length;i++)if(bytes[i]===10)ends.push(i+1);
 if(bytes.length&&ends.at(-1)!==bytes.length)ends.push(bytes.length);
 if(ends.length-1!==times.length)throw Error('ECG CSV: le righe non corrispondono ai campioni.');
 const header=new TextDecoder().decode(bytes.subarray(0,ends[0])),blocks=[],parts=[];
 let from=0,at=0;
 for(let row=0;row<times.length;row+=rows){
  const count=Math.min(rows,times.length-row),end=ends[row+count],raw=bytes.subarray(from,end);
  const packed=await through(raw,new CompressionStream('deflate')),sha256=await hex(raw);
  // L'ECG resta solo compresso: prima di salvarlo si controlla che torni identico.
  const back=await through(packed,new DecompressionStream('deflate')).catch(()=>null);
  if(!back||await hex(back)!==sha256)throw Error('ECG: la compressione non restituisce l\'originale. Niente è stato salvato.');
  blocks.push({at,length:packed.byteLength,sha256,first:times[row],last:times[row+count-1]});
  parts.push(packed);from=end;at+=packed.byteLength;
 }
 const line=i=>bytes.subarray(ends[i-1],ends[i]);
 const edges=new Blob(times.length?[header,line(1),...times.length>1?[line(times.length)]:[]]:[header]);
 return {ecg:{header,blocks},stored:new Blob(parts),edges};
}

// Indici del primo e dell'ultimo blocco che toccano l'intervallo, null se nessuno.
export function selectBlocks({blocks},start,end){
 const touched=blocks.map((b,i)=>b.last>=start-MARGIN&&b.first<=end+MARGIN?i:-1).filter(i=>i>=0);
 return touched.length?[touched[0],touched.at(-1)]:null;
}

// load(blocco) -> i suoi byte compressi. I blocchi vicini si leggono di seguito: nessuna interruzione sul confine.
export async function readECG({header,blocks},zone,[first,last],load,signal){
 const parts=first?[header]:[];
 for(const block of blocks.slice(first,last+1)){
  const broken=()=>Error('Blocco ECG alterato o illeggibile.');
  const packed=await load(block);
  const raw=await through(packed,new DecompressionStream('deflate')).catch(()=>{throw broken();});
  if(await hex(raw)!==block.sha256)throw broken();
  parts.push(raw);
  signal?.throwIfAborted();
 }
 return parse(new Blob(parts),zone,signal);
}
