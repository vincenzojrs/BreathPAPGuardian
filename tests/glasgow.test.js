// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {analyzeChannel, heatBins, breathStats, COMPONENTS} = require('../engine/glasgow.js');
const {wave} = require('./synthetic/waves.js');

// Golden values obtained from unmodified upstream FlowLimits.js at
// 7529ae400f0c8cc680c0c9c2aec2552c1dbbb88a (not recomputed by the adapter).
const GOLDEN=[
 {count:71,components:{skew:0,spike:0,flatTop:0,topHeavy:0,multiPeak:0,noPause:.99,inspirRate:0,multiBreath:.01,ampVar:0}},
 {count:71,components:{skew:0,spike:0,flatTop:1,topHeavy:1,multiPeak:0,noPause:.99,inspirRate:0,multiBreath:.01,ampVar:0}},
 {count:115,components:{skew:0,spike:0,flatTop:0,topHeavy:0,multiPeak:0,noPause:.99,inspirRate:.95,multiBreath:.01,ampVar:0}}
];
const start=Date.UTC(2024,0,1,22);
function channel(values=wave(),unit='L/s',dt=.04){return {unit,segments:[{start,dt,values}]};}
test('25 Hz analysis reports nine fractions, finite GI and correct time span',()=>{
 const r=analyzeChannel(channel());assert.equal(r.status,'ok');assert.equal(r.seconds,300);assert(r.inspirations>60);
 assert.equal(Object.keys(r.components).length,9);assert.equal(r.overall,Math.round(COMPONENTS.reduce((s,[k])=>s+r.components[k],0)*100)/100);
 for(const v of Object.values(r.components))assert(v>=0&&v<=1);
 assert(r.sessions[0].breaths.every(b=>b.time>=start&&b.end<start+300000));
});
test('unit conversion L/s and L/min gives identical components and breaths',()=>{
 const a=wave(),b=Float64Array.from(a,x=>x*60);
 assert.deepEqual(analyzeChannel(channel(a)),analyzeChannel(channel(b,'L/min')));
});
test('matches golden outputs from unmodified upstream for three waveforms',()=>{
 for(const kind of [0,1,2]){
  const r=analyzeChannel(channel(wave(300,kind)));
  assert.deepEqual(r.components,GOLDEN[kind].components);
  assert.equal(r.inspirations,GOLDEN[kind].count);
 }
 // The flat waveform contributes Top Heavy: our nine-component total is 3,
 // while the legacy eight-component prepIndices total is 2.
 assert.equal(analyzeChannel(channel(wave(300,1))).overall,3);
});
test('no data, flat signals and short runs stay unavailable, never a perfect GI',()=>{
 for(const ch of [null,channel(new Float64Array(1000)),channel(new Float64Array(1000).fill(.5)),channel(new Float64Array(20)),channel(Float64Array.of(NaN,NaN))]){
  const r=analyzeChannel(ch);assert.equal(r.status,'unavailable');assert.equal(r.overall,undefined);
 }
});
test('unsupported rate and units are rejected instead of silently resampled',()=>{
 assert.equal(analyzeChannel(channel(wave(),'L/s',.02)).status,'unavailable');
 assert.equal(analyzeChannel(channel(wave(),'mystery')).status,'unavailable');
});
test('NaN runs and recording gaps are independent and retain absolute time',()=>{
 const a=wave(60),b=wave(120,1),ch={unit:'L/s',segments:[{start,dt:.04,values:a},{start:start+300000,dt:.04,values:b}]};
 const r=analyzeChannel(ch);assert.equal(r.seconds,180);assert.equal(r.sessions.length,2);
 assert.equal(r.sessions[1].start,start+300000);
 assert(r.sessions[1].breaths.every(x=>x.time>=start+300000));
 const joined=new Float64Array(a.length+100+b.length);joined.set(a);joined.fill(NaN,a.length,a.length+100);joined.set(b,a.length+100);
 const split=analyzeChannel(channel(joined));assert.equal(split.seconds,180);assert.equal(split.sessions.length,2);
 for(const [k] of COMPONENTS){const expected=Math.round((r.sessions[0].components[k]*60+r.sessions[1].components[k]*120)/180*100)/100;assert.equal(r.components[k],expected);}
});
test('il flusso Philips a 5 Hz non dà Glasgow', () => {
  const r = analyzeChannel(channel(wave(), 'L/min', .2));
  assert.equal(r.status, 'unavailable');
  assert.equal(r.overall, undefined);
  assert.deepEqual(r.warnings, ['Skipped flow segment: expected 25 Hz.']);
});
test('senza canale di flusso il risultato è non disponibile', () => {
  assert.equal(analyzeChannel(undefined).reason, 'High-resolution flow unavailable. Import BRP EDF data.');
});
test('un tratto a frequenza diversa non entra nel risultato', () => {
  const ok = channel(wave()), mixed = {unit: 'L/s', segments: [...ok.segments, {start: start + 600000, dt: .2, values: wave()}]};
  const r = analyzeChannel(mixed);
  assert.equal(r.seconds, 300);
  assert.deepEqual(r.components, analyzeChannel(ok).components);
  assert.deepEqual(r.warnings, ['Skipped flow segment: expected 25 Hz.']);
});
test('i campioni di ingresso restano invariati', () => {
  const values = wave(), copy = values.slice();
  analyzeChannel(channel(values));
  assert.deepEqual(values, copy);
});
test('le colonne contano ogni inspirazione una volta e lasciano vuote le pause', () => {
  const r = analyzeChannel(channel()), bins = heatBins(r, start, start + 600000, 20);
  assert.equal(bins.length, 20);
  assert.equal(bins.reduce((s, b) => s + b.count, 0), r.inspirations);
  assert.ok(bins.slice(10).every(b => b.count === 0));
  for (const b of bins) if (b.count) assert.ok(Math.abs(b.overall - COMPONENTS.reduce((s, [k]) => s + b[k], 0)) < 1e-9);
});
test('un intervallo vuoto o un risultato non disponibile danno solo colonne vuote', () => {
  const ok = analyzeChannel(channel());
  for (const bins of [heatBins(ok, start, start, 3), heatBins(analyzeChannel(undefined), start, start + 300000, 3)])
    assert.deepEqual(bins.map(b => b.count), [0, 0, 0]);
});
test('le statistiche per respiro contano i difetti di ogni inspirazione', () => {
  // Onda a cima piatta: 71 inspirazioni, tutte Flat Top e Top Heavy, 70 anche No Pause (.99) e una Multi Breath (.01).
  assert.deepEqual(breathStats(analyzeChannel(channel(wave(300, 1)))), {min: 3, med: 3, p95: 3, p995: 3, mean: 3});
  const mixed = {status: 'ok', sessions: [[0, 1], [2, 9]].map(list => ({breaths: list.map(overall => ({indices: {overall}}))}))};
  const s = breathStats(mixed);
  assert.deepEqual([s.min, s.med, s.mean], [0, 1.5, 3]);
  assert.ok(Math.abs(s.p95 - 7.95) < 1e-9 && Math.abs(s.p995 - 8.895) < 1e-9);
  assert.equal(breathStats(analyzeChannel(undefined)), null);
});
