// SPDX-License-Identifier: GPL-3.0-or-later
// Il backup indipendente (ADR 0007): destinazione in memoria al posto del disco.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const {createHash, randomBytes} = require('node:crypto');

let S, P, B;
before(async () => {
  S = await import('../archive/seal.js');
  P = await import('../archive/published.js');
  B = await import('../archive/backup.js');
});

const MB = 1048576;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const code = expected => error => error.code === expected;
const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);

// Due note con lo stesso allegato.
function source() {
  const original = randomBytes(MB + 3), photo = randomBytes(5000);
  const media = [{name: 'foto.jpg', type: 'image/jpeg', size: photo.length, sha256: sha(photo)}];
  const data = {original, photo, revision: 1, excluded: [],
    rows: [{operation: 'a', path: 'DATALOG/20261219/A.EDF', name: 'A.EDF', size: original.length, sha256: sha(original), reader: 'r', imported: 1, revision: 1, keys: ['2026-12-19']}],
    catalog: [{key: '2026-12-19', usage: 4, intervals: [], channels: {}, events: {}}],
    notes: ['n1', 'n2'].map(id => ({id, night: '2026-12-19', start: 1, end: 2, title: id, text: '', revision: 1, media}))};
  data.backend = {
    state: async () => ({revision: data.revision, device: 'PAP', serial: 'S1'}),
    catalog: async () => data.catalog, sources: async () => data.rows, glasgow: async () => [], polar: async () => [],
    annotations: async () => structuredClone(data.notes), excluded: async () => data.excluded,
    load: async () => buffer(data.original), media: async () => new Blob([data.photo]),
  };
  return data;
}

// La cartella di destinazione: come il disco, ricorda i file scritti.
function disk() {
  const files = new Map(), writes = [];
  const self = {files, writes, failAt: Infinity,
    read: async path => files.get(path) ?? null,
    async write(path, bytes) {
      if (writes.length >= self.failAt) throw Error('interrotto');
      writes.push(path);
      files.set(path, Buffer.from(bytes));
    },
    empty: async () => !files.size};
  return self;
}
const blocks = io => [...io.files.keys()].filter(p => p.startsWith('blocks/'));

async function backup(data, keys, io, options) {
  return B.createBackup(data.backend, keys, await B.folderTarget(io, keys), options);
}
async function versionNotes(io, keys, name) {
  return (await (await P.publishedBackend(io, keys.master, name)).table('annotations')).map(n => n.text);
}

test('il secondo backup scrive solo le differenze e tiene entrambe le versioni', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  const first = await backup(data, keys, io);
  assert.deepEqual([first.nights, first.missing], [1, []]);
  data.notes[0].text = 'cambiata';
  const before = io.writes.length;
  const second = await backup(data, keys, io);
  const written = io.writes.slice(before);
  assert.equal(written.filter(p => p.startsWith('blocks/')).length, 1, written.join());
  assert.deepEqual(written.slice(1), ['revisions/' + second.name, 'latest']);
  assert.deepEqual(await versionNotes(io, keys, first.name), ['', '']);
  assert.deepEqual(await versionNotes(io, keys, second.name), ['cambiata', '']);
  assert.deepEqual((await P.publishedBackend(io, keys.master, second.name)).manifest.parents, [first.name]);
});

test('un allegato di due note si scrive una volta', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  await backup(data, keys, io);
  const seal = await S.openSeal(keys.header, keys.master), {name} = await seal.seal(S.BLOCK, data.photo);
  assert.equal(io.writes.filter(p => p.endsWith(name)).length, 1);
});

test('un blocco tolto, troncato o alterato a parità di dimensione si riscrive', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  await backup(data, keys, io);
  const [gone, short, altered] = blocks(io);
  io.files.delete(gone);
  io.files.set(short, io.files.get(short).subarray(0, -1));
  const flipped = Buffer.from(io.files.get(altered));
  flipped[flipped.length - 1] ^= 1;
  io.files.set(altered, flipped);
  const before = io.writes.length;
  const {name} = await backup(data, keys, io);
  const written = io.writes.slice(before);
  for (const path of [gone, short, altered]) assert.ok(written.includes(path), path);
  const version = await P.publishedBackend(io, keys.master, name);
  assert.equal(sha(Buffer.from(await version.load('a', 'DATALOG/20261219/A.EDF'))), sha(data.original));
});

test('interrotto dopo una qualsiasi scrittura, la versione di prima si legge ancora e poi si riprende', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  const first = await backup(data, keys, io);
  data.notes[0].text = 'nuova';
  for (let step = 0; step < 6; step++) {
    const copy = disk();
    for (const [path, bytes] of io.files) copy.files.set(path, bytes);
    copy.failAt = step;
    await backup(data, keys, copy).catch(e => assert.match(e.message, /interrotto/));
    assert.deepEqual(await versionNotes(copy, keys, first.name), ['', ''], `passo ${step}`);
    copy.failAt = Infinity;
    const {name} = await backup(data, keys, copy);
    assert.deepEqual(await versionNotes(copy, keys, name), ['nuova', ''], `passo ${step}`);
  }
});

test('un altro archivio, file estranei o una versione più recente: nessuna scrittura', async () => {
  const data = source(), keys = await S.createKeys(), other = await S.createKeys(), io = disk();
  await backup(data, keys, io);
  const before = io.writes.length;
  await assert.rejects(backup(data, other, io), code('OTHER_ARCHIVE'));
  const header = JSON.parse(io.files.get('archive.json'));
  io.files.set('archive.json', Buffer.from(JSON.stringify({...header, version: 2})));
  await assert.rejects(backup(data, keys, io), code('ARCHIVE_NEWER'));
  assert.equal(io.writes.length, before);
  const full = disk();
  full.files.set('foto.jpg', Buffer.from('x'));
  await assert.rejects(backup(data, keys, full), code('OTHER_ARCHIVE'));
  assert.equal(full.writes.length, 0);
});

test('un allegato tolto mentre si copia: conflitto, nessun manifesto', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  // La nota cambia e il suo file sparisce proprio durante la copia.
  data.backend.media = async () => { data.notes = []; throw Error('non c\'è più'); };
  await assert.rejects(backup(data, keys, io), code('CONFLICT'));
  assert.equal(io.writes.filter(p => p.startsWith('revisions/') || p === 'latest').length, 0);
});

test('annullato, non pubblica niente; l\'avanzamento conta i file', async () => {
  const data = source(), keys = await S.createKeys(), io = disk(), stop = new AbortController(), seen = [];
  await assert.rejects(backup(data, keys, io, {signal: stop.signal, onProgress: p => { seen.push(p); stop.abort(); }}), e => e.name === 'AbortError');
  assert.equal(io.writes.filter(p => p === 'latest').length, 0);
  assert.deepEqual(seen, [{phase: 'files', done: 0, total: 3}]);
});

test('lo spazio richiesto conta ogni file una volta', async () => {
  const data = source();
  const needed = await B.estimate(data.backend);
  assert.ok(needed >= data.original.length + data.photo.length && needed < data.original.length + data.photo.length * 2, String(needed));
});

test('un file che non si legge segna solo la sua versione', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  const first = await backup(data, keys, io);
  data.notes[0].text = 'nuova';
  const second = await backup(data, keys, io);
  const files = [...io.files].map(([path, bytes]) => ({path, file: path === 'revisions/' + first.name
    ? {arrayBuffer: async () => { throw new DOMException('guasto', 'NotReadableError'); }} : new Blob([bytes])}));
  const found = await B.versions(await B.openSource(files), keys.master);
  assert.deepEqual(found.map(v => [v.name, !!v.broken]), [[second.name, false], [first.name, true]]);
});

test('un blocco o una versione che il disco non riesce a leggere non ferma i backup successivi', async () => {
  const data = source(), keys = await S.createKeys(), io = disk();
  const first = await backup(data, keys, io);
  const bad = new Set([blocks(io)[0], 'revisions/' + first.name]), read = io.read, write = io.write;
  io.read = async path => { if (bad.has(path)) throw Object.assign(Error('EIO'), {code: 'SERVER'}); return read(path); };
  io.write = async (path, bytes) => { await write(path, bytes); bad.delete(path); };
  const {name} = await backup(data, keys, io);
  assert.equal(bad.has(blocks(io)[0]), false);
  const version = await P.publishedBackend(io, keys.master, name);
  assert.equal(sha(Buffer.from(await version.load('a', 'DATALOG/20261219/A.EDF'))), sha(data.original));
  // Un errore sul puntatore resta un errore.
  bad.add('latest');
  await assert.rejects(backup(data, keys, io), code('SERVER'));
});
