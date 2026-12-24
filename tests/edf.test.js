// SPDX-License-Identifier: GPL-3.0-or-later
// I primi otto test vengono da tests/edf-empty.test.js della v1.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {readEDF, readTags} = require('../engine/edf.js');
const {writeEDF, writeEVE} = require('./synthetic/edf.js');

const buffer = data => new Uint8Array(data).slice().buffer;

function fixture(records=-1,payloadRecords=0,ns=3){
 const header=256+256*ns,stride=ns*25*2,bytes=new Uint8Array(header+payloadRecords*stride);bytes.fill(32,0,header);
 const field=(at,width,value)=>{const s=String(value).padEnd(width,' ');for(let i=0;i<width;i++)bytes[at+i]=s.charCodeAt(i);};
 field(0,8,0);field(168,8,'20.10.26');field(176,8,'02.07.05');field(184,8,header);field(236,8,records);field(244,8,'60.00');field(252,4,ns);
 let offset=256;
 for(const [width,value]of [[16,'Flow.40ms'],[80,''],[8,'L/s'],[8,-1],[8,1],[8,-32768],[8,32767],[80,''],[8,25],[32,'']]){
  for(let i=0;i<ns;i++)field(offset+i*width,width,value);
  offset+=ns*width;
 }
 return bytes.buffer;
}
test('reported 1024-byte EDF with -1 records is explicitly classified as no samples',()=>{
 const buffer=fixture();assert.equal(buffer.byteLength,1024);
 assert.throws(()=>readEDF(buffer,'empty.edf'),e=>e.code==='EDF_NO_DATA');
});
test('zero-record header-only EDF is also skipped',()=>assert.throws(()=>readEDF(fixture(0),'empty.edf'),e=>e.code==='EDF_NO_DATA'));
test('finalized EDF containing samples remains importable',()=>{
 const p=readEDF(fixture(1,1),'complete.edf');assert.equal(p.records,1);assert.equal(p.signals.length,3);assert.equal(p.signals[0].values.length,25);
});
test('unknown count with actual samples is not silently discarded as empty',()=>assert.throws(()=>readEDF(fixture(-1,1),'unfinished.edf'),e=>e.code!=='EDF_NO_DATA'));
test('truncated declared recording is still an error',()=>assert.throws(()=>readEDF(fixture(1,0),'truncated.edf'),e=>e.code!=='EDF_NO_DATA'));
test('main-header-only EDF (signal headers never written) is classified as no samples',()=>{
 const buffer=fixture(-1,0,2).slice(0,256);assert.equal(buffer.byteLength,256);
 assert.throws(()=>readEDF(buffer,'20261130_145940_EVE.edf'),e=>e.code==='EDF_NO_DATA');
});
test('main-header-only EDF declaring records is still an error',()=>{
 assert.throws(()=>readEDF(fixture(5,0,2).slice(0,256),'truncated.edf'),e=>e.code!=='EDF_NO_DATA');
});
test('invalid header dimensions are still an error',()=>{
 const buffer=fixture();new Uint8Array(buffer)[252]=48;
 assert.throws(()=>readEDF(buffer,'invalid.edf'),e=>e.code!=='EDF_NO_DATA');
});
test('un EVE riporta istanti, durate e testi', () => {
  const start = Date.UTC(2026, 11, 20, 22);
  const p = readEDF(buffer(writeEVE({start, events: [{onset: 600, duration: 12, text: 'Obstructive apnea'}]})), 'x_EVE.edf');
  assert.deepEqual(p.events, [{time: start + 600000, duration: 12, text: 'Obstructive apnea'}]);
});
test('nello STR il valore grezzo -1 è assente, altrove è un numero', () => {
  const data = writeEDF({start: 0, recordSeconds: 60, signals: [{label: 'x', unit: '', samples: 1, values: [-0.01]}]});
  assert.ok(Number.isNaN(readEDF(buffer(data), 'STR.edf').signals[0].values[0]));
  assert.ok(Math.abs(readEDF(buffer(data), 'x_PLD.edf').signals[0].values[0] + 0.01) < 1e-9);
});
test('Identification.tgt dà le sue etichette', () => {
  assert.deepEqual(readTags(buffer(Buffer.from('#SRN 123\r\n#PNA AirSense_10\r\n'))), {SRN: '123', PNA: 'AirSense_10'});
});
