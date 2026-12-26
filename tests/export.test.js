// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {csvRows, HEADER} = require('../engine/export.js');

const T = Date.UTC(2026, 11, 20, 22);
const all = {from: -Infinity, to: Infinity, begin: -Infinity, end: Infinity, origin: T};
const lines = (channel, range = {}, name = 'prova') => csvRows(channel, name, {...all, ...range}).text.split('\n').filter(Boolean);

test('campioni regolari: tempi, unità del grafico, assenze vuote, zero che resta zero', () => {
  const channel = {unit: 'L/s', segments: [{start: T, dt: 0.04, values: Float64Array.of(0.5, 0, NaN, Infinity)}]};
  assert.equal(HEADER, 'time_device,seconds_from_night_start,value,unit,signal,duration_seconds,excluded,offset_seconds\n');
  assert.deepEqual(lines(channel), [
    '2026-12-20T22:00:00.000000,0.000000,30,"L/min","prova",,,0',
    '2026-12-20T22:00:00.040000,0.040000,0,"L/min","prova",,,0',
    '2026-12-20T22:00:00.080000,0.080000,,"L/min","prova",,,0',
    '2026-12-20T22:00:00.120000,0.120000,,"L/min","prova",,,0',
  ]);
});

test('pezzi consecutivi: nessuna riga doppia o mancante, anche con orari sotto il millisecondo', () => {
  const channel = {unit: 'µV', segments: [{start: T + 0.3, dt: 1 / 130, values: Float64Array.from({length: 1300}, (_, i) => i)}]};
  const whole = lines(channel);
  const cuts = [-Infinity, T + 1000, T + 1000 + 1000 / 3, T + 9000, Infinity];
  const parts = cuts.slice(1).flatMap((to, i) => lines(channel, {from: cuts[i], to}));
  assert.equal(whole.length, 1300);
  assert.deepEqual(parts, whole);
});

test('sensori: esclusi per qualità o per limite, scarto applicato, nome che non diventa formula', () => {
  const quality = {unit: 'mV', sensor: true, segments: [{start: T, dt: 1, offset: -1500, times: Float64Array.of(T, T + 1000), values: Float64Array.of(1, 2), quality: Uint8Array.of(0, 1)}]};
  assert.deepEqual(lines(quality, {}, '=a"b'), [
    '2026-12-20T22:00:00.000000,0.000000,1,"mV","\'=a""b",,1,-1.5',
    '2026-12-20T22:00:01.000000,1.000000,2,"mV","\'=a""b",,,-1.5',
  ]);
  const range = {unit: 'mV', sensor: true, segments: [{start: T, dt: 0.001, range: [0, 100], values: Float64Array.of(50, 100)}]};
  assert.deepEqual(lines(range).map(l => l.split(',')[6]), ['', '1']);
});

test('la qualità insufficiente di un campione a orari vale anche fuori dai sensori (Polar)', () => {
  const channel = {unit: 'bpm', segments: [{start: T, dt: 1, times: Float64Array.of(T, T + 1000), values: Float64Array.of(60, 61), quality: Uint8Array.of(0, 1)}]};
  assert.deepEqual(lines(channel).map(l => l.split(',')[6]), ['1', '']);
});

test('gli intervalli si tagliano alla richiesta, con la durata, e stanno in un pezzo solo', () => {
  // Philips: un valore ogni 30 s. HRV: finestre di 300 s.
  const step = {unit: 'cmH2O', segments: [{start: T, dt: 30, step: true, values: Float64Array.of(6, 7, 8)}]};
  const windows = {unit: 'ms', segments: [{start: T, dt: 1, times: Float64Array.of(T, T + 60000), ends: Float64Array.of(T + 300000, T + 360000), values: Float64Array.of(30, 40)}]};
  const asked = {begin: T + 10000, end: T + 70000};
  const cut = channel => [[asked.begin, T + 40000], [T + 40000, asked.end]]
    .flatMap(([from, to]) => lines(channel, {...asked, from, to})).map(l => l.split(',').filter((_, i) => i === 1 || i === 2 || i === 5).join(' '));
  assert.deepEqual(cut(step), ['10.000000 6 20', '30.000000 7 30', '60.000000 8 10']);
  assert.deepEqual(cut(windows), ['10.000000 30 60', '60.000000 40 10']);
});
