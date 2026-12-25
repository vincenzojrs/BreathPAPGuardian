// SPDX-License-Identifier: GPL-3.0-or-later
// Con il server locale si usa il suo archivio, senza server quello del browser.
import {fail} from './archive.js';
import {openArchive as openBrowser} from './browser.js';
import {openPortable,headers} from './portable.js';

export async function openArchive(){
 const unreachable=()=>fail('SERVER_GONE','Il server di Sleep Guardian non risponde: controlla che sia avviato.');
 const response=await fetch('/api/status',{headers}).catch(()=>{throw unreachable();});
 // Solo un "non esiste" significa che non c'è un server: ogni altro esito si mostra, senza ripiegare in silenzio.
 if(response.status===404)return openBrowser();
 const status=response.ok?await response.json().catch(()=>null):null;
 if(status?.app!=='sleep-guardian')throw unreachable();
 return openPortable(status);
}
