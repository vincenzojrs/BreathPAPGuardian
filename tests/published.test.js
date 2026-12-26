// SPDX-License-Identifier: GPL-3.0-or-later
// Copia cifrata di un archivio: archivio di partenza e destinazione finti, in memoria.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const {createHash, randomBytes} = require('node:crypto');

let S, P;
before(async () => {
  S = await import('../archive/seal.js');
  P = await import('../archive/published.js');
});

const MB = 1048576;
const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const code = expected => error => error.code === expected;
const buffer = bytes => bytes.buffer.slice(bytes.byteOffset, bytes.byteOffset + bytes.byteLength);
const SERIAL = 'SG000123', DEVICE = 'AirSense di prova', TITLE = 'Titolo riservato', TEXT = 'Testo riservato', ATTACHED = 'foto-riservata.jpg';

// Un archivio con ogni tabella, due versioni di un originale, file vuoto, di 1 MB e di 1 MB più un byte.
function source() {
  const files = {
    'DATALOG/20261219/A.EDF': randomBytes(MB + 1),
    'DATALOG/20261219/B.EDF': randomBytes(MB),
    'DATALOG/20261220/VUOTO.EDF': Buffer.alloc(0),
    'STR.EDF': randomBytes(2 * MB + 5),
  };
  const row = (operation, path, bytes, imported) => ({operation, path, name: path.split('/').at(-1), size: bytes.length, sha256: sha(bytes),
    reader: 'resmed-edf-v1', imported: Date.parse(imported), revision: 1, keys: ['2026-12-19'], bytes});
  const rows = Object.entries(files).map(([path, bytes]) => row('a', path, bytes, '2026-11-30T23:00:00Z'));
  rows.push(row('b', 'STR.EDF', randomBytes(40), '2026-12-21T08:00:00Z'));
  const photo = randomBytes(MB + 7);
  const night = (key, usage) => ({key, usage, intervals: [], channels: {'Press.2s': {unit: 'cmH2O', all: {mean: 8}}}, events: {apnea: 1}});
  const data = {
    revision: 3, rows, photo,
    catalog: [night('2026-11-30', 5), night('2026-12-19', 4), night('2026-12-20', 3)],
    glasgow: [{key: '2026-12-19', version: 'x', total: 1}],
    polar: [{id: 'f'.repeat(64), night: '2026-12-19', start: 1, hidden: false}],
    notes: [{id: 'n1', night: '2026-12-19', start: 2, end: 3, title: TITLE, text: TEXT, revision: 1,
      media: [{name: ATTACHED, type: 'image/jpeg', size: photo.length, sha256: sha(photo)}]}],
    excluded: ['2026-12-20'],
  };
  const find = (operation, path) => data.rows.find(r => r.operation === operation && r.path === path);
  data.backend = {
    state: async () => ({revision: data.revision, device: DEVICE, serial: SERIAL, dataDir: '/Users/nomeutente/dati', app: 'sleep-guardian'}),
    catalog: async () => data.catalog,
    sources: async () => data.rows.map(({bytes, ...r}) => r),
    load: async (operation, path) => buffer(find(operation, path).bytes),
    glasgow: async () => data.glasgow,
    polar: async () => data.polar,
    annotations: async night => data.notes.filter(n => night === undefined || n.night === night),
    media: async () => new Blob([data.photo]),
    excluded: async () => data.excluded,
  };
  return data;
}

// remember: come la cartella vera, ricorda le dimensioni scritte e dice quali blocchi ci sono già.
function folder({remember = false} = {}) {
  const files = new Map(), reads = [], writes = [], sizes = new Map();
  const self = {files, reads, writes, failAt: Infinity,
    async write(path, bytes) {
      if (writes.length >= self.failAt) throw Error('interrotto');
      writes.push(path);
      files.set(path, Buffer.from(bytes));
      sizes.set(path, bytes.length ?? bytes.byteLength);
    },
    async read(path) { reads.push(path); return files.get(path) ?? null; }};
  if (remember) self.has = async path => files.get(path)?.length === sizes.get(path) && sizes.has(path);
  return self;
}

// Conta quante volte si leggono originali e allegati.
function counted(data) {
  const count = {load: 0, media: 0}, {load, media} = data.backend;
  data.backend.load = (...args) => { count.load++; return load(...args); };
  data.backend.media = (...args) => { count.media++; return media(...args); };
  return count;
}

async function published(data = source()) {
  const keys = await S.createKeys(), target = folder();
  const revision = await P.publish(data.backend, keys, target);
  return {data, keys, target, revision};
}
const blocks = target => [...target.files.keys()].filter(p => p.startsWith('blocks/'));
// I percorsi dei blocchi di un file, in ordine: si ricavano dal contenuto.
async function blocksOf(keys, bytes) {
  const seal = await S.openSeal(keys.header, keys.master), found = [];
  for (let at = 0; at < bytes.length; at += MB) {
    const {name} = await seal.seal(S.BLOCK, bytes.subarray(at, at + MB));
    found.push(`blocks/${name.slice(0, 2)}/${name}`);
  }
  return found;
}

test('originali, versioni vecchie e allegati tornano identici', async () => {
  const {data, keys, target, revision} = await published();
  assert.equal(target.files.get('latest').toString(), revision);
  assert.equal(target.writes[0], 'archive.json');
  assert.equal(target.writes.at(-2), 'revisions/' + revision);
  assert.equal(target.writes.at(-1), 'latest');
  const backend = await P.publishedBackend(target, keys.master);
  assert.deepEqual(await backend.sources(), await data.backend.sources().then(rows => [...rows].sort((a, b) => a.operation + a.path < b.operation + b.path ? -1 : 1)));
  for (const {operation, path, bytes} of data.rows)
    assert.equal(sha(Buffer.from(await backend.load(operation, path))), sha(bytes), path);
  assert.deepEqual(await backend.state(), {revision: 3, device: DEVICE, serial: SERIAL});
  assert.deepEqual(await backend.catalog(), data.catalog);
  assert.deepEqual(await backend.catalog({from: '2026-12-01', to: '2026-12-19'}), [data.catalog[1]]);
});

test('la copia si apre come un archivio, con le notti escluse nascoste', async () => {
  const {data, keys, target} = await published();
  const archive = await P.openPublished(target, keys.master);
  assert.deepEqual((await archive.listNights()).map(n => n.key), ['2026-11-30', '2026-12-19']);
  assert.deepEqual((await archive.getTrend({}, ['usage', 'apnea'])).rows.map(r => r.usage), [5, 4]);
  assert.deepEqual(await archive.getExcluded(), ['2026-12-20']);
  assert.deepEqual(await archive.getPolar(), data.polar);
  const [note] = await archive.getAnnotations('2026-12-19');
  assert.deepEqual(note, data.notes[0]);
  assert.equal(sha(Buffer.from(await (await archive.loadMedia(note.media[0])).arrayBuffer())), sha(data.photo));
});

test('ogni scrittura sulla copia è rifiutata', async () => {
  const {keys, target} = await published();
  const archive = await P.openPublished(target, keys.master), before = target.writes.length;
  for (const name of ['importSources', 'importPolar', 'importSensor', 'hidePolar', 'alignRecording', 'excludeNight', 'restoreNight', 'saveAnnotation', 'removeAnnotation', 'analyzeGlasgow', 'exportArchive'])
    await assert.rejects(archive[name](), code('READ_ONLY'), name);
  assert.equal(target.writes.length, before);
});

test('un tratto a cavallo di due blocchi legge solo quei due', async () => {
  const {data, keys, target} = await published();
  const backend = await P.publishedBackend(target, keys.master), {bytes} = data.rows.find(r => r.path === 'STR.EDF' && r.operation === 'a');
  await backend.sources();
  const before = target.reads.length;
  const found = await backend.load('a', 'STR.EDF', undefined, {at: MB - 3, length: 6});
  assert.deepEqual(Buffer.from(found), bytes.subarray(MB - 3, MB + 3));
  assert.deepEqual(target.reads.slice(before), (await blocksOf(keys, bytes)).slice(0, 2));
});

test('un blocco mancante o guasto ferma solo il suo file, senza byte parziali', async () => {
  const {data, keys, target} = await published();
  const str = data.rows.find(r => r.path === 'STR.EDF' && r.operation === 'a'), last = (await blocksOf(keys, str.bytes)).at(-1);
  const good = target.files.get(last);
  for (const [broken, expected] of [[null, 'MISSING'], [Buffer.concat([good.subarray(0, -1), Buffer.from([good.at(-1) ^ 1])]), 'DAMAGED']]) {
    if (broken) target.files.set(last, broken); else target.files.delete(last);
    const backend = await P.publishedBackend(target, keys.master);
    await assert.rejects(backend.load('a', 'STR.EDF'), code(expected));
    const other = data.rows.find(r => r.path === 'DATALOG/20261219/A.EDF');
    assert.equal(sha(Buffer.from(await backend.load('a', other.path))), other.sha256);
  }
});

test('manifesto o catalogo guasti, o chiave di un altro archivio: la copia non si apre', async () => {
  const {data, keys, target, revision} = await published();
  const other = await S.createKeys();
  await assert.rejects(P.openPublished(target, other.master), code('DAMAGED'));
  const name = 'revisions/' + revision, good = target.files.get(name);
  target.files.set(name, good.subarray(0, -1));
  await assert.rejects(P.openPublished(target, keys.master), code('DAMAGED'));
  target.files.set(name, good);
  const catalog = Buffer.from(JSON.stringify(data.catalog.slice(1)));
  target.files.delete((await blocksOf(keys, catalog))[0]);
  await assert.rejects(P.openPublished(target, keys.master), code('MISSING'));
});

test('interrotta dopo una qualsiasi scrittura, resta la revisione di prima', async () => {
  const data = source(), keys = await S.createKeys(), target = folder();
  const first = await P.publish(data.backend, keys, target), steps = target.writes.length;
  data.revision = 4;
  data.catalog = [...data.catalog, {key: '2026-12-21', usage: 6, intervals: [], channels: {}, events: {}}];
  // La seconda pubblicazione non riscrive l'intestazione.
  for (let step = 0; step < steps - 1; step++) {
    target.failAt = target.writes.length + step;
    await assert.rejects(P.publish(data.backend, keys, target, [first]), /interrotto/);
    assert.equal(target.files.get('latest').toString(), first, `passo ${step}`);
    target.failAt = Infinity;
  }
  const archive = await P.openPublished(target, keys.master);
  assert.equal((await archive.listNights()).length, 2);
  const second = await P.publish(data.backend, keys, target, [first]);
  assert.notEqual(second, first);
  assert.equal((await (await P.openPublished(target, keys.master)).listNights()).length, 3);
});

test('una prima pubblicazione interrotta non lascia niente di apribile', async () => {
  const keys = await S.createKeys();
  for (const step of [0, 1, 2]) {
    const target = folder();
    target.failAt = step;
    await assert.rejects(P.publish(source().backend, keys, target), /interrotto/);
    assert.equal(target.files.has('latest'), false);
    await assert.rejects(P.openPublished(target, keys.master), code('MISSING'));
  }
});

test('se l\'archivio cambia durante la copia non si pubblica', async () => {
  const data = source(), keys = await S.createKeys(), target = folder(), load = data.backend.load;
  data.backend.load = async (...args) => { data.revision = 4; return load(...args); };
  await assert.rejects(P.publish(data.backend, keys, target), code('CONFLICT'));
  assert.equal(target.files.has('latest'), false);
});


test('la destinazione di un altro archivio non si tocca', async () => {
  const {data, target} = await published();
  const writes = target.writes.length;
  await assert.rejects(P.publish(data.backend, await S.createKeys(), target), code('OTHER_ARCHIVE'));
  assert.equal(target.writes.length, writes);
});

test('una destinazione di versione più recente o senza intestazione non si tocca', async () => {
  const {data, keys, target} = await published();
  const header = target.files.get('archive.json');
  const refused = async expected => {
    const writes = target.writes.length;
    await assert.rejects(P.publish(data.backend, keys, target), code(expected));
    assert.equal(target.writes.length, writes);
  };
  target.files.set('archive.json', Buffer.from(JSON.stringify({...keys.header, version: 2})));
  await refused('ARCHIVE_NEWER');
  target.files.set('archive.json', Buffer.from('null'));
  await refused('DAMAGED');
  // Cartella sincronizzata a metà: manca l'intestazione, l'unica copia della chiave madre avvolta.
  target.files.delete('archive.json');
  await refused('OTHER_ARCHIVE');
  target.files.set('archive.json', header);
  await P.publish(data.backend, keys, target);
});

test('il manifesto cita le revisioni da cui discende', async () => {
  const {createArchive} = await import('../archive/archive.js');
  const data = source(), keys = await S.createKeys(), target = folder();
  // exportArchive usa navigator.locks, che Node 22 non ha.
  const locks = globalThis.navigator?.locks;
  if (!locks) Object.defineProperty(globalThis, 'navigator', {value: {locks: {request: (name, run) => run()}}, configurable: true});
  const archive = createArchive(data.backend);
  const first = await archive.exportArchive(target, keys);
  const second = await archive.exportArchive(target, keys, [first]);
  const seal = await S.openSeal(keys.header, keys.master);
  const manifest = async name => JSON.parse(Buffer.from(await seal.open(S.MANIFEST, name, target.files.get('revisions/' + name))));
  assert.deepEqual((await manifest(first)).parents, []);
  assert.deepEqual((await manifest(second)).parents, [first]);
});

test('nei file pubblicati non compaiono date, nomi, numero di serie, testi o percorsi', async () => {
  const {target} = await published();
  const secrets = ['2026-12', '2026-11', SERIAL, DEVICE, TITLE, TEXT, ATTACHED, 'DATALOG', 'STR.EDF', 'nomeutente', 'resmed', 'Press.2s'];
  assert.ok(blocks(target).length > 5);
  for (const [path, bytes] of target.files)
    for (const secret of secrets) {
      assert.ok(!path.includes(secret), `${path}: ${secret}`);
      assert.ok(!bytes.includes(secret), `dentro ${path}: ${secret}`);
    }
});

test('salvare solo testo non rilegge originali né allegati e riscrive il minimo', async () => {
  const data = source(), keys = await S.createKeys(), target = folder({remember: true});
  const first = await P.publish(data.backend, keys, target);
  const count = counted(data), before = target.writes.length;
  data.notes = [{...data.notes[0], text: 'Testo nuovo', revision: 2}];
  const second = await P.publish(data.backend, keys, target, [first], {base: first});
  assert.deepEqual(count, {load: 0, media: 0});
  const written = target.writes.slice(before);
  assert.equal(written.filter(p => p.startsWith('blocks/')).length, 1, written.join());
  assert.deepEqual(written.slice(1), ['revisions/' + second, 'latest']);
  const archive = await P.openPublished(target, keys.master);
  const [note] = await archive.getAnnotations('2026-12-19');
  assert.equal(note.text, 'Testo nuovo');
  assert.equal(sha(Buffer.from(await (await archive.loadMedia(note.media[0])).arrayBuffer())), sha(data.photo));
});

test('una pubblicazione interrotta riprende senza riscrivere i blocchi validi', async () => {
  const data = source(), keys = await S.createKeys(), target = folder({remember: true});
  for (let step = 0; step < 40 && !target.files.has('latest'); step++) {
    // Due scritture per volta: il manifesto ha ogni volta un nome nuovo.
    target.failAt = target.writes.length + 2;
    await P.publish(data.backend, keys, target).catch(e => assert.match(e.message, /interrotto/));
  }
  target.failAt = Infinity;
  const blockWrites = target.writes.filter(p => p.startsWith('blocks/'));
  assert.equal(new Set(blockWrites).size, blockWrites.length, 'un blocco scritto due volte');
  const archive = await P.openPublished(target, keys.master);
  assert.equal((await archive.listNights()).length, 2);
});

test('un blocco mancante o di dimensione diversa si riscrive', async () => {
  const data = source(), keys = await S.createKeys(), target = folder({remember: true});
  const first = await P.publish(data.backend, keys, target);
  const [gone, short] = await blocksOf(keys, data.rows[0].bytes);
  target.files.delete(gone);
  target.files.set(short, target.files.get(short).subarray(0, -1));
  const before = target.writes.length;
  await P.publish(data.backend, keys, target, [first], {base: first});
  const written = target.writes.slice(before);
  assert.ok(written.includes(gone) && written.includes(short), written.join());
  const backend = await P.publishedBackend(target, keys.master);
  assert.equal(sha(Buffer.from(await backend.load('a', data.rows[0].path))), data.rows[0].sha256);
});

test('se la versione di partenza non si legge, si pubblica tutto dagli originali', async () => {
  const data = source(), keys = await S.createKeys(), target = folder({remember: true});
  const first = await P.publish(data.backend, keys, target), count = counted(data);
  target.files.delete('revisions/' + first);
  await P.publish(data.backend, keys, target, [first], {base: first});
  assert.equal(count.load, data.rows.length);
  assert.equal(count.media, 1);
});

test('un file già perso si dichiara e non ferma il resto; se era pubblicato, resta', async () => {
  const data = source(), keys = await S.createKeys(), target = folder({remember: true});
  const first = await P.publish(data.backend, keys, target);
  // Perso dopo essere stato pubblicato.
  data.rows[0].bytes = Buffer.from('rovinato');
  data.photo = Buffer.alloc(3);
  const missing = [];
  await P.publish(data.backend, keys, target, [first], {base: first, missing});
  assert.deepEqual(missing, []);
  // Perso prima di essere pubblicato la prima volta.
  const fresh = source(), other = folder({remember: true});
  fresh.rows[0].bytes = Buffer.from('rovinato');
  fresh.photo = Buffer.alloc(3);
  await P.publish(fresh.backend, keys, other, [], {missing});
  assert.deepEqual(missing.map(m => m.path).sort(), ['DATALOG/20261219/A.EDF', ATTACHED].sort());
  const backend = await P.publishedBackend(other, keys.master);
  await assert.rejects(backend.load('a', 'DATALOG/20261219/A.EDF'), code('MISSING'));
  const archive = await P.openPublished(other, keys.master);
  const [note] = await archive.getAnnotations('2026-12-19');
  await assert.rejects(archive.loadMedia(note.media[0]), code('MEDIA_LOST'));
  assert.equal(sha(Buffer.from(await backend.load('a', 'STR.EDF'))), fresh.rows[3].sha256);
});
