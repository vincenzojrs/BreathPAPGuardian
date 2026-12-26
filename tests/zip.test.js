// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {zipEntries} = require('../engine/zip.js');
const {zip} = require('./synthetic/zip.js');

const all = {include: () => true};
const open = (bytes, options = all) => zipEntries(new File([bytes], 'synthetic.zip'), options);
const one = {path: 'a.txt', data: 'uno'};

test('legge voci memorizzate e compresse, filtrate per percorso', async () => {
  for (const method of [0, 8]) {
    const bytes = zip([one, {path: 'dir/b.txt', data: 'due '.repeat(100)}, {path: 'dir/c.bin', data: 'tre'}], method);
    const entries = await open(bytes, {include: path => path.endsWith('.txt')});
    assert.deepEqual(entries.map(e => [e.name, e._path, e.size]), [['a.txt', 'a.txt', 3], ['b.txt', 'dir/b.txt', 400]]);
    assert.equal(await entries[1].text(), 'due '.repeat(100));
    assert.equal(entries.ignoredCount, 1);
  }
});

test('ignora le risorse di macOS', async () => {
  assert.equal((await open(zip([{path: '__MACOSX/._a.txt', data: 'x'}]))).length, 0);
});

test('rifiuta percorsi non sicuri, archivi troncati, CRC errato e compressione ignota', async () => {
  for (const path of ['../a.txt', '/a.txt', 'C:/a.txt']) await assert.rejects(() => open(zip([{path, data: 'x'}])), /Unsafe/, path);
  const bytes = zip([one], 0);
  await assert.rejects(() => open(bytes.subarray(0, -1)), /end of directory/);
  const bad = Buffer.from(bytes);
  bad[30 + one.path.length] ^= 1;
  const [entry] = await open(bad);
  await assert.rejects(() => entry.arrayBuffer(), /CRC/);
  await assert.rejects(() => open(zip([one], 99)), /unsupported compression/);
});

test('rifiuta una voce oltre il limite di espansione', async () => {
  await assert.rejects(() => open(zip([one]), {include: () => true, maxEntry: 2}), /limit/);
});

test('rifiuta un contenuto più lungo o più corto del dichiarato', async () => {
  for (const [length, message] of [[2, /exceeds declared size/], [4, /Truncated ZIP content/]]) {
    const bytes = zip([one]);
    bytes.writeUInt32LE(length, bytes.indexOf(Buffer.from([0x50, 0x4b, 0x01, 0x02])) + 24);
    const [entry] = await open(bytes);
    await assert.rejects(() => entry.arrayBuffer(), message);
  }
});

const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {zipWriter} = require('../engine/zip.js');

async function packed(files, limits) {
  const parts = [], writer = zipWriter(bytes => { parts.push(Buffer.from(bytes)); }, limits);
  for (const [name, data] of files) await writer.add(name, Buffer.from(data));
  await writer.finish();
  return Buffer.concat(parts);
}

test('lo ZIP scritto si rilegge, anche con unzip', async () => {
  const files = [['archive.json', '{}'], ['blocks/ab/' + 'ab'.repeat(32), 'x'.repeat(3000)], ['vuoto', '']];
  const bytes = await packed(files);
  const entries = await open(bytes);
  assert.deepEqual(await Promise.all(entries.map(async e => [e._path, await e.text()])), files);
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'sg-zip-')), 'a.zip');
  fs.writeFileSync(file, bytes);
  execFileSync('unzip', ['-tq', file]);
  await assert.rejects(() => open(bytes.subarray(0, -5)), /end of directory/);
});

test('oltre i limiti di dimensione o di file lo ZIP si ferma prima di scrivere', async () => {
  for (const [limits, files] of [[{maxBytes: 200}, [['a', 'x'.repeat(100)], ['b', 'x'.repeat(100)]]], [{maxFiles: 1}, [['a', 'x'], ['b', 'x']]]])
    await assert.rejects(() => packed(files, limits), e => e.code === 'TOO_LARGE');
  await packed([['a', 'x']], {maxFiles: 1});
});

test('i limiti di lettura si possono alzare', async () => {
  const bytes = zip([one]);
  await assert.rejects(() => open(bytes, {include: () => true, maxFile: 10}), /exceeds/);
  await assert.rejects(() => open(bytes, {include: () => true, maxTotal: 2}), /limit/);
  assert.equal((await open(bytes, {include: () => true, maxFile: 1e6, maxTotal: 3})).length, 1);
});
