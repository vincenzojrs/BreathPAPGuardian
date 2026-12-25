// SPDX-License-Identifier: GPL-3.0-or-later
// L'import gira qui, fuori dal thread della pagina.
import {openArchive} from '../archive/browser.js';

onmessage=async({data})=>{
 try{
  const archive=await openArchive();
  postMessage({result:await archive.importSources(data.files,{onProgress:progress=>postMessage({progress})})});
 }catch({code,message,errors}){postMessage({error:{code,message,errors}});}
};
