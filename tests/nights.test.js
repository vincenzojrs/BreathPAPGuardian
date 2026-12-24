// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const {readEDF} = require('../engine/edf.js');
const {buildNights} = require('../engine/nights.js');
const {CASES} = require('./synthetic/edge-cases.js');
const {sampleNight} = require('./synthetic/sample-night.js');

const file = (name, data, imported = 1) => ({path: name, imported, parsed: readEDF(new Uint8Array(data).slice().buffer, path.basename(name))});
const nightsOf = options => buildNights(sampleNight(options).filter(f => f.path.endsWith('.edf')).map(f => file(f.path, f.data))).nights;
const caseOf = name => CASES[name].map(c => file(...c));
const samples = (night, label = 'Flow.40ms') => night.channels[label].segments.map(s => s.values.length);
const NIGHT = Date.UTC(2026, 11, 20, 22);

test('la notte campione: chiavi e notte con solo riepilogo STR', () => {
  const nights = nightsOf();
  assert.deepEqual(nights.map(n => n.key), ['2026-12-19', '2026-12-20']);
  const [only] = nights;
  assert.deepEqual(Object.keys(only.channels), []);
  assert.equal(only.usage, 4);
  assert.equal(only.summary.Duration, 240);
  assert.deepEqual(only.settings, {Mode: 7, 'S.AV.EPAP': 6, 'S.AV.MinPS': 3, 'S.AV.MaxPS': 12});
});

test('la notte campione: segmenti, unità ed eventi', () => {
  const night = nightsOf()[1];
  assert.equal(night.usage, 3);
  assert.deepEqual(night.intervals.map(([a, b]) => [(a - NIGHT) / 1000, (b - a) / 1000]), [[0, 3600], [4500, 5400], [10800, 1800]]);
  assert.equal(night.events.length, 10);
  assert.equal(night.channels['Flow.40ms'].unit, 'L/s');
  assert.deepEqual(night.channels['Press.2s'].segments.map(s => [...new Set(s.values)]), [[6], [8], [10]]);
  assert.ok(!night.channels['Pulse.1s'] && !night.channels['SpO2.1s']);
});

test('senza il secondo BRP cala l\'uso, non la pressione', () => {
  const night = nightsOf({missing: 'brp'})[1];
  assert.equal(night.usage, 1.5);
  assert.deepEqual(night.channels['Press.2s'].segments.map(s => s.values.length), [1800, 2700, 900]);
});

test('un segnale a cavallo delle 12 si divide fra i due giorni terapeutici', () => {
  const nights = buildNights(caseOf('noon')).nights;
  assert.deepEqual(nights.map(n => [n.key, ...samples(n)]), [['2026-12-19', 750], ['2026-12-20', 750]]);
});

test('a 0,5 Hz fuori griglia non si perde né si ripete un campione', () => {
  const nights = buildNights(caseOf('slow')).nights;
  assert.deepEqual(nights.map(n => [n.key, ...samples(n, 'Press.2s')]), [['2026-12-19', 2], ['2026-12-20', 28]]);
});

test('le 12 esatte sono del giorno nuovo e "Recording starts" non è un evento', () => {
  const nights = buildNights(caseOf('events')).nights;
  assert.deepEqual(nights.map(n => [n.key, n.events.map(e => e.text)]), [['2026-12-20', ['Hypopnea']]]);
});

test('un file ricresciuto sostituisce il precedente, in qualunque ordine', () => {
  const both = caseOf('grown');
  for (const files of [both, [...both].reverse()]) assert.deepEqual(samples(buildNights(files).nights[0]), [3000]);
});

test('due file sovrapposti non contano due volte', () => {
  const [night] = buildNights(caseOf('overlap')).nights;
  assert.deepEqual(samples(night), [1500, 750]);
  assert.equal(night.usage, 90 / 3600);
});

test('un giorno STR a -1 non crea la notte', () => {
  assert.deepEqual(buildNights(caseOf('str')).nights.map(n => n.key), ['2026-12-21']);
});

test('un Pulse valido resta nella notte', () => {
  assert.deepEqual(samples(buildNights(caseOf('pulse')).nights[0], 'Pulse.1s'), [60]);
});

test('un EVE reimportato non raddoppia gli eventi', () => {
  assert.equal(buildNights(caseOf('repeated')).nights[0].events.length, 1);
});

test('un file contenuto in un altro non lascia segmenti vuoti', () => {
  assert.deepEqual(samples(buildNights(caseOf('contained')).nights[0]), [1500]);
});

test('il nome del dispositivo viene dalle etichette', () => {
  assert.equal(buildNights([{imported: 1, tags: {PNA: 'AirSense_10'}}]).device, 'AirSense 10');
  assert.equal(buildNights([]).device, 'PAP');
});
