// SPDX-License-Identifier: GPL-3.0-or-later
// L'unico punto che sceglie il lettore, dal nome del file.
import {readEDF,readTags,VERSION as EDF} from '../engine/edf.js';
import {parse,properties,isData,isProperties,VERSION as PHILIPS} from '../engine/philips.js';
import {createDecoder} from '../engine/dreamstation2.js';

const {decrypt}=createDecoder();
export const isPhilips=name=>isData(name)||isProperties(name);
export const readerOf=name=>isPhilips(name)?PHILIPS:EDF;
// DreamStation 2: ogni file è in una busta cifrata.
export const encrypted=name=>/\.(b0[125]|bin)$/i.test(name);

export async function interpret(name,bytes){
 if(!isData(name))return readEDF(bytes,name);
 return parse(encrypted(name)?await decrypt(bytes):bytes,name);
}
// Identità dell'apparecchio: Identification.tgt oppure PROP.TXT e PROP.BIN.
export async function identify(name,bytes){
 if(!isProperties(name))return readTags(bytes);
 const {tags,model}=properties(new TextDecoder().decode(encrypted(name)?await decrypt(bytes):bytes));
 return encrypted(name)?{...tags,PNA:'Philips DreamStation 2 '+model}:tags;
}
