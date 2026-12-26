// SPDX-License-Identifier: GPL-3.0-or-later
// Backup indipendente: archivi e cartelle finti, in memoria.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const {createHash, randomBytes, randomUUID} = require('node:crypto');

let S, B;
before(async () => {
  S = await import('../archive/seal.js');
  B = await import('../archive/backup.js');
});

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const code = expected => error => error.code === expected;
const lost = () => Object.assign(Error('perso'), {code: 'MISSING'});

// Un archivio in memoria. Il ripristino si vede solo con adopt, come nei due archivi veri.
function device() {
  const data = {revision: 0, sources: [], catalog: [], glasgow: [], polar: [], notes: [], excluded: [], files: new Map(), media: new Map(), header: null, discarded: 0};
  const backend = {
    state: async () => ({revision: data.revision, device: 'PAP', serial: 'S1'}),
    catalog: async () => data.catalog, sources: async () => data.sources, glasgow: async () => data.glasgow, polar: async () => data.polar,
    annotations: async () => data.notes, excluded: async () => data.excluded,
    load: async (operation, path) => {
      const bytes = data.files.get(data.sources.find(r => r.operation === operation && r.path === path).sha256);
      if (!bytes) throw lost();
      return Uint8Array.from(bytes).buffer;
    },
    media: async name => { if (!data.media.has(name)) throw lost(); return new Blob([data.media.get(name)]); },
    begin: async () => { data.staged = {files: new Map(), media: new Map()}; return randomUUID(); },
    discard: async () => { data.staged = null; data.discarded++; },
    backup: {
      info: async () => ({header: data.header, folder: null, free: 1e9}),
      have: async () => ({sources: [], media: []}),
      save: async (operation, rows, bytes) => { data.staged.files.set(rows[0].sha256, Buffer.from(bytes)); },
      media: async (name, blob) => { data.staged.media.set(name, Buffer.from(await blob.arrayBuffer())); },
      adopt: async (operation, {tables, meta, restore}) => {
        Object.assign(data, {revision: meta.revision + 1, sources: tables.sources, catalog: tables.catalog, glasgow: tables.glasgow, polar: tables.polar,
          notes: tables.annotations, excluded: tables.excluded, header: restore, ...data.staged});
      },
    },
  };
  return {data, backend};
}
const tables = ({data}) => ({sources: data.sources, catalog: data.catalog, glasgow: data.glasgow, polar: data.polar, notes: data.notes, excluded: data.excluded});

function addNight({data}, day, size = 3000) {
  const bytes = randomBytes(size), key = `2026-12-${day}`;
  data.files.set(sha(bytes), bytes);
  data.sources.push({operation: 'op' + day, path: `DATALOG/${day}/A.EDF`, name: 'A.EDF', size, sha256: sha(bytes), reader: 'r', imported: Date.UTC(2026, 11, day), revision: ++data.revision, keys: [key]});
  data.catalog.push({key, usage: 5, intervals: [], channels: {}, events: {}});
}
function addNote({data}, id, photo) {
  data.media.set(sha(photo), photo);
  data.notes.push({id, night: data.catalog[0].key, start: 1, end: 2, title: 'Nota ' + id, text: '', revision: 1, media: [{name: id + '.png', type: 'image/png', size: photo.length, sha256: sha(photo)}]});
}
const PHOTO = randomBytes(1048576 + 9);
function full() {
  const d = device();
  addNight(d, '19');
  addNight(d, '20');
  addNote(d, 'n1', PHOTO);
  addNote(d, 'n2', PHOTO);
  d.data.excluded = ['2026-12-20'];
  d.data.glasgow = [{key: '2026-12-19', version: 'x', total: 1}];
  d.data.polar = [{id: 'f'.repeat(64), night: '2026-12-19'}];
  return d;
}

function disk() {
  const files = new Map(), writes = [], self = {files, writes, failAt: Infinity,
    target: {
      read: async path => files.get(path) ?? null,
      write: async (path, bytes) => {
        if (writes.length >= self.failAt) throw Error('disco staccato');
        writes.push(path);
        files.set(path, Buffer.from(bytes));
      }},
    get source() { return {read: self.target.read, list: async () => [...files.keys()]}; }};
  return self;
}
const blocks = d => [...d.files.keys()].filter(p => p.startsWith('blocks/'));

test('un archivio passa nel backup e torna identico in uno vuoto, con un allegato condiviso scritto una volta', async () => {
  const keys = await S.createKeys(), a = full(), d = disk(), b = device();
  const {name, missing} = await B.exportBackup(a.backend, keys, d.target);
  assert.deepEqual(missing, []);
  assert.equal(d.writes.at(-1), 'latest');
  assert.equal(new Set(d.writes).size, d.writes.length);
  const master = await S.unlock(keys.header, keys.recovery);
  const {versions, broken} = await B.versions(d.source, master);
  assert.deepEqual([versions.map(v => v.name), broken], [[name], 0]);
  const seen = await B.inspect(d.source, master, name);
  assert.deepEqual([seen.nights, seen.notes, seen.bytes, seen.complete], [['2026-12-19'], 2, 6000 + PHOTO.length, true]);
  await B.restoreBackup(b.backend, d.source, master, name);
  assert.deepEqual(tables(b), tables(a));
  assert.deepEqual([b.data.files, b.data.media], [a.data.files, a.data.media]);
  assert.deepEqual(b.data.header, keys.header);
});

test('il secondo backup scrive solo le differenze, riscrive un blocco guasto e lascia ripristinabile il primo', async () => {
  const keys = await S.createKeys(), a = full(), d = disk();
  const first = await B.exportBackup(a.backend, keys, d.target), before = tables(a), old = structuredClone(before);
  assert.equal(await B.needed(a.backend, d.target, keys), 0);
  addNight(a, '21', 5000);
  assert.equal(await B.needed(a.backend, d.target, keys), 5000);
  const victim = blocks(d).sort((x, y) => d.files.get(y).length - d.files.get(x).length)[0];
  d.files.get(victim)[100] ^= 1;
  d.writes.length = 0;
  const second = await B.exportBackup(a.backend, keys, d.target);
  assert.ok(d.writes.includes(victim));
  // Un originale, le tabelle di sorgenti e catalogo, il blocco guasto, manifesto e puntatore.
  assert.equal(d.writes.length, 6);
  for (const [{name}, count] of [[first, 2], [second, 3]]) {
    const b = device();
    await B.restoreBackup(b.backend, d.source, keys.master, name);
    assert.equal(b.data.sources.length, count);
    if (count === 2) assert.deepEqual(tables(b), old);
  }
});

test('un backup interrotto dopo qualunque scrittura, o annullato, non tocca quello di prima', async () => {
  const keys = await S.createKeys(), a = full(), d = disk();
  const {name} = await B.exportBackup(a.backend, keys, d.target);
  addNight(a, '21');
  for (let writes = 0; ; writes++) {
    const copy = disk();
    for (const [path, bytes] of d.files) copy.files.set(path, Buffer.from(bytes));
    copy.failAt = writes;
    const done = await B.exportBackup(a.backend, keys, copy.target).then(() => true, () => false);
    if (done) { assert.ok(writes >= 4); break; }
    const b = device();
    await B.restoreBackup(b.backend, copy.source, keys.master, name);
    assert.equal(b.data.sources.length, 2);
    assert.equal(copy.files.get('latest').toString(), name);
  }
  const before = d.files.size;
  await assert.rejects(B.exportBackup(a.backend, keys, d.target, {onProgress() { throw Object.assign(Error('Annullato'), {code: 'STOPPED'}); }}), code('STOPPED'));
  assert.equal(d.files.size, before);
});

test('un file già perso si dichiara; se è già nel backup resta', async () => {
  const keys = await S.createKeys(), a = full(), d = disk(), other = disk();
  await B.exportBackup(a.backend, keys, d.target);
  a.data.files.delete(a.data.sources[0].sha256);
  assert.deepEqual((await B.exportBackup(a.backend, keys, d.target)).missing, []);
  const {name, missing} = await B.exportBackup(a.backend, keys, other.target);
  assert.deepEqual(missing.map(m => m.path), ['DATALOG/19/A.EDF']);
  const b = device();
  const done = await B.restoreBackup(b.backend, other.source, keys.master, name);
  assert.deepEqual([done.lost, b.data.files.size, b.data.sources.length], [['DATALOG/19/A.EDF'], 1, 2]);
});

test('un allegato tolto durante il backup non passa per perso', async () => {
  const keys = await S.createKeys(), a = full(), d = disk(), {media} = a.backend;
  a.backend.media = name => { a.data.media.clear(); a.data.notes = []; return media(name); };
  await assert.rejects(B.exportBackup(a.backend, keys, d.target), code('CONFLICT'));
  assert.ok(!d.files.has('latest'));
});

test('un altro archivio o un formato sconosciuto nella destinazione non si toccano', async () => {
  const keys = await S.createKeys(), others = await S.createKeys(), a = full(), d = disk();
  await B.exportBackup(a.backend, others, d.target);
  const before = new Map(d.files);
  await assert.rejects(B.exportBackup(a.backend, keys, d.target));
  d.files.set('archive.json', Buffer.from(JSON.stringify({...keys.header, version: 2})));
  before.set('archive.json', d.files.get('archive.json'));
  await assert.rejects(B.exportBackup(a.backend, keys, d.target), code('ARCHIVE_NEWER'));
  assert.deepEqual(d.files, before);
});

test('blocco mancante o alterato, archivio non vuoto, annullamento e spazio esaurito: niente viene ripristinato', async () => {
  const keys = await S.createKeys(), a = full(), d = disk(), empty = tables(device());
  const {name} = await B.exportBackup(a.backend, keys, d.target);
  for (const path of blocks(d)) {
    const bytes = d.files.get(path), b = device();
    d.files.delete(path);
    await assert.rejects(B.restoreBackup(b.backend, d.source, keys.master, name), code('MISSING'), path);
    const bad = Buffer.from(bytes);
    bad[bad.length - 1] ^= 1;
    d.files.set(path, bad);
    await assert.rejects(B.restoreBackup(b.backend, d.source, keys.master, name), code('DAMAGED'), path);
    assert.deepEqual([tables(b), b.data.revision, b.data.files.size, b.data.header], [empty, 0, 0, null]);
    d.files.set(path, bytes);
  }
  await assert.rejects(B.restoreBackup(a.backend, d.source, keys.master, name), code('NOT_EMPTY'));
  const b = device();
  await assert.rejects(B.restoreBackup(b.backend, d.source, keys.master, name, {onProgress({done}) { if (done === 1) throw Object.assign(Error('Annullato'), {code: 'STOPPED'}); }}), code('STOPPED'));
  b.backend.backup.save = async () => { throw new DOMException('pieno', 'QuotaExceededError'); };
  await assert.rejects(B.restoreBackup(b.backend, d.source, keys.master, name), code('NO_SPACE'));
  assert.deepEqual([tables(b), b.data.discarded, b.data.staged], [empty, 2, null]);
});

test('le versioni sono in ordine di data, e un manifesto che non si legge si conta soltanto', async () => {
  const keys = await S.createKeys(), a = full(), d = disk();
  const first = await B.exportBackup(a.backend, keys, d.target);
  await new Promise(resolve => setTimeout(resolve, 5));
  const second = await B.exportBackup(a.backend, keys, d.target);
  d.files.set('revisions/' + 'a'.repeat(64), Buffer.from('rovinato'));
  const {versions, broken} = await B.versions(d.source, keys.master);
  assert.deepEqual([versions.map(v => v.name), broken], [[second.name, first.name], 1]);
});

test('da una cartella sincronizzata si recupera anche una versione non più attuale', async () => {
  const {publish} = await import('../archive/published.js');
  const keys = await S.createKeys(), a = full(), d = disk(), b = device();
  const first = await publish(a.backend, keys, d.target), old = structuredClone(tables(a));
  addNight(a, '21');
  await publish(a.backend, keys, d.target, [first], {base: first});
  assert.equal((await B.versions(d.source, keys.master)).versions.length, 2);
  await B.restoreBackup(b.backend, d.source, keys.master, first);
  assert.deepEqual(tables(b), old);
});

test('un blocco che il disco non legge si riscrive; se la cartella non c\'è più ci si ferma', async () => {
  const keys = await S.createKeys(), a = full(), d = disk(), {read} = d.target;
  await B.exportBackup(a.backend, keys, d.target);
  for (const victim of blocks(d)) {
    let sick = true;
    const target = {read: async path => { if (path === victim && sick) throw Object.assign(Error('Errno 5'), {code: 'SERVER'}); return read(path); },
      write: async (path, bytes) => { if (path === victim) sick = false; return d.target.write(path, bytes); }};
    await B.needed(a.backend, target, keys);
    await B.exportBackup(a.backend, keys, target);
    assert.equal(sick, false, victim);
  }
  const gone = {...d.target, read: async path => { if (path.startsWith('blocks/')) throw Object.assign(Error('staccato'), {code: 'NO_FOLDER'}); return read(path); }};
  await assert.rejects(B.exportBackup(a.backend, keys, gone), code('NO_FOLDER'));
});
