// SPDX-License-Identifier: GPL-3.0-or-later
// Backup dalla pagina e ripristino su un altro dispositivo vuoto, anche passando da un tipo di archivio all'altro.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {tempDir} = require('../server-helpers.js');
const {BACKENDS, encode, look, seed} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const status = (page, text) => page.locator('#backup-status').filter({hasText: text}).waitFor({timeout: 15000}).catch(async e => { throw Error(`atteso ${text}, c'è: ${await page.locator('#backup').innerText()}`); });
const problem = (page, text) => page.locator('#backup-problems').filter({hasText: text}).waitFor({timeout: 30000});
const press = (page, name) => page.getByRole('button', {name, exact: true}).click();
const files = folder => fs.readdirSync(folder, {recursive: true}).filter(name => fs.statSync(path.join(folder, name)).isFile()).sort();

async function device(name) {
  const env = await BACKENDS[name](browser);
  env.name = name;
  env.errors = [];
  env.open = async () => {
    const page = await env.context.newPage();
    page.on('pageerror', error => env.errors.push(error.message));
    // La cartella scelta nel browser è una cartella privata della pagina, con le stesse operazioni.
    await page.addInitScript(() => {
      window.showDirectoryPicker = async () => (await navigator.storage.getDirectory()).getDirectoryHandle('disco', {create: true});
    });
    await page.goto(env.origin + '/app/');
    await page.locator('#folder:enabled').waitFor();
    return env.page = page;
  };
  if (name === 'portatile') fs.writeFileSync(env.pick, env.disk = fs.realpathSync(tempDir()));
  return env;
}
// Il contenuto del backup, copiato in una cartella vera.
async function exported(env) {
  const out = path.join(tempDir(), 'backup');
  if (env.disk) fs.cpSync(env.disk, out, {recursive: true});
  else for (const [name, data] of await env.page.evaluate(async () => {
    const found = [];
    const walk = async (folder, prefix) => {
      for await (const [name, handle] of folder.entries()) {
        if (handle.kind === 'directory') await walk(handle, prefix + name + '/');
        else found.push([prefix + name, btoa(Array.from(new Uint8Array(await (await handle.getFile()).arrayBuffer()), c => String.fromCharCode(c)).join(''))]);
      }
    };
    await walk(await showDirectoryPicker(), '');
    return found;
  })) {
    fs.mkdirSync(path.dirname(path.join(out, name)), {recursive: true});
    fs.writeFileSync(path.join(out, name), Buffer.from(data, 'base64'));
  }
  return out;
}
async function firstBackup(env) {
  const {page} = env;
  await press(page, 'Scegli dove salvare');
  const key = await page.locator('#backup-recovery').textContent();
  await page.locator('#backup-key').fill('non è una chiave');
  await press(page, 'Conferma');
  await problem(page, 'chiave');
  await page.locator('#backup-key').fill(key);
  await press(page, 'Conferma');
  await status(page, 'Servono al massimo');
  await press(page, 'Fai il backup');
  await status(page, 'Backup concluso');
  return key;
}
async function pickBackup(page, folder, key) {
  await page.locator('#backup-folder').setInputFiles(folder);
  await page.locator('#backup-key').fill(key);
  await press(page, 'Apri');
}
const opened = async env => {
  const page = await env.context.newPage();
  await page.goto(env.origin + env.blank);
  await page.evaluate(async module => { window.archive = await (await import(module)).openArchive(); }, env.module);
  return page;
};
const seen = async page => {
  const found = JSON.parse(await look(page));
  // La revisione avanza al ripristino.
  delete found.night.revision;
  return found;
};

for (const [from, to] of [['browser', 'portatile'], ['portatile', 'browser']]) test(`dal ${from} al ${to}: backup, secondo backup, ripristino con la sola chiave`, async () => {
  const a = await device(from), b = await device(to);
  try {
    const source = await seed(a), before = await seen(source);
    assert.ok(before.flow.segments.length && before.emg.segments.length && before.media.length);
    await a.open();
    const key = await firstBackup(a), once = files(await exported(a));

    // La seconda volta la chiave non serve e i blocchi restano quelli: solo una versione in più.
    await press(a.page, 'Scegli dove salvare');
    await status(a.page, 'Servono al massimo 0 MB');
    if (a.disk) await problem(a.page, 'stesso disco');
    await press(a.page, 'Fai il backup');
    await status(a.page, 'Backup concluso');
    const folder = await exported(a), twice = files(folder);
    assert.equal(twice.length, once.length + 1);
    for (const name of twice) {
      assert.match(name, /^(archive\.json|latest|revisions\/[0-9a-f]{64}|blocks\/[0-9a-f]{2}\/[0-9a-f]{64})$/);
      const bytes = fs.readFileSync(path.join(folder, name));
      for (const leak of ['2026-12', 'Sintetico', 'DATALOG', 'STR.EDF']) assert.ok(!bytes.includes(leak), `${name}: ${leak}`);
    }

    const page = await b.open();
    await status(page, 'Spazio libero');
    await page.locator('#backup-folder').setInputFiles(tempDirWith('altro.txt'));
    await problem(page, 'archive.json');
    await pickBackup(page, folder, key.replace(/^./, c => c === '0' ? '1' : '0'));
    await problem(page, 'chiave');
    await page.locator('#backup-key').fill(key);
    await press(page, 'Apri');
    await status(page, /1 notti, 1 note\. Servono .* sono liberi/);
    assert.equal(await page.locator('#backup-version option').count(), 2);
    await press(page, 'Ripristina');
    await status(page, 'Backup ripristinato');
    assert.equal(await page.locator('#nights tbody tr').count(), 1);
    assert.deepEqual(await seen(await opened(b)), before);
    // Con i dati dentro si può solo fare un backup, e quello di partenza è dello stesso archivio.
    assert.equal(await page.locator('#backup-folder').count(), 0);
    assert.equal(await page.evaluate(async () => (await (await import('/archive/open.js')).openArchive()).backup.info().then(i => i.header.id)), JSON.parse(fs.readFileSync(path.join(folder, 'archive.json'))).id);
    // Il ripristino vale anche dopo la riapertura.
    await b.open();
    assert.equal(await b.page.locator('#nights tbody tr').count(), 1);
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});
function tempDirWith(name) {
  const dir = path.join(tempDir(), 'scelta');
  fs.mkdirSync(dir);
  fs.writeFileSync(path.join(dir, name), 'x');
  return dir;
}

for (const name of Object.keys(BACKENDS)) test(`${name}: annullare, spazio finito o file mancante lasciano l'archivio vuoto, poi si riprova`, async () => {
  const a = await device('portatile'), b = await device(name);
  try {
    await seed(a);
    await a.open();
    const key = await firstBackup(a), folder = await exported(a);
    const page = await b.open();
    const empty = () => page.evaluate(async () => {
      const archive = await (await import('/archive/open.js')).openArchive();
      return [await archive.getRevision(), (await archive.listNights()).length, (await archive.getExcluded()).length];
    });

    // Il blocco più grande manca: la versione non si può scegliere.
    const [largest] = files(folder).filter(n => n.startsWith('blocks/')).sort((x, y) => fs.statSync(path.join(folder, y)).size - fs.statSync(path.join(folder, x)).size);
    const bytes = fs.readFileSync(path.join(folder, largest));
    fs.rmSync(path.join(folder, largest));
    await pickBackup(page, folder, key);
    await problem(page, 'mancano dei file');
    assert.equal(await page.getByRole('button', {name: 'Ripristina', exact: true}).isDisabled(), true);
    await press(page, 'Annulla');
    // C'è ma è alterato: ci si ferma prima di concludere.
    const bad = Buffer.from(bytes);
    bad[50] ^= 1;
    fs.writeFileSync(path.join(folder, largest), bad);
    // La chiave ora c'è già.
    await page.locator('#backup-folder').setInputFiles(folder);
    await status(page, 'sono liberi');
    await press(page, 'Ripristina');
    await status(page, 'alterato');
    assert.deepEqual(await empty(), [0, 0, 0]);
    fs.writeFileSync(path.join(folder, largest), bytes);

    // Annullato al primo avanzamento: il messaggio parte prima ancora di vedere il pulsante.
    await page.evaluate(() => {
      const post = Worker.prototype.postMessage;
      Worker.prototype.postMessage = function (message, ...rest) {
        post.call(this, message, ...rest);
        if (message.action === 'restoreBackup') { Worker.prototype.postMessage = post; this.postMessage({cancel: true}); }
      };
    });
    await page.locator('#backup-folder').setInputFiles(folder);
    await status(page, 'sono liberi');
    await press(page, 'Ripristina');
    await status(page, 'Annullato');
    assert.deepEqual(await empty(), [0, 0, 0]);
    if (b.server) for (const place of ['sources', 'media']) assert.deepEqual(fs.readdirSync(path.join(b.server.dir, place)), []);

    await page.locator('#backup-folder').setInputFiles(folder);
    await status(page, 'sono liberi');
    await press(page, 'Ripristina');
    await status(page, 'Backup ripristinato');
    const [revision, ...counts] = await empty();
    assert.ok(revision > 0);
    assert.deepEqual(counts, [1, 1]);
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});

test('browser: con la quota esaurita a qualunque passo il ripristino non lascia niente', async () => {
  const a = await device('portatile'), b = await device('browser');
  try {
    await seed(a);
    await a.open();
    const key = await firstBackup(a), folder = await exported(a), page = await opened(b);
    const input = await page.evaluateHandle(() => { const i = document.createElement('input'); i.type = 'file'; i.webkitdirectory = true; document.body.append(i); return i; });
    await input.setInputFiles(folder);
    const outcomes = await page.evaluate(async ([input, key]) => {
      const {fileSource} = await import('/archive/backup.js'), {unlock} = await import('/archive/seal.js'), {backup} = archive;
      const source = fileSource([...input.files].map(file => ({path: file.webkitRelativePath, file})));
      const master = await unlock(JSON.parse(new TextDecoder().decode(await source.read('archive.json'))), key);
      const [{name}] = (await backup.versions(source, master)).versions, put = IDBObjectStore.prototype.put, found = [];
      const left = async () => {
        const db = await new Promise(r => { const q = indexedDB.open('sleep-guardian'); q.onsuccess = () => r(q.result); });
        const counts = await Promise.all([...db.objectStoreNames].map(s => new Promise(r => { const q = db.transaction(s).objectStore(s).count(); q.onsuccess = () => r(q.result); })));
        db.close();
        return counts.reduce((x, y) => x + y);
      };
      const {estimate} = navigator.storage;
      navigator.storage.estimate = async () => ({quota: 1000, usage: 0});
      found.push(['inizio', await backup.restoreBackup(source, master, name).then(() => 'fatto', e => e.code), await left()]);
      navigator.storage.estimate = estimate;
      for (const store of ['sources', 'media', 'catalog', 'annotations', 'excluded']) {
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === store) throw new DOMException('pieno', 'QuotaExceededError');
          return put.apply(this, args);
        };
        found.push([store, await backup.restoreBackup(source, master, name).then(() => 'fatto', e => e.code), await left()]);
      }
      IDBObjectStore.prototype.put = put;
      await backup.restoreBackup(source, master, name);
      found.push(['di nuovo', await backup.restoreBackup(source, master, name).then(() => 'fatto', e => e.code), (await archive.listNights()).length]);
      return found;
    }, [input, key]);
    assert.deepEqual(outcomes, [...['inizio', 'sources', 'media', 'catalog', 'annotations', 'excluded'].map(s => [s, 'NO_SPACE', 0]), ['di nuovo', 'NOT_EMPTY', 1]]);
  } finally { await a.close(); await b.close(); }
});

test('browser: un ripristino lasciato a metà non si vede e si pulisce da sé', async () => {
  const b = await device('browser');
  try {
    const page = await opened(b);
    await page.evaluate(async () => {
      const db = await new Promise(r => { const q = indexedDB.open('sleep-guardian'); q.onsuccess = () => r(q.result); });
      const tx = db.transaction(['meta', 'sources', 'media'], 'readwrite');
      tx.objectStore('meta').put({id: 'pending', operation: 'x', restore: true});
      tx.objectStore('sources').put({operation: 'vecchia', path: 'P0/0000002A.001', name: '0000002A.001', keys: [], blob: new Blob(['x'])});
      tx.objectStore('media').put({sha256: 'y', blob: new Blob(['x'])});
      await new Promise(r => { tx.oncomplete = r; });
      db.close();
    });
    // Un import non scambia quei resti per l'archivio di un altro apparecchio, e li toglie.
    const saved = await page.evaluate(async sd => (await archive.importSources(sd.map(f => ({path: f.path, file: new File([Uint8Array.from(atob(f.data), c => c.charCodeAt(0))], f.path.split('/').at(-1))})))).saved,
      encode(sampleNight().filter(f => f.path.endsWith('.edf'))));
    assert.ok(saved > 0);
    assert.equal((await b.dump(page)).sources.length, saved);
  } finally { await b.close(); }
});

test('la destinazione con un altro archivio o file estranei è rifiutata; la cartella sincronizzata usa la stessa chiave', async () => {
  const a = await device('portatile');
  try {
    await seed(a);
    const page = await a.open();
    for (const [name, text, message] of [['foto.txt', 'x', 'non è vuota'], ['archive.json', '{"id":"altro"}', 'altro archivio']]) {
      const other = tempDir();
      fs.writeFileSync(path.join(other, name), text);
      fs.writeFileSync(a.pick, other);
      await press(page, 'Scegli dove salvare');
      await problem(page, message);
      assert.deepEqual(files(other), [name]);
    }
    fs.writeFileSync(a.pick, a.disk);
    await firstBackup(a);
    const synced = fs.realpathSync(tempDir());
    fs.writeFileSync(a.pick, synced);
    await press(page, 'Scegli la cartella');
    await page.locator('#sync-status').filter({hasText: 'Pubblicato nella cartella'}).waitFor({timeout: 30000});
    assert.equal(fs.readFileSync(path.join(synced, 'archive.json'), 'utf8'), fs.readFileSync(path.join(a.disk, 'archive.json'), 'utf8'));
    // E la cartella sincronizzata non è un posto per il backup.
    await press(page, 'Scegli dove salvare');
    await problem(page, 'cartella sincronizzata');
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
});

test('un\'altra scheda che sceglie un altro posto non sposta il backup pronto', async () => {
  const a = await device('portatile');
  try {
    await seed(a);
    const page = await a.open();
    await firstBackup(a);
    const before = files(a.disk);
    await press(page, 'Scegli dove salvare');
    await status(page, 'Servono al massimo');
    const other = tempDirWith('tesi.txt');
    fs.writeFileSync(a.pick, other);
    const second = await a.open();
    await press(second, 'Scegli dove salvare');
    await problem(second, 'non è vuota');
    await press(page, 'Fai il backup');
    await status(page, 'destinazione del backup è cambiata');
    assert.deepEqual([files(other), files(a.disk)], [['tesi.txt'], before]);
    assert.deepEqual(a.errors, []);
  } finally { await a.close(); }
});

test('poco spazio avvisa ma lascia provare, si chiede di conservare i dati, e un server fermo si dice', async () => {
  const a = await device('portatile'), b = await device('browser');
  try {
    await seed(a);
    await a.open();
    const key = await firstBackup(a), folder = await exported(a), page = await b.open();
    await page.evaluate(() => {
      const {estimate} = navigator.storage;
      window.real = () => { navigator.storage.estimate = estimate; };
      navigator.storage.estimate = async () => ({quota: 1000, usage: 0});
      navigator.storage.persist = async () => { window.asked = true; return false; };
    });
    await pickBackup(page, folder, key);
    await problem(page, 'potrebbe non bastare');
    await page.evaluate(() => window.real());
    await press(page, 'Ripristina');
    await status(page, 'Backup ripristinato. Il browser non garantisce');
    assert.equal(await page.evaluate(() => window.asked), true);

    await press(a.page, 'Scegli dove salvare');
    await status(a.page, 'Servono al massimo');
    await a.server.stop('SIGKILL');
    await press(a.page, 'Fai il backup');
    await status(a.page, 'non risponde');
    await a.page.getByRole('button', {name: 'Riprova', exact: true}).waitFor();
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});

test('browser: di due copie dello stesso file, una persa, quella buona si ripristina', async () => {
  const b = await device('browser');
  try {
    const page = await opened(b);
    const found = await page.evaluate(async () => {
      const {createKeys} = await import('/archive/seal.js'), {publish} = await import('/archive/published.js'), {openArchive} = await import('/archive/browser.js');
      const bytes = new TextEncoder().encode('originale'), hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('');
      const row = {operation: 'op', name: 'A.EDF', size: bytes.length, sha256: hash, reader: 'r', imported: 1, revision: 1, keys: []};
      const none = async () => [], stored = new Map(), keys = await createKeys();
      const target = {read: async p => stored.get(p) ?? null, write: async (p, d) => { stored.set(p, d); }};
      const name = await publish({state: async () => ({revision: 1, device: '', serial: ''}), catalog: async () => [{key: '2026-12-20', usage: 1, intervals: [], channels: {}}],
        sources: async () => [{...row, path: 'PERSO.EDF'}, {...row, path: 'SANO.EDF'}], glasgow: none, polar: none, excluded: none, annotations: none,
        load: async (operation, path) => { if (path === 'PERSO.EDF') throw Error('perso'); return bytes.buffer; }}, keys, target);
      await (await openArchive()).backup.restoreBackup({...target, list: async () => [...stored.keys()]}, keys.master, name);
      const db = await new Promise(r => { const q = indexedDB.open('sleep-guardian'); q.onsuccess = () => r(q.result); });
      const rows = await new Promise(r => { const q = db.transaction('sources').objectStore('sources').getAll(); q.onsuccess = () => r(q.result); });
      return Promise.all(rows.map(async s => [s.path, s.blob ? await s.blob.text() : null]));
    });
    assert.deepEqual(found, [['PERSO.EDF', null], ['SANO.EDF', 'originale']]);
  } finally { await b.close(); }
});
