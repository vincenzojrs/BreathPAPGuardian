// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {movingMean, stats, episodes, displayUnit} = require('../engine/stats.js');
const {readEDF} = require('../engine/edf.js');
const {buildNights} = require('../engine/nights.js');
const {sampleNight} = require('./synthetic/sample-night.js');

const rows = (...list) => list.map(([key, value]) => ({key, value}));
const smoothed = (list, days) => movingMean(list, 'value', days).map(r => r.smoothed);

test('la media segue il calendario e salta i valori assenti', () => {
  assert.deepEqual(smoothed(rows(['2024-01-01', 1], ['2024-01-02', null], ['2024-01-10', 3]), 3), [1, null, 3]);
});

test('il bordo della finestra è compreso, anche tra mesi e anni diversi', () => {
  const list = rows(['2023-12-30', 2], ['2023-12-31', 4], ['2024-01-01', 9], ['2024-03-01', 5]);
  assert.deepEqual(smoothed(list, 3), [2, 3, 5, 5]);
  assert.deepEqual(smoothed(list, 2), [2, 3, 6.5, 5]);
  assert.deepEqual(smoothed(list, 1), [2, 4, 9, 5]);
});

test('NaN e valori mancanti non contano, lo zero sì, e le righe restano intatte', () => {
  const list = rows(['2024-01-01', 0], ['2024-01-02', NaN], ['2024-01-03', undefined], ['2024-01-04', 4]);
  const copy = structuredClone(list);
  assert.deepEqual(smoothed(list, 7), [0, null, null, 2]);
  assert.deepEqual(list, copy);
  assert.deepEqual(smoothed([], 7), []);
});

// Le "operazioni" sono le letture delle righe: non dipendono dalla velocità della macchina.
const reads = (nights, days) => {
  let count = 0;
  movingMean(Array.from({length: nights}, (_, i) => ({
    get key() { count++; return new Date(Date.UTC(2020, 0, 1 + i)).toISOString().slice(0, 10); },
    get value() { count++; return 1; },
  })), 'value', days);
  return count;
};

test('il doppio delle notti costa al massimo il doppio delle letture, anche senza smoothing', () => {
  for (const days of [1, 30]) {
    const [half, full] = [reads(1000, days), reads(2000, days)];
    assert.ok(full <= half * 2.05, `finestra ${days}: da ${half} a ${full} letture`);
  }
});

const segment = (values, more = {}) => ({start: 0, dt: 1, values: Float64Array.from(values), ...more});
const channel = (unit, ...segments) => ({unit, segments});

test('percentili interpolati e media, nell unità mostrata', () => {
  const ch = channel('L/s', segment([4, 1, NaN, 3, 2, 5]));
  assert.deepEqual(stats(ch), {min: 60, med: 180, p95: 288, p995: 298.8, mean: 180, count: 5});
  assert.deepEqual([...ch.segments[0].values], [4, 1, NaN, 3, 2, 5], 'campioni invariati');
  assert.equal(stats(channel('L', segment([0.5]))).med, 500);
  assert.deepEqual(['L/s', 'L', 'cmH2O', ''].map(displayUnit), ['L/min', 'mL', 'cmH2O', 'index']);
});

test('gli zeri si escludono solo a richiesta; senza valori non c è uno zero inventato', () => {
  const ch = channel('', segment([0, 0, 6]));
  assert.equal(stats(ch).med, 0);
  assert.deepEqual(stats(ch, true), {min: 6, med: 6, p95: 6, p995: 6, mean: 6, count: 1});
  assert.equal(stats(channel('', segment([NaN]))), null);
  assert.equal(stats(channel('', segment([0])), true), null);
  assert.equal(stats(undefined), null);
});

test('gli intervalli Philips pesano per durata', () => {
  const s = stats(channel('L/min', segment([10], {step: true, dt: 110}), segment([100], {start: 110000, step: true, dt: 10})));
  assert.equal(s.med, 10);
  assert.equal(s.p95, 100);
  assert.equal(s.mean, 17.5);
  // Pesi uguali: la mediana è il primo valore che raggiunge metà della durata.
  assert.equal(stats(channel('', segment([10, 20], {step: true, dt: 60}))).med, 10);
});

test('la notte campione', () => {
  const night = buildNights(sampleNight().filter(f => f.path.endsWith('.edf')).map(f => ({
    path: f.path, imported: 1, parsed: readEDF(new Uint8Array(f.data).slice().buffer, path.basename(f.path)),
  }))).nights[1];
  const press = stats(night.channels['Press.2s']), flow = stats(night.channels['Flow.40ms']);
  for (const [actual, expected] of [[press.min, 6], [press.med, 8], [press.p95, 10], [press.mean, 23 / 3], [flow.min, -30], [flow.mean, 0]])
    assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} invece di ${expected}`);
});

test('episodi: sopra la soglia, uniti tra tratti contigui e interrotti da vuoti', () => {
  const at = (start, ...values) => segment(values, {start, dt: 30});
  assert.deepEqual(episodes(channel('', at(0, 1, 0, 1), at(90000, 1))), {count: 2, minutes: 1.5});
  assert.deepEqual(episodes(channel('', at(0, 1), at(31000, 1))), {count: 2, minutes: 1});
  assert.deepEqual(episodes(channel('', at(0, 1, NaN, 1))), {count: 2, minutes: 1});
  assert.deepEqual(episodes(channel('', at(0, 0.5, 0.6)), 0.5), {count: 1, minutes: 0.5});
  // Fino a 1 ms di distacco i due tratti restano contigui.
  assert.equal(episodes(channel('', at(0, 1), at(30001, 1))).count, 1);
  assert.equal(episodes(channel('', at(0, 1), at(30001.2, 1))).count, 2);
  assert.equal(episodes(undefined), null);
});
