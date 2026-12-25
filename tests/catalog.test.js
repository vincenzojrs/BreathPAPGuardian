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

const Philips = require('../engine/philips.js');
const {chunk, summary, eventFile, start} = require('./synthetic/philips.js');
const philips = (bytes, ext, id = '0000002A') => ({path: `P0/${id}.${ext}`, imported: 0, parsed: Philips.parse(bytes, `${id}.${ext}`)});
const session = summary({on: 0, use: 120});
const noon = Date.UTC(2024, 0, 2, 12) / 1000;
const PHILIPS = {
  completa: [philips(session, '001'), philips(eventFile(), '002'), philips(chunk(5), '005')],
  'copertura parziale': [philips(session, '001'), philips(eventFile(), '002'), philips(summary({start: start + 3600, id: 43, on: 0, use: 120}), '001', '0000002B')],
  'solo flusso ed eventi': [philips(eventFile(), '002'), philips(chunk(5), '005')],
  'a cavallo delle 12': [philips(summary({start: noon - 60, on: 0, use: 120}), '001'), philips(eventFile({start: noon - 60}), '002'), philips(chunk(5, [], {start: noon - 1}), '005')],
  'sessione cominciata il giorno prima': [philips(summary({start: noon - 60, on: 100, use: 120}), '001')],
};

test('Philips: conteggi solo con la copertura completa, altrimenti non si sanno', () => {
  const [night] = summaries(PHILIPS.completa);
  // Apnea ostruttiva, apnea a vie aperte e ipopnea.
  assert.deepEqual(night.events, {apnea: 2, hypopnea: 1});
  close(night.usage, 120 / 3600);
  assert.equal(night.channels['PRS1.TotalLeak'].unit, 'L/min');
  assert.equal(night.channels['PRS1.TotalLeak'].all.mean, 25);
  for (const partial of ['copertura parziale', 'solo flusso ed eventi']) assert.equal(summaries(PHILIPS[partial])[0].events, null, partial);
});

test('Philips: eventi di una sessione senza riepilogo rendono il conteggio non disponibile', () => {
  const loose = {start: start + 3600, id: 43}, night = more => summaries([...PHILIPS.completa, ...more])[0];
  assert.equal(night([philips(eventFile(loose), '002', '0000002B')]).events, null);
  // Con il suo riepilogo si contano tutti. Il solo flusso non aggiunge eventi.
  assert.deepEqual(night([philips(eventFile(loose), '002', '0000002B'), philips(summary({...loose, on: 0, use: 120}), '001', '0000002B')]).events, {apnea: 4, hypopnea: 2});
  assert.deepEqual(night([philips(chunk(5, [], loose), '005', '0000002B')]).events, {apnea: 2, hypopnea: 1});
});

test('Philips: una notte per volta dà le stesse notti di tutti i file insieme, anche a cavallo delle 12', () => {
  for (const [what, files] of Object.entries(PHILIPS)) {
    const keys = [...new Set(files.flatMap(f => nightKeys(f.parsed)))].sort();
    const single = keys.map(key => buildNight(key, files.filter(f => nightKeys(f.parsed).includes(key)))).filter(Boolean);
    assert.deepStrictEqual(single, buildNights(files).nights, what);
  }
  const halves = summaries(PHILIPS['a cavallo delle 12']);
  assert.deepEqual(halves.map(n => n.key), ['2024-01-01', '2024-01-02']);
  for (const half of halves) close(half.usage, 60 / 3600);
});
