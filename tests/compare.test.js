// SPDX-License-Identifier: GPL-3.0-or-later
// Il confronto con la v1 deve dire quale grandezza diverge. actual è il motore nuovo, expected la v1.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {differences} = require('../tools/compare.js');

const nights = (...list) => ({nights: list, device: 'PAP'});
const night = (key, values) => ({key, usage: 3, channels: {'Flow.40ms': {unit: 'L/s', segments: [{values}]}}});

test('strutture uguali: nessuna differenza, anche con NaN', () => {
  const make = () => nights(night('2026-12-20', Float64Array.of(1, NaN, -0)));
  assert.deepEqual(differences(make(), make()), []);
});

test('un campione diverso: notte, segnale, posizione, valori e quanti', () => {
  const actual = nights(night('2026-12-20', Float64Array.of(1, 0.5, 0.5, 7)));
  const expected = nights(night('2026-12-20', Float64Array.of(1, 0.6, 0.5, 8)));
  assert.deepEqual(differences(actual, expected),
    ['nights[2026-12-20].channels.Flow.40ms.segments[0].values[1]: v1 0.6, motore 0.5 (2 valori diversi su 4)']);
});

test('lunghezze diverse: si indicano entrambe', () => {
  assert.deepEqual(differences({v: [1, 2]}, {v: [1, 2, 3]}), ['v: lunghezza v1 3, motore 2']);
  assert.deepEqual(differences({e: [{t: 1}]}, {e: []}), ['e: lunghezza v1 0, motore 1']);
});

test('una notte mancante non sposta il confronto sulle altre', () => {
  const a = night('2026-12-19', [1]), b = night('2026-12-20', [1]);
  assert.deepEqual(differences(nights(b), nights(a, b)), ['nights[2026-12-19]: manca nel motore']);
  assert.deepEqual(differences(nights(a, b), nights(b)), ['nights[2026-12-19]: manca nella v1']);
  assert.deepEqual(differences(nights(b, a), nights(a, b)), ['nights: stesse voci in ordine diverso']);
});

test('campi in più o mancanti, anche se valgono undefined', () => {
  assert.deepEqual(differences({a: 1}, {a: 1, b: undefined}), ['b: manca nel motore']);
  assert.deepEqual(differences({a: 1, c: 2}, {a: 1}), ['c: manca nella v1']);
});

test('stesso rigore di deepStrictEqual su zero negativo, tipo e prototipo', () => {
  assert.deepEqual(differences({x: -0}, {x: 0}), ['x: v1 0, motore -0']);
  assert.deepEqual(differences({x: '1'}, {x: 1}), ["x: v1 1, motore '1'"]);
  assert.deepEqual(differences({v: [1]}, {v: Float64Array.of(1)}), ['v: tipo v1 Float64Array, motore Array']);
  assert.deepEqual(differences({x: null}, {x: {}}), ['x: v1 {}, motore null']);
});
