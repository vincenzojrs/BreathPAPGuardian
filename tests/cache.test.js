// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {createCache} = require('../archive/cache.js');

test('navigando su 30 notti la memoria resta entro il limite e tiene le più recenti', () => {
  const cache = createCache(64);
  for (let i = 0; i < 30; i++) {
    cache.set(i, 'notte ' + i, 12);
    assert.ok(cache.bytes <= 64, `${cache.bytes} dopo la notte ${i}`);
  }
  assert.deepEqual([24, 25, 29].map(i => cache.get(i)), [undefined, 'notte 25', 'notte 29']);
  // La 25 è stata appena usata: esce prima la 26.
  cache.set(30, 'notte 30', 12);
  assert.deepEqual([25, 26].map(i => cache.get(i)), ['notte 25', undefined]);
});

test('rimettere una notte non la conta due volte, una troppo grande non entra', () => {
  const cache = createCache(64);
  cache.set('a', 1, 30);
  cache.set('a', 2, 30);
  assert.deepEqual([cache.bytes, cache.get('a')], [30, 2]);
  cache.set('b', 3, 65);
  assert.deepEqual([cache.bytes, cache.get('a'), cache.get('b')], [30, 2, undefined]);
  cache.clear();
  assert.deepEqual([cache.bytes, cache.get('a')], [0, undefined]);
});
