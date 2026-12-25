// SPDX-License-Identifier: GPL-3.0-or-later
// Lettura e import di una registrazione Polar, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';

onmessage=async({data:{method,files,options}})=>{
 try{
  const archive=await openArchive();
  postMessage({result:await archive[method](files,options,{onProgress:progress=>postMessage({progress})})});
 }catch({code,message}){postMessage({error:{code,message}});}
};
