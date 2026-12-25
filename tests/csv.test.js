// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {records, objects} = require('../engine/csv.js');

const all = async iterator => { const out = []; for await (const x of iterator) out.push(x); return out; };

test('virgolette, Unicode, a capo, BOM e campi sono conservati', async () => {
  const blob = new Blob(['\ufefftime,detail\r\n1,"heart,', ' λ and ""quoted""\nvalue"\r\n2,ok']);
  assert.deepEqual(await all(objects(blob, ['time', 'detail'])),
    [{time: '1', detail: 'heart, λ and "quoted"\nvalue'}, {time: '2', detail: 'ok'}]);
});

test("l'ultima riga vale con o senza a capo e con CR solo", async () => {
  assert.deepEqual(await all(records(new Blob(['a,b\r1,\r']))), [['a', 'b'], ['1', '']]);
  assert.deepEqual(await all(records(new Blob(['a,']))), [['a', '']]);
});

test('righe e intestazioni malformate falliscono', async () => {
  const rejects = (text, required, pattern) => assert.rejects(() => all(objects(new Blob([text]), required)), pattern);
  await rejects('a,b\n1', ['a', 'b'], /column count/);
  await rejects('a,a\n1,2', [], /duplicate/);
  await rejects('a\n1', ['b'], /Missing/);
  await rejects('a\n"unfinished', [], /Unterminated/);
  await rejects('a\n"bad"x', [], /Unexpected/);
  await rejects('a\nx"', [], /Unexpected quote/);
  await rejects('', [], /Empty/);
});

test('le righe fisiche restano intere tra un gruppo e l\'altro, e l\'ultima senza a capo è segnata', async () => {
  const {lines} = require('../engine/csv.js');
  const got = (await all(lines(new Blob(['a\r', '\nb', 'c\n\nd'])))).flat();
  assert.deepEqual(got.map(l => [l.number, l.text, !!l.partial]), [[1, 'a', false], [2, 'bc', false], [3, '', false], [4, 'd', true]]);
});
