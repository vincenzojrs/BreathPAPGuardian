// SPDX-License-Identifier: GPL-3.0-or-later
// Calcola e salva le notti senza risultato Glasgow, fuori dal thread della pagina.
import {openArchive} from '../archive/open.js';

onmessage=async()=>{
 try{
  await (await openArchive()).analyzeGlasgow(night=>postMessage({night}));
  postMessage({});
 }catch(e){postMessage({failed:e.message});}
};
