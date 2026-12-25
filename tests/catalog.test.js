// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {readEDF} = require('../engine/edf.js');
const {buildNights} = require('../engine/nights.js');
const {summarizeNight} = require('../engine/catalog.js');
const {writeEVE} = require('./synthetic/edf.js');
const {sampleNight} = require('./synthetic/sample-night.js');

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
});
