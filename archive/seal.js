// SPDX-License-Identifier: GPL-3.0-or-later
// Cifratura del formato pubblicato, versione 1: chiavi, chiave di recupero e file cifrati (ADR 0002 e 0005).
import {hex,through} from '../engine/polar-blocks.js';
import {fail} from './archive.js';

const VERSION=1,MAGIC='SLGD',LABEL='sleep-guardian/1/';
export const BLOCK=1,MANIFEST=2;
// Base32 di Crockford: senza I, L, O, U.
const ALPHABET='0123456789ABCDEFGHJKMNPQRSTVWXYZ';

const utf8=text=>new TextEncoder().encode(text);
const random=n=>crypto.getRandomValues(new Uint8Array(n));
const join=(...parts)=>{
 const out=new Uint8Array(parts.reduce((n,p)=>n+p.byteLength,0));let at=0;
 for(const p of parts){out.set(new Uint8Array(p.buffer??p,p.byteOffset??0,p.byteLength),at);at+=p.byteLength;}
 return out;
};
const damaged=()=>fail('DAMAGED','File cifrato alterato, incompleto o di un altro archivio.');
const newer=()=>fail('ARCHIVE_NEWER','L\'archivio è di una versione più recente di Sleep Guardian: non viene toccato.');

function parseHeader(header){
 if(header?.format!=='sleep-guardian')throw damaged();
 if(header.version>VERSION)throw newer();
 if(header.version!==VERSION||!/^[0-9a-f]{32}$/.test(header.id))throw damaged();
 let key;
 try{key=Uint8Array.from(atob(header.key),c=>c.charCodeAt(0));}catch{throw damaged();}
 if(key.length!==60)throw damaged();
 const id=Uint8Array.from(header.id.match(/../g),x=>parseInt(x,16));
 // La chiave avvolta è legata a versione e archivio.
 return {id,nonce:key.slice(0,12),wrapped:key.slice(12),aad:join(utf8(MAGIC),Uint8Array.of(VERSION),id)};
}

const derive=(from,id,use,algorithm,usages)=>crypto.subtle.deriveKey({name:'HKDF',hash:'SHA-256',salt:id,info:utf8(LABEL+use)},from,algorithm,false,usages);
const AES={name:'AES-GCM',length:256};
const hkdf=bytes=>crypto.subtle.importKey('raw',bytes,'HKDF',false,['deriveKey']);
const wrapping=async(recovery,id,usages)=>derive(await hkdf(recovery),id,'wrap',AES,usages);

const checkOf=async key=>new Uint8Array(await crypto.subtle.digest('SHA-256',join(utf8(LABEL+'recovery'),key))).slice(0,3);
// 35 byte, cioè 280 bit: esattamente 56 caratteri.
function writeRecovery(bytes){
 const bits=Array.from(bytes,b=>b.toString(2).padStart(8,'0')).join('');
 return bits.match(/.{5}/g).map(g=>ALPHABET[parseInt(g,2)]).join('').match(/.{4}/g).join('-');
}
async function readRecovery(text){
 const typed=String(text).toUpperCase().replace(/[\s-]/g,'').replaceAll('O','0').replace(/[IL]/g,'1');
 const wrong=()=>fail('BAD_KEY','La chiave di recupero non è scritta correttamente: controlla i 56 caratteri.');
 if(typed.length!==56||[...typed].some(c=>!ALPHABET.includes(c)))throw wrong();
 const bits=Array.from(typed,c=>ALPHABET.indexOf(c).toString(2).padStart(5,'0')).join('');
 const bytes=Uint8Array.from(bits.match(/.{8}/g),b=>parseInt(b,2)),key=bytes.slice(0,32),check=await checkOf(key);
 if(check.some((b,i)=>b!==bytes[32+i]))throw wrong();
 return key;
}

// Un archivio nuovo. recovery va mostrata una volta e mai salvata; master resta sul dispositivo, non esportabile.
export async function createKeys(){
 const id=random(16),master=random(32),recovery=random(32),nonce=random(12);
 const header={format:'sleep-guardian',version:VERSION,id:Array.from(id,b=>b.toString(16).padStart(2,'0')).join(''),key:''};
 const aad=join(utf8(MAGIC),Uint8Array.of(VERSION),id);
 const wrapped=await crypto.subtle.encrypt({name:'AES-GCM',iv:nonce,additionalData:aad},await wrapping(recovery,id,['encrypt']),master);
 header.key=btoa(String.fromCharCode(...join(nonce,wrapped)));
 const written=writeRecovery(join(recovery,await checkOf(recovery)));
 const held=await hkdf(master);
 master.fill(0);recovery.fill(0);
 return {header,recovery:written,master:held};
}

export async function unlock(header,recovery){
 const {id,nonce,wrapped,aad}=parseHeader(header),key=await wrapping(await readRecovery(recovery),id,['unwrapKey']);
 try{return await crypto.subtle.unwrapKey('raw',wrapped,key,{name:'AES-GCM',iv:nonce,additionalData:aad},'HKDF',false,['deriveKey']);}
 catch{throw fail('WRONG_KEY','La chiave non apre questo archivio.');}
}

export async function openSeal(header,master){
 const {id}=parseHeader(header);
 const encrypt=await derive(master,id,'encrypt',AES,['encrypt','decrypt']);
 const names=await derive(master,id,'names',{name:'HMAC',hash:'SHA-256',length:256},['sign']);
 const nameOf=async(type,bytes)=>{
  const found=await crypto.subtle.sign('HMAC',names,join(Uint8Array.of(type),bytes));
  return Array.from(new Uint8Array(found),b=>b.toString(16).padStart(2,'0')).join('');
 };
 const params=head=>({name:'AES-GCM',iv:head.slice(6,18),additionalData:join(head.slice(0,6),id)});
 return {
  name:nameOf,
  async seal(type,bytes){
   const head=join(utf8(MAGIC),Uint8Array.of(VERSION,type),random(12));
   const packed=await through(bytes,new CompressionStream('deflate'));
   return {name:await nameOf(type,bytes),data:join(head,await crypto.subtle.encrypt(params(head),encrypt,packed))};
  },
  // Restituisce il contenuto solo se è autentico, del tipo atteso e quello che il nome promette.
  async open(type,name,data){
   const file=new Uint8Array(data);
   if(file.length<34||MAGIC!==String.fromCharCode(...file.slice(0,4)))throw damaged();
   if(file[4]>VERSION)throw newer();
   if(file[4]!==VERSION||file[5]!==type)throw damaged();
   let plain;
   try{plain=await through(await crypto.subtle.decrypt(params(file),encrypt,file.subarray(18)),new DecompressionStream('deflate'));}
   catch{throw damaged();}
   if(await nameOf(type,new Uint8Array(plain))!==name)throw damaged();
   return plain;
  }
 };
}
