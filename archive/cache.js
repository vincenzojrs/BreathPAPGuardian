// SPDX-License-Identifier: GPL-3.0-or-later
// Memoria con un limite in byte: per prima esce la voce usata meno di recente.
export function createCache(limit){
 const entries=new Map();let bytes=0;
 const drop=key=>{bytes-=entries.get(key)?.size??0;entries.delete(key);};
 return {
  delete:drop,
  get bytes(){return bytes;},
  get(key){
   const entry=entries.get(key);if(!entry)return undefined;
   entries.delete(key);entries.set(key,entry);
   return entry.value;
  },
  // Ciò che da solo supera il limite non si tiene.
  set(key,value,size){
   drop(key);
   if(size>limit)return;
   while(bytes+size>limit)drop(entries.keys().next().value);
   entries.set(key,{value,size});bytes+=size;
  },
  clear(){entries.clear();bytes=0;}
 };
}
