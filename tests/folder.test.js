// SPDX-License-Identifier: GPL-3.0-or-later
// La cartella sincronizzata: due Mac finti in memoria che condividono una cartella.
const {test, before} = require('node:test');
const assert = require('node:assert/strict');
const {createHash, randomBytes, randomUUID} = require('node:crypto');

let S, F;
before(async () => {
  S = await import('../archive/seal.js');
  F = await import('../archive/folder.js');
});

const sha = bytes => createHash('sha256').update(bytes).digest('hex');
const code = expected => error => error.code === expected;

// Il cloud: un solo insieme di file. Copiarlo e toglierne dei file simula una sincronizzazione a metà.
const cloud = () => ({files: new Map(), header: null});

// Un Mac: l'archivio locale in memoria, come il server, e la sua vista della cartella.
function mac(shared) {
  const data = {revision: 0, changes: 0, published: -1, base: null, blocked: false, sources: [], notes: [], catalog: [], excluded: [],
    files: new Map(), media: new Map(), sizes: new Map(), parents: {}, aside: [], pending: new Map()};
  const self = {data, shared, failWrite: null};
  const list = () => {
    const names = [...shared.files.keys()];
    const revisions = names.filter(p => p.startsWith('revisions/')).map(p => p.slice(10)).sort();
    const blocks = names.filter(p => p.startsWith('blocks/')).map(p => p.slice(-64));
    return {revisions, blocks, intact: blocks.filter(n => data.sizes.get(n) === shared.files.get(`blocks/${n.slice(0, 2)}/${n}`).length), parents: {...data.parents}, aside: [...data.aside]};
  };
  self.backend = {
    state: async () => ({revision: data.revision, device: 'PAP', serial: 'S1'}),
    catalog: async () => data.catalog, sources: async () => data.sources, glasgow: async () => [], polar: async () => [],
    annotations: async () => data.notes, excluded: async () => data.excluded,
    load: async (operation, path) => {
      const row = data.sources.find(r => r.operation === operation && r.path === path);
      return Uint8Array.from(data.files.get(row.sha256)).buffer;
    },
    media: async name => new Blob([data.media.get(name)]),
    begin: async () => { const op = randomUUID(); data.pending.set(op, true); return op; },
    save: async (operation, source, bytes) => { data.files.set(source.sha256, Buffer.from(bytes)); },
    discard: async operation => { data.pending.delete(operation); },
    folder: {
      info: async () => ({folder: 'x', header: shared.header, base: data.base, changes: data.changes, published: data.published, blocked: data.blocked}),
      list: async () => list(),
      read: async path => {
        if (!shared.files.has(path)) throw Object.assign(Error('manca'), {code: 'MISSING'});
        return shared.files.get(path);
      },
      write: async (path, bytes) => {
        if (self.failWrite?.(path)) throw Error('interrotto');
        shared.files.set(path, Buffer.from(bytes));
        if (path.startsWith('blocks/')) data.sizes.set(path.slice(-64), bytes.length);
      },
      parents: async found => { Object.assign(data.parents, found); },
      aside: async names => { data.aside.push(...names); },
      published: async (base, changes) => { data.base = base; data.published = changes; },
      block: async blocked => { data.blocked = blocked; },
      have: async () => ({sources: [...data.files.keys()], media: [...data.media.keys()]}),
      media: async (name, blob) => { data.media.set(name, Buffer.from(await blob.arrayBuffer())); },
      adopt: async (operation, request) => {
        assert.equal(request.changes, data.changes);
        const {tables, meta} = request;
        Object.assign(data, {sources: tables.sources, notes: tables.annotations, catalog: tables.catalog, excluded: tables.excluded,
          revision: Math.max(data.revision, meta.revision) + 1, base: request.base, changes: data.changes + 1, blocked: false});
        data.published = data.changes;
        for (const name of request.blocks) data.sizes.set(name, shared.files.get(`blocks/${name.slice(0, 2)}/${name}`).length);
      },
    },
  };
  return self;
}

// Importa una notte sintetica: un originale, il catalogo, la revisione avanza.
function importNight(m, day) {
  const bytes = randomBytes(3000), key = `2026-12-${day}`;
  m.data.files.set(sha(bytes), bytes);
  m.data.sources.push({operation: 'op' + day, path: `DATALOG/${day}/A.EDF`, name: 'A.EDF', size: bytes.length, sha256: sha(bytes), reader: 'r', imported: Number(day), revision: ++m.data.revision, keys: [key]});
  m.data.catalog.push({key, usage: 5, intervals: [], channels: {}, events: {}});
  m.data.changes++;
}
// Salva una nota: non cambia la revisione, solo il contatore delle modifiche.
function writeNote(m, title, night = m.data.catalog[0].key) {
  m.data.notes.push({id: randomUUID(), night, start: 1, end: 2, title, text: '', revision: 1, media: []});
  m.data.changes++;
}
const notes = m => m.data.notes.map(n => n.title).sort();
const nights = m => m.data.catalog.map(n => n.key);
const clone = shared => ({files: new Map(shared.files), header: shared.header});

// A pubblica, B carica: il punto di partenza delle prove.
async function pair() {
  const keys = await S.createKeys(), shared = cloud();
  shared.header = keys.header;
  const a = mac(shared), b = mac(shared);
  importNight(a, '19');
  writeNote(a, 'di A');
  await F.sync(a.backend, keys.master);
  const [head] = (await F.status(b.backend, keys.master)).heads;
  await F.load(b.backend, keys.master, head);
  return {keys, shared, a, b, master: keys.master};
}

test('cartella vuota: si pubblica solo quando c\'è qualcosa, poi è tutto a posto', async () => {
  const keys = await S.createKeys(), shared = cloud(), a = mac(shared);
  shared.header = keys.header;
  assert.equal((await F.sync(a.backend, keys.master)).state, 'empty');
  assert.equal(shared.files.size, 0);
  importNight(a, '19');
  const done = await F.sync(a.backend, keys.master);
  assert.deepEqual([done.state, done.published, done.blocked, done.dirty], ['same', true, false, false]);
  assert.equal((await F.sync(a.backend, keys.master)).published, false);
});

test('un Mac nuovo resta bloccato finché non carica', async () => {
  const keys = await S.createKeys(), shared = cloud(), a = mac(shared), b = mac(shared);
  shared.header = keys.header;
  importNight(a, '19');
  writeNote(a, 'di A');
  await F.sync(a.backend, keys.master);
  b.data.published = -1;
  const found = await F.sync(b.backend, keys.master);
  assert.deepEqual([found.state, found.blocked, found.published], ['remote', true, false]);
  await F.load(b.backend, keys.master, found.heads[0]);
  assert.deepEqual([nights(b), notes(b)], [['2026-12-19'], ['di A']]);
  assert.equal(sha(Buffer.from(await b.backend.load('op19', 'DATALOG/19/A.EDF'))), b.data.sources[0].sha256);
  assert.deepEqual([(await F.status(b.backend, keys.master)).state, b.data.blocked], ['same', false]);
});

test('chi è rimasto indietro si blocca, carica e prosegue', async () => {
  const {a, b, master} = await pair();
  writeNote(b, 'di B');
  await F.sync(b.backend, master);
  const behind = await F.sync(a.backend, master);
  assert.deepEqual([behind.state, behind.blocked, behind.published], ['remote', true, false]);
  await F.load(a.backend, master, behind.heads[0]);
  assert.deepEqual(notes(a), ['di A', 'di B']);
  assert.equal((await F.status(a.backend, master)).state, 'same');
});

test('due modifiche insieme: due versioni nella cartella, si sceglie e il conflitto non torna', async () => {
  for (const pick of ['mine', 'other']) {
    const {a, b, master} = await pair();
    writeNote(a, 'solo A');
    writeNote(b, 'solo B');
    await F.sync(b.backend, master);
    const split = await F.sync(a.backend, master);
    assert.deepEqual([split.state, split.heads.length, split.published, split.blocked], ['diverged', 2, true, false]);
    const shown = await Promise.all(split.heads.map(head => F.describe(a.backend, master, head)));
    assert.deepEqual(shown.map(v => v.notes.map(n => n.title).filter(t => t.startsWith('solo'))).flat().sort(), ['solo A', 'solo B']);
    const choice = pick === 'mine' ? a.data.base : split.heads.find(h => h !== a.data.base);
    const done = await F.resolve(a.backend, master, choice, split.heads);
    assert.deepEqual([done.state, done.heads.length], ['same', 1]);
    assert.deepEqual(notes(a), ['di A', pick === 'mine' ? 'solo A' : 'solo B']);
    const other = await F.sync(b.backend, master);
    assert.equal(other.state, 'remote', pick);
    await F.load(b.backend, master, other.heads[0]);
    assert.deepEqual(notes(b), notes(a));
    assert.equal((await F.status(b.backend, master)).state, 'same');
  }
});

test('tre versioni attuali: la scelta le cita tutte', async () => {
  const {shared, a, b, keys, master} = await pair();
  const c = mac(shared);
  await F.load(c.backend, master, b.data.base);
  for (const [m, title] of [[a, 'A2'], [b, 'B2'], [c, 'C2']]) writeNote(m, title);
  const start = clone(shared);
  for (const m of [a, b, c]) await F.sync(m.backend, master);
  const found = await F.status(a.backend, master);
  assert.deepEqual([found.state, found.heads.length], ['diverged', 3]);
  assert.equal((await F.resolve(a.backend, master, found.heads[0], found.heads)).heads.length, 1);
});

test('il caricamento interrotto prima del manifesto finale si ripete senza perdere versioni', async () => {
  const {a, b, master} = await pair();
  writeNote(a, 'solo A');
  writeNote(b, 'solo B');
  await F.sync(b.backend, master);
  const split = await F.sync(a.backend, master);
  const choice = split.heads.find(h => h !== a.data.base);
  a.failWrite = path => path.startsWith('revisions/');
  await assert.rejects(F.resolve(a.backend, master, choice, split.heads), /interrotto/);
  a.failWrite = null;
  const again = await F.status(a.backend, master);
  assert.deepEqual([again.state, again.heads.length], ['diverged', 2]);
  assert.equal((await F.resolve(a.backend, master, choice, split.heads)).state, 'same');
});

test('una versione arrivata a metà non si carica né si pubblica; poi arriva', async () => {
  const {a, b, shared, master} = await pair();
  importNight(a, '20');
  await F.sync(a.backend, master);
  importNight(a, '21');
  await F.sync(a.backend, master);
  const complete = new Map(shared.files);
  // Manca la penultima versione: l'ultima cita un precedente che non c'è.
  const latest = shared.files.get('latest').toString(), revisions = [...shared.files.keys()].filter(p => p.startsWith('revisions/'));
  const middle = revisions.find(p => p !== 'revisions/' + latest && p !== 'revisions/' + b.data.base);
  shared.files.delete(middle);
  writeNote(b, 'in attesa');
  const waiting = await F.sync(b.backend, master);
  assert.deepEqual([waiting.state, waiting.published], ['waiting', false]);
  for (const [path, bytes] of complete) shared.files.set(path, bytes);
  // Manca un blocco dell'ultima versione: il caricamento si ferma e non cambia niente.
  b.data.changes = b.data.published;
  b.data.notes.pop();
  const before = JSON.stringify([b.data.catalog, b.data.base]);
  const block = [...complete.keys()].filter(p => p.startsWith('blocks/')).find(p => !b.data.sizes.has(p.slice(-64)));
  shared.files.delete(block);
  await assert.rejects(F.load(b.backend, master, latest), code('MISSING'));
  assert.equal(JSON.stringify([b.data.catalog, b.data.base]), before);
  shared.files.set(block, complete.get(block));
  await F.load(b.backend, master, latest);
  assert.deepEqual(nights(b), ['2026-12-19', '2026-12-20', '2026-12-21']);
});

test('una cartella tornata indietro si segnala, e solo su richiesta si ripubblica', async () => {
  const {a, shared, master} = await pair();
  const old = new Map(shared.files);
  importNight(a, '20');
  await F.sync(a.backend, master);
  shared.files = a.shared.files = old;
  writeNote(a, 'dopo');
  const behind = await F.sync(a.backend, master);
  assert.deepEqual([behind.state, behind.published, behind.blocked], ['behind', false, false]);
  const done = await F.republish(a.backend, master);
  assert.deepEqual([done.state, done.heads.length], ['same', 1]);
});

test('un file perso si elenca, a meno che sia stato tolto proprio allora', async () => {
  const keys = await S.createKeys(), shared = cloud(), a = mac(shared);
  shared.header = keys.header;
  importNight(a, '19');
  importNight(a, '20');
  a.data.files.delete(a.data.sources[0].sha256);
  a.backend.load = async (operation, path) => {
    const row = a.data.sources.find(r => r.operation === operation && r.path === path);
    if (!a.data.files.has(row.sha256)) throw Object.assign(Error('manca il file'), {code: 'MISSING'});
    return Uint8Array.from(a.data.files.get(row.sha256)).buffer;
  };
  const done = await F.sync(a.backend, keys.master);
  assert.deepEqual(done.missing.map(m => m.path), ['DATALOG/19/A.EDF']);
  writeNote(a, 'n');
  const load = a.backend.load;
  a.backend.load = async (...args) => { a.data.changes++; return load(...args); };
  await assert.rejects(F.sync(a.backend, keys.master), code('CONFLICT'));
});

test('una nota scritta mentre si pubblica resta da pubblicare', async () => {
  const {a, master} = await pair();
  writeNote(a, 'prima');
  const write = a.backend.folder.write;
  a.backend.folder.write = async (path, bytes) => {
    if (path === 'latest') writeNote(a, 'durante');
    return write(path, bytes);
  };
  assert.equal((await F.sync(a.backend, master)).dirty, true);
  a.backend.folder.write = write;
  assert.equal((await F.sync(a.backend, master)).published, true);
});

test('ciò che si scrive dopo aver visto le versioni finisce nella cartella prima della scelta', async () => {
  const {a, b, shared, master} = await pair();
  writeNote(a, 'solo A');
  writeNote(b, 'solo B');
  await F.sync(b.backend, master);
  const split = await F.sync(a.backend, master);
  writeNote(a, 'ultima');
  await F.resolve(a.backend, master, split.heads.find(h => h !== a.data.base), split.heads);
  assert.ok(!notes(a).includes('ultima'));
  const found = [];
  for (const path of shared.files.keys())
    if (path.startsWith('revisions/')) found.push(...(await F.describe(a.backend, master, path.slice(10))).notes.map(n => n.title));
  assert.ok(found.includes('ultima'));
});

// Rilievi della revisione indipendente.
const revisions = shared => [...shared.files.keys()].filter(p => p.startsWith('revisions/')).map(p => p.slice(10));
async function noteTitles(m, master, shared) {
  const found = [];
  for (const name of revisions(shared))
    try { found.push(...(await F.describe(m.backend, master, name)).notes.map(n => n.title)); } catch {}
  return found;
}

test('un caricamento non sostituisce modifiche non ancora pubblicate', async () => {
  const {a, b, master} = await pair();
  writeNote(a, 'di A2');
  await F.sync(a.backend, master);
  const head = (await F.status(b.backend, master)).heads[0];
  writeNote(b, 'appena scritta');
  await assert.rejects(F.load(b.backend, master, head), code('CONFLICT'));
  assert.deepEqual(notes(b), ['appena scritta', 'di A']);
});

test('se la versione di questo Mac sparisce, la scelta dell\'altra si ferma', async () => {
  const {a, b, shared, master} = await pair();
  writeNote(a, 'solo A');
  writeNote(b, 'solo B');
  await F.sync(b.backend, master);
  const split = await F.sync(a.backend, master);
  shared.files.delete('revisions/' + a.data.base);
  writeNote(a, 'ultima');
  await assert.rejects(F.resolve(a.backend, master, split.heads.find(h => h !== a.data.base), split.heads), code('CONFLICT'));
  assert.deepEqual(notes(a), ['di A', 'solo A', 'ultima']);
});

test('continuare da questo Mac non scavalca il lavoro dell\'altro: restano due versioni', async () => {
  const {a, b, shared, master} = await pair();
  writeNote(a, 'primo');
  await F.sync(a.backend, master);
  const middle = a.data.base;
  writeNote(a, 'secondo');
  await F.sync(a.backend, master);
  shared.files.delete('revisions/' + middle);
  assert.equal((await F.status(b.backend, master)).state, 'waiting');
  const done = await F.republish(b.backend, master);
  assert.deepEqual([done.state, done.heads.length], ['diverged', 2]);
  assert.ok(done.heads.includes(a.data.base));
});

test('un manifesto rovinato si può lasciare da parte, anche da un Mac senza dati', async () => {
  const {a, shared, master} = await pair();
  shared.files.set('revisions/' + 'e'.repeat(64), Buffer.from('rovinato'));
  writeNote(a, 'dopo');
  assert.equal((await F.sync(a.backend, master)).state, 'waiting');
  assert.equal((await F.republish(a.backend, master)).state, 'same');
  writeNote(a, 'ancora');
  assert.equal((await F.sync(a.backend, master)).published, true);
  const c = mac(shared);
  assert.equal((await F.status(c.backend, master)).state, 'waiting');
  const carried = await F.republish(c.backend, master);
  assert.deepEqual([carried.state, carried.published], ['remote', false]);
});

test('il confronto tra versioni vede orario di fine e allegati', async () => {
  const {a, master} = await pair();
  const before = await F.describe(a.backend, master, a.data.base);
  const photo = randomBytes(100);
  a.data.media.set(sha(photo), photo);
  a.data.notes[0] = {...a.data.notes[0], end: 9, media: [{name: 'f.png', type: 'image/png', size: photo.length, sha256: sha(photo)}]};
  a.data.changes++;
  await F.sync(a.backend, master);
  const [note] = (await F.describe(a.backend, master, a.data.base)).notes;
  assert.notDeepEqual(note, before.notes[0]);
  assert.deepEqual([note.end, note.media], [9, [sha(photo)]]);
});

test('un blocco mai letto non si dà per intero: alla pubblicazione dopo si ripara', async () => {
  const {a, shared, master} = await pair();
  const row = a.data.sources[0];
  const seal = await S.openSeal(shared.header, master);
  const name = await seal.name(S.BLOCK, a.data.files.get(row.sha256));
  const path = `blocks/${name.slice(0, 2)}/${name}`, good = shared.files.get(path).length;
  // C ha già l'originale, e nella cartella il suo blocco è troncato.
  const c = mac(shared);
  c.data.files.set(row.sha256, a.data.files.get(row.sha256));
  shared.files.set(path, shared.files.get(path).subarray(0, 10));
  await F.load(c.backend, master, a.data.base);
  writeNote(c, 'di C');
  await F.sync(c.backend, master);
  assert.equal(shared.files.get(path).length, good);
});

test('il collegamento aspetta la pubblicazione in corso', async () => {
  const {createArchive} = await import('../archive/archive.js');
  let held = false, during = null;
  Object.defineProperty(globalThis, 'navigator', {value: {locks: {request: async (name, run) => { held = true; try { return await run(); } finally { held = false; } }}}, configurable: true});
  const archive = createArchive({lock: 'x', folder: {connect: async () => { during = held; }}});
  await archive.folder.connect({});
  assert.equal(during, true);
});

test('scegliendo la propria, la versione non ancora arrivata resta da scegliere', async () => {
  const {a, b, shared, master} = await pair();
  writeNote(a, 'lavoro di A');
  const before = new Set(shared.files.keys());
  await F.sync(a.backend, master);
  const theirs = a.data.base, late = [...shared.files].filter(([p]) => p.startsWith('blocks/') && !before.has(p));
  for (const [path] of late) shared.files.delete(path);
  // Manifesto arrivato, blocchi no.
  await F.republish(b.backend, master);
  const mine = b.data.base;
  const done = await F.resolve(b.backend, master, mine, [mine]);
  assert.ok(done.heads.includes(theirs), 'la versione di A non è stata scavalcata');
  for (const [path, bytes] of late) shared.files.set(path, bytes);
  assert.deepEqual((await noteTitles(a, master, shared)).filter(t => t === 'lavoro di A').length > 0, true);
  assert.equal((await F.status(a.backend, master)).state, 'diverged');
});

test('con il solo manifesto rovinato un Mac nuovo aspetta, e non c\'è niente da ignorare due volte', async () => {
  const keys = await S.createKeys(), shared = cloud(), c = mac(shared);
  shared.header = keys.header;
  shared.files.set('revisions/' + 'e'.repeat(64), Buffer.from('rovinato'));
  const first = await F.status(c.backend, keys.master);
  assert.deepEqual([first.state, first.pending], ['waiting', 1]);
  const carried = await F.republish(c.backend, keys.master);
  assert.deepEqual([carried.state, carried.pending, carried.blocked], ['waiting', 0, true]);
});

test('una versione arrivata dopo che le versioni sono state mostrate resta da scegliere', async () => {
  const {a, b, shared, master} = await pair();
  writeNote(a, 'A1');
  await F.sync(a.backend, master);
  writeNote(b, 'B1');
  const split = await F.sync(b.backend, master);
  writeNote(a, 'A2 mai mostrata');
  await F.sync(a.backend, master);
  const unseen = a.data.base;
  const done = await F.resolve(b.backend, master, b.data.base, split.heads);
  assert.deepEqual([done.state, done.heads.includes(unseen)], ['diverged', true]);
  assert.equal((await F.status(a.backend, master)).state, 'diverged');
  assert.ok(notes(a).includes('A2 mai mostrata'));
});

test('se la propria versione nella cartella ha perso dei blocchi, si riscrive prima di sostituirla', async () => {
  const {a, b, shared, master} = await pair();
  const before = new Set(shared.files.keys());
  writeNote(a, 'solo A');
  await F.sync(a.backend, master);
  const lost = [...shared.files.keys()].filter(p => p.startsWith('blocks/') && !before.has(p));
  writeNote(b, 'solo B');
  const split = await F.sync(b.backend, master);
  for (const path of lost) shared.files.delete(path);
  await F.resolve(a.backend, master, b.data.base, split.heads);
  assert.deepEqual(notes(a), ['di A', 'solo B']);
  assert.ok((await noteTitles(a, master, shared)).includes('solo A'));
});
