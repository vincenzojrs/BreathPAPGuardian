// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {movingMean} = require('../engine/stats.js');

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
