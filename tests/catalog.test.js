// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {readEDF} = require('../engine/edf.js');
const {buildNights} = require('../engine/nights.js');
const {summarizeNight, nightKeys, buildNight} = require('../engine/catalog.js');
const {writeEVE} = require('./synthetic/edf.js');
const {sampleNight, summaryFile} = require('./synthetic/sample-night.js');
const {CASES} = require('./synthetic/edge-cases.js');

const file = (name, data, imported = 1) => ({path: name, imported, parsed: readEDF(new Uint8Array(data).slice().buffer, path.basename(name))});
const sample = () => sampleNight().filter(f => f.path.endsWith('.edf')).map(f => file(f.path, f.data));
const summaries = files => buildNights(files).nights.map(n => summarizeNight(n, files));
const close = (actual, expected) => assert.ok(Math.abs(actual - expected) < 1e-9, `${actual} invece di ${expected}`);

test('il riepilogo della notte campione', () => {
  const [only, night] = summaries(sample());
  assert.deepEqual(only, {key: '2026-12-19', usage: 4, intervals: [], events: null, channels: {}});
  assert.equal(night.key, '2026-12-20');
  assert.equal(night.usage, 3);
  assert.equal(night.intervals.length, 3);
  assert.deepEqual(night.events, {apnea: 4, hypopnea: 6});
  assert.equal(night.channels['Press.2s'].unit, 'cmH2O');
  close(night.channels['Press.2s'].all.mean, 23 / 3);
  assert.equal(night.channels['Leak.2s'].unit, 'L/min');
  close(night.channels['Leak.2s'].all.mean, 6);
  assert.ok(night.channels['RespRate.2s'].withoutZeros);
  assert.ok(!('withoutZeros' in night.channels['Press.2s']));
});

test('un EVE senza eventi vale zero, senza EVE non si sa', () => {
  const therapy = sample().filter(f => !/_EVE|STR/.test(f.path));
  assert.equal(summaries(therapy)[0].events, null);
  const empty = file('20261220_220000_EVE.edf', writeEVE({start: Date.UTC(2026, 11, 20, 22), events: [{onset: 0, duration: 0, text: 'Recording starts'}]}));
  assert.deepEqual(summaries([...therapy, empty])[0].events, {apnea: 0, hypopnea: 0});
  // Un CSL non dice nulla di apnee e ipopnee.
  const csl = file('20261220_220000_CSL.edf', writeEVE({start: Date.UTC(2026, 11, 20, 22), events: [{onset: 5, duration: 60, text: 'CSR Start'}]}));
  assert.equal(summaries([...therapy, csl])[0].events, null);
});

const NOON = Date.UTC(2026, 11, 20, 12);
const CROSSING = {
  'la notte campione': sample(),
  ...Object.fromEntries(Object.entries(CASES).map(([name, list]) => [name, list.map(c => file(...c))])),
  'STR di tre giorni': [file('STR.edf', summaryFile(Date.UTC(2026, 11, 18, 12), [200, 240, 180]))],
  'eventi a cavallo delle 12': [file('a_EVE.edf', writeEVE({start: NOON - 30000,
    events: [{onset: 0, duration: 10, text: 'Hypopnea'}, {onset: 60, duration: 10, text: 'Obstructive apnea'}]}))],
};

test('una notte per volta dà le stesse notti di tutti i file insieme', () => {
  for (const [what, files] of Object.entries(CROSSING)) {
    const whole = buildNights(files).nights;
    const keys = [...new Set(files.flatMap(f => nightKeys(f.parsed)))].sort();
    // Solo i file che toccano il giorno: è ciò che l'archivio rilegge.
    const single = keys.map(key => buildNight(key, files.filter(f => nightKeys(f.parsed).includes(key)))).filter(Boolean);
    assert.deepStrictEqual(single, whole, what);
  }
});
