// SPDX-License-Identifier: GPL-3.0-or-later
// Cifratura del formato 1 (ADR 0005). I vettori e il lettore di controllo usano node:crypto, non archive/seal.js.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const nodeCrypto = require('node:crypto');
const zlib = require('node:zlib');
const vectors = require('./vectors/sealed-v1.json');

let S;
before(async () => { S = await import('../archive/seal.js'); });

const BLOCK = 1, MANIFEST = 2;
const bytes = text => new TextEncoder().encode(text);
const text = buffer => new TextDecoder().decode(buffer);
const code = expected => error => error.code === expected;

// Lettore scritto con node:crypto: ciò che seal.js scrive deve aprirsi anche senza seal.js.
function nodeOpen(master, id, data) {
  const file = Buffer.from(data), key = Buffer.from(nodeCrypto.hkdfSync('sha256', master, id, 'sleep-guardian/1/encrypt', 32));
  const d = nodeCrypto.createDecipheriv('aes-256-gcm', key, file.subarray(6, 18));
  d.setAAD(Buffer.concat([file.subarray(0, 6), id]));
  d.setAuthTag(file.subarray(-16));
  return zlib.inflateSync(Buffer.concat([d.update(file.subarray(18, -16)), d.final()]));
}

test('i vettori di prova si sbloccano con la chiave di recupero e si aprono', async () => {
  const master = await S.unlock(vectors.header, vectors.recovery);
  const seal = await S.openSeal(vectors.header, master);
  for (const file of vectors.files)
    assert.equal(text(await seal.open(file.type, file.name, Buffer.from(file.data, 'base64'))), file.plain);
});

test('ciò che scrive seal.js si apre con un lettore scritto in node:crypto', async () => {
  const master = await S.unlock(vectors.header, vectors.recovery);
  const seal = await S.openSeal(vectors.header, master);
  const {name, data} = await seal.seal(BLOCK, bytes('contenuto di prova'));
  const id = Buffer.from(vectors.header.id, 'hex');
  assert.equal(nodeOpen(Buffer.from(vectors.master, 'hex'), id, data).toString(), 'contenuto di prova');
  const names = Buffer.from(nodeCrypto.hkdfSync('sha256', Buffer.from(vectors.master, 'hex'), id, 'sleep-guardian/1/names', 32));
  assert.equal(name, nodeCrypto.createHmac('sha256', names).update(Buffer.from([BLOCK])).update('contenuto di prova').digest('hex'));
  assert.deepEqual([...data.slice(0, 6)], [...bytes('SLGD'), 1, BLOCK]);
});

test('un archivio nuovo si riapre con la chiave di recupero appena mostrata', async () => {
  const {header, recovery, master} = await S.createKeys();
  assert.match(recovery, /^([0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}-){13}[0-9ABCDEFGHJKMNPQRSTVWXYZ]{4}$/);
  assert.deepEqual(Object.keys(header), ['format', 'version', 'id', 'key']);
  assert.equal(header.format, 'sleep-guardian');
  assert.match(header.id, /^[0-9a-f]{32}$/);
  const first = await (await S.openSeal(header, master)).seal(BLOCK, bytes('x'));
  const again = await S.openSeal(header, await S.unlock(header, recovery));
  assert.equal(text(await again.open(BLOCK, first.name, first.data)), 'x');
  const other = await S.createKeys();
  assert.notEqual(other.recovery, recovery);
  assert.notEqual(other.header.id, header.id);
});

test('la chiave madre non si può esportare', async () => {
  const {header, recovery, master} = await S.createKeys();
  for (const key of [master, await S.unlock(header, recovery)]) {
    assert.equal(key.extractable, false);
    await assert.rejects(crypto.subtle.exportKey('raw', key));
  }
});

test('la chiave di recupero si legge in minuscolo, con spazi, e con O, I ed L al posto di 0 e 1', async () => {
  const typed = vectors.recovery.toLowerCase().replaceAll('-', ' ').replaceAll('0', 'o').replaceAll('1', 'l');
  await S.unlock(vectors.header, typed);
  await S.unlock(vectors.header, '  ' + vectors.recovery.replaceAll('1', 'I') + '\n');
});

test('un carattere sbagliato o mancante nella chiave è un errore di battitura', async () => {
  const plain = vectors.recovery.replaceAll('-', '');
  for (const i of [0, 17, 55]) {
    const wrong = plain.slice(0, i) + (plain[i] === 'A' ? 'B' : 'A') + plain.slice(i + 1);
    await assert.rejects(S.unlock(vectors.header, wrong), code('BAD_KEY'));
  }
  for (const wrong of ['', plain.slice(1), plain + 'A', plain.slice(0, -1) + 'U'])
    await assert.rejects(S.unlock(vectors.header, wrong), code('BAD_KEY'));
});

test('la chiave di un altro archivio o un\'intestazione alterata non sbloccano', async () => {
  const other = await S.createKeys();
  await assert.rejects(S.unlock(vectors.header, other.recovery), code('WRONG_KEY'));
  const key = Buffer.from(vectors.header.key, 'base64');
  key[20] ^= 1;
  for (const header of [{...vectors.header, key: key.toString('base64')}, {...vectors.header, id: '0'.repeat(32)}])
    await assert.rejects(S.unlock(header, vectors.recovery), code('WRONG_KEY'));
});

test('un\'intestazione illeggibile è guasta, una di versione successiva è più recente', async () => {
  const master = await S.unlock(vectors.header, vectors.recovery);
  for (const header of [null, {}, {...vectors.header, format: 'altro'}, {...vectors.header, id: 'zz'}, {...vectors.header, key: '!!'}]) {
    await assert.rejects(S.unlock(header, vectors.recovery), code('DAMAGED'));
    await assert.rejects(S.openSeal(header, master), code('DAMAGED'));
  }
  const newer = {...vectors.header, version: 2};
  await assert.rejects(S.unlock(newer, vectors.recovery), code('ARCHIVE_NEWER'));
  await assert.rejects(S.openSeal(newer, master), code('ARCHIVE_NEWER'));
});

test('un file alterato, troncato, di altro tipo, di un altro archivio o scambiato non dà dati', async () => {
  const mine = await S.createKeys(), seal = await S.openSeal(mine.header, mine.master);
  const a = await seal.seal(BLOCK, bytes('prima notte')), b = await seal.seal(BLOCK, bytes('seconda notte'));
  const refused = (type, name, data) => assert.rejects(seal.open(type, name, data), error => ['DAMAGED', 'ARCHIVE_NEWER'].includes(error.code));
  for (let i = 0; i < a.data.length; i++) {
    const altered = a.data.slice();
    altered[i] ^= 1;
    await refused(BLOCK, a.name, altered);
    await refused(BLOCK, a.name, a.data.slice(0, i));
  }
  await refused(MANIFEST, a.name, a.data);
  await refused(BLOCK, a.name, b.data);
  await refused(BLOCK, b.name, a.data);
  const theirs = await S.createKeys(), foreign = await (await S.openSeal(theirs.header, theirs.master)).seal(BLOCK, bytes('prima notte'));
  await refused(BLOCK, a.name, foreign.data);
  const newer = a.data.slice();
  newer[4] = 2;
  await assert.rejects(seal.open(BLOCK, a.name, newer), code('ARCHIVE_NEWER'));
});

test('lo stesso contenuto ha lo stesso nome e byte diversi, e si comprime prima di cifrare', async () => {
  const {header, master} = await S.createKeys(), seal = await S.openSeal(header, master);
  const [a, b] = [await seal.seal(BLOCK, bytes('a'.repeat(100000))), await seal.seal(BLOCK, bytes('a'.repeat(100000)))];
  assert.equal(a.name, b.name);
  assert.notDeepEqual(a.data, b.data);
  assert.ok(a.data.length < 1000);
  assert.equal((await seal.open(BLOCK, (await seal.seal(BLOCK, new Uint8Array())).name, (await seal.seal(BLOCK, new Uint8Array())).data)).byteLength, 0);
});
