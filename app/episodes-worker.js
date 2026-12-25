// SPDX-License-Identifier: GPL-3.0-or-later
// Rilegge gli originali per contare gli episodi, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';

onmessage=async({data:{keys,requests}})=>{
 try{
  await (await openArchive()).episodes(keys,requests,night=>postMessage({night}));
 }catch(e){postMessage({failed:e.message});}
};
