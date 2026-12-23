// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const S = require('./synthetic/signals.js');

test('una finestra coincide con i singoli campioni', () => {
  assert.deepEqual([...S.window(3, 'Flow.40ms', 100, 4)], [100, 101, 102, 103].map(i => S.sample(3, 'Flow.40ms', i)));
});

test("il flusso è un'onda quadra di periodo 4 s", () => {
  assert.equal(S.sample(0, 'Flow.40ms', 0), 0.5);
  assert.equal(S.sample(0, 'Flow.40ms', 50), -0.5);
});

test('il catalogo quinquennale finisce il 2026-12-20', () => {
  const c = S.catalog(1825);
  assert.equal(c.length, 1825);
  assert.equal(c.at(-1).key, '2026-12-20');
  assert.equal(new Set(c.map(n => n.key)).size, 1825);
  assert.equal(c[0].segments[0].seconds, 28800);
});
