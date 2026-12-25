// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {inflateSync} = require('node:zlib');
const {packECG, selectBlocks, readECG} = require('../engine/polar-blocks.js');
const {channels} = require('../engine/polar.js');

const T = BigInt(Date.parse('2026-12-20T21:00:00Z')) * 1000000n;
const wall = Date.UTC(2026, 11, 20, 22), ZONE = 'Europe/Rome';
// Dieci righe a 130 Hz; dalla riga 4 un'altra connessione, proprio su un confine di blocco da 4 righe.
const rows = Array.from({length: 10}, (_, i) => `${T + BigInt(i) * 7692308n},${i * 10},${i < 4 ? 1 : 2}`);
const HEADER = 'timestamp_unix_ns,ecg_uv,connection_segment';
const file = (eol, last = eol) => Buffer.from(HEADER + eol + rows.join(eol) + last);
const at = i => wall + i * 7.692308;

const pack = (bytes, size = 4) => packECG(new Blob([bytes]), ZONE, size);
const loader = (stored, asked = []) => async block => { asked.push(block.at); return stored.slice(block.at, block.at + block.length).arrayBuffer(); };
const samples = channel => channel.segments.flatMap(s => [...s.values].map((v, i) => [s.times[i], v]));
const whole = async bytes => (await channels({blobs: {'000_ecg.csv': new Blob([bytes])}, zone: ZONE}, ['ecg'])).ecg;

for (const [name, bytes] of [['\\n', file('\n')], ['\\r\\n', file('\r\n')], ['senza a capo finale', file('\n', '')]]) {
  test(`i blocchi compressi ricomposti sono il file originale (${name})`, async () => {
    const {ecg, stored} = await pack(bytes);
    const data = Buffer.from(await stored.arrayBuffer());
    assert.equal(ecg.blocks.length, 3);
    assert.deepEqual(Buffer.concat(ecg.blocks.map(b => inflateSync(data.subarray(b.at, b.at + b.length)))), bytes);
  });

  test(`una finestra a cavallo dei confini è uguale al file intero (${name})`, async () => {
    const {ecg, stored} = await pack(bytes), full = await whole(bytes);
    for (const [a, b] of [[2, 5], [3, 9], [4, 4], [0, 9]]) {
      const read = await readECG(ecg, ZONE, selectBlocks(ecg, at(a), at(b)), loader(stored));
      const within = list => list.filter(([t]) => t >= at(a) - 1 && t <= at(b) + 1);
      assert.deepStrictEqual(within(samples(read)), within(samples(full)), `${a}-${b}`);
      assert.equal(read.segments.length, a < 4 && b >= 4 ? 2 : read.segments.length);
    }
    const all = await readECG(ecg, ZONE, selectBlocks(ecg, at(0), at(9)), loader(stored));
    assert.deepStrictEqual(all, full);
  });
}

test('si leggono solo i blocchi che servono, nessuno fuori dalla registrazione', async () => {
  const long = Buffer.from(HEADER + '\n' + Array.from({length: 1000}, (_, i) => `${T + BigInt(i) * 7692308n},1,1`).join('\n') + '\n');
  const {ecg, stored} = await pack(long, 100), asked = [];
  await readECG(ecg, ZONE, selectBlocks(ecg, at(250), at(260)), loader(stored, asked));
  assert.deepEqual(asked, [ecg.blocks[2].at]);
  assert.equal(selectBlocks(ecg, at(5000), at(6000)), null);
});

test('un blocco alterato è un errore, non un segnale diverso', async () => {
  const {ecg, stored} = await pack(file('\n'));
  const bad = {...ecg, blocks: [{...ecg.blocks[0], sha256: '0'.repeat(64)}, ...ecg.blocks.slice(1)]};
  await assert.rejects(() => readECG(bad, ZONE, selectBlocks(bad, at(0), at(1)), loader(stored)), /Blocco ECG/);
});

test('un campo su più righe non si divide in blocchi', async () => {
  const bytes = Buffer.from(HEADER + '\n' + `${T},1,"1\n2"` + '\n');
  await assert.rejects(() => pack(bytes), /righe/);
});

test('se la compressione guasta un blocco l\'import si ferma prima di salvarlo', async t => {
  const real = globalThis.CompressionStream;
  t.after(() => { globalThis.CompressionStream = real; });
  globalThis.CompressionStream = class {
    constructor(format) {
      const inner = new real(format), broken = new TransformStream({transform(chunk, out) { const copy = chunk.slice(); copy[copy.length - 1] ^= 1; out.enqueue(copy); }});
      return {writable: inner.writable, readable: inner.readable.pipeThrough(broken)};
    }
  };
  await assert.rejects(() => pack(file('\n')), /compress/);
});
