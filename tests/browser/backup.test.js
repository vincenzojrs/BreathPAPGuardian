// SPDX-License-Identifier: GPL-3.0-or-later
// Backup e ripristino nei due archivi e dalla pagina, con dati sintetici.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {startServer, tempDir, PICKER} = require('../server-helpers.js');
const {newContext, encode, ORIGIN, BACKENDS} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {writeRegular} = require('../synthetic/sensor.js');
const {markers} = require('../synthetic/media.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const T0 = Date.UTC(2026, 11, 20, 22), NIGHT = '2026-12-20', OLDER = '2026-12-19';
const synthetic = () => {
  const photo = markers()[0].media[0];
  return {
    sd: encode(sampleNight().filter(f => f.path.endsWith('.edf'))),
    band: encode(writePolar({night: 0, start: T0 - 3600000, fragments: 2, fragmentSeconds: 60, timeZone: 'Europe/Rome'})),
    emg: encode(writeRegular({start: T0 - 3600000, seconds: 30})),
    photo: {name: photo.name, type: photo.type, data: photo.data.toString('base64')},
  };
};

// Importa la notte campione con fascia, sensore, nota con allegato e una notte esclusa.
const seed = page => page.evaluate(async ([data, NIGHT, OLDER, T0]) => {
  const a = window.archive;
  const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
  const file = f => new File([bytes(f.data)], f.path.split('/').at(-1));
  await a.importSources(data.sd.map(f => ({path: f.path, file: file(f)})));
  await a.importPolar(data.band.map(file), {zone: 'Europe/Rome', night: NIGHT});
  await a.importSensor(data.emg.map(file), {night: NIGHT});
  await a.analyzeGlasgow(() => {});
  await a.saveAnnotation({id: crypto.randomUUID(), night: NIGHT, start: T0 + 60000, end: T0 + 90000, title: 'Sintetico', text: 'Nota.',
    media: [new File([bytes(data.photo.data)], data.photo.name, {type: data.photo.type})]}, 0);
  await a.excludeNight(OLDER);
}, [synthetic(), NIGHT, OLDER, T0]);

// Ciò che si vede dell'archivio in window.archive.
const look = page => page.evaluate(async ([T0, N]) => {
  const a = window.archive, [note] = await a.getAnnotations(N);
  const window_ = label => a.getSignalWindow(N, label, T0, T0 + 20000, 100000);
  return JSON.stringify({
    nights: await a.listNights(), trend: await a.getTrend({}, ['usage', 'apnea', 'mean:Press.2s', 'polar:hr']),
    night: {...await a.getNight(N), revision: 0}, settings: await a.getSettings(N), glasgow: await a.getGlasgow(),
    flow: await window_('Flow.40ms'), ecg: await window_('polar:ecg'), emg: await window_('sensor:mV:EMG massetere'),
    excluded: await a.getExcluded(), note,
    media: Array.from(new Uint8Array(await (await a.loadMedia(note.media[0])).arrayBuffer())),
  });
}, [T0, NIGHT]);

async function open(env) {
  const page = await env.context.newPage();
  await page.goto(env.origin + env.blank);
  await page.evaluate(async module => {
    window.M = {...await import('/archive/seal.js'), ...await import('/archive/backup.js')};
    window.archive = await (await import(module)).openArchive();
  }, env.module);
  return page;
}

// Il backup dell'archivio aperto, come ZIP in base64, con la sua chiave.
const pack = page => page.evaluate(async () => {
  const keys = await M.createKeys(), parts = [];
  await window.archive.backup.create(keys, bytes => { parts.push(new Uint8Array(bytes).slice()); }, {});
  const all = new Uint8Array(await new Blob(parts).arrayBuffer());
  return {recovery: keys.recovery, zip: btoa(Array.from(all, c => String.fromCharCode(c)).join(''))};
});

// Prepara in pagina il ripristino: window.restore(opzioni) torna il codice di errore oppure 'fatto'.
const prepare = (page, {zip, recovery}) => page.evaluate(async ([zip, recovery]) => {
  const file = new File([Uint8Array.from(atob(zip), c => c.charCodeAt(0))], 'b.zip');
  const source = await M.openSource([{path: 'b.zip', file}]);
  const header = JSON.parse(new TextDecoder().decode(await source.read('archive.json')));
  window.header = header;
  window.source = source;
  window.recovery = recovery;
  window.restore = async ({key = recovery, damage, abort, meanwhile} = {}) => {
    try {
      const master = await M.unlock(header, key), [version] = await window.archive.backup.versions(master, source);
      const stop = new AbortController();
      let from = source;
      // Il primo blocco di un originale: le tabelle si leggono, il file no.
      if (damage) {
        const published = await (await import('/archive/published.js')).publishedBackend(source, master, version.name);
        const [chunk] = (await published.table('sources'))[0].chunks, path = `blocks/${chunk.slice(0, 2)}/${chunk}`;
        from = {
          names: source.names,
          has: found => !(damage === 'missing' && found === path) && source.has(found),
          async read(found) {
            const bytes = await source.read(found);
            if (damage === 'altered' && found === path) bytes[bytes.length - 1] ^= 1;
            return bytes;
          },
        };
      }
      await window.archive.backup.restore(header, master, from, version.name, {signal: stop.signal, async onProgress() {
        if (abort) stop.abort();
        // Dati comparsi dopo il primo controllo: solo la transazione finale può accorgersene.
        if (meanwhile) await new Promise(resolve => {
          const request = indexedDB.open('sleep-guardian');
          request.onsuccess = () => {
            const tx = request.result.transaction('meta', 'readwrite');
            tx.objectStore('meta').put({id: 'archive', revision: 1, serial: '', device: ''});
            tx.oncomplete = () => { request.result.close(); resolve(); };
          };
        });
      }});
      return 'fatto';
    } catch (e) { return typeof e.code === 'string' ? e.code : `${e.name}: ${e.message}`; }
  };
}, [zip, recovery]);
const restore = (page, options) => page.evaluate(options => window.restore(options), options);
const empty = async page => assert.deepEqual(await page.evaluate(async () => [await window.archive.getRevision(), (await window.archive.listNights()).length]), [0, 0]);
const stored = page => page.evaluate(async () => {
  if (!(await indexedDB.databases()).some(d => d.name === 'sleep-guardian')) return 0;
  const db = await new Promise(resolve => { const r = indexedDB.open('sleep-guardian'); r.onsuccess = () => resolve(r.result); });
  const count = store => new Promise(resolve => { const r = db.transaction(store).objectStore(store).count(); r.onsuccess = () => resolve(r.result); });
  const found = await count('media') + await count('sources');
  db.close();
  return found;
});

for (const name of Object.keys(BACKENDS)) {
  test(`${name}: il ripristino ritrova ciò che c'era, e non tocca un archivio con dati`, async () => {
    const from = await BACKENDS[name](browser), to = await BACKENDS[name](browser);
    try {
      const first = await open(from);
      await seed(first);
      const seen = await look(first), backup = await pack(first);
      await prepare(first, backup);
      assert.equal(await restore(first), 'NOT_EMPTY');
      assert.equal(await look(first), seen);
      const second = await open(to);
      await prepare(second, backup);
      assert.equal(await restore(second), 'fatto');
      assert.deepEqual(JSON.parse(await look(second)), JSON.parse(seen));
      // La chiave dell'archivio resta: il backup dopo usa la stessa.
      assert.deepEqual(await second.evaluate(async () => [await window.archive.backup.header(), window.header].map(h => h && h.id + h.key)),
        await second.evaluate(() => [window.header, window.header].map(h => h.id + h.key)));
    } finally { await from.close(); await to.close(); }
  });

  test(`${name}: file mancante o alterato, chiave errata o annullamento lasciano l'archivio vuoto`, async () => {
    const from = await BACKENDS[name](browser), to = await BACKENDS[name](browser);
    try {
      const first = await open(from);
      await seed(first);
      const second = await open(to);
      await prepare(second, await pack(first));
      for (const [options, code] of [[{damage: 'missing'}, 'MISSING'], [{damage: 'altered'}, 'DAMAGED'],
        [{key: 'non è una chiave'}, 'BAD_KEY'], [{abort: true}, 'AbortError']]) {
        assert.equal((await restore(second, options)).split(':')[0], code);
        await empty(second);
      }
      if (name === 'browser') assert.equal(await stored(second), 0);
      else assert.deepEqual(fs.readdirSync(path.join(to.server.dir, 'media')), []);
      assert.equal(await restore(second), 'fatto');
    } finally { await from.close(); await to.close(); }
  });
}

test('dati comparsi durante il ripristino: la transazione finale rifiuta', async () => {
  const from = await BACKENDS.browser(browser), to = await BACKENDS.browser(browser);
  try {
    const first = await open(from);
    await seed(first);
    const second = await open(to);
    await prepare(second, await pack(first));
    assert.equal(await restore(second, {meanwhile: true}), 'NOT_EMPTY');
    assert.deepEqual([await second.evaluate(async () => (await window.archive.listNights()).length), await stored(second)], [0, 0]);
  } finally { await from.close(); await to.close(); }
});

test('quota esaurita durante la copia o nella transazione finale: archivio vuoto', async () => {
  const from = await BACKENDS.browser(browser), to = await BACKENDS.browser(browser);
  try {
    const first = await open(from);
    await seed(first);
    const second = await open(to);
    await prepare(second, await pack(first));
    await second.evaluate(() => { window.estimate = navigator.storage.estimate.bind(navigator.storage); navigator.storage.estimate = async () => ({quota: 1000, usage: 0}); });
    assert.equal(await restore(second), 'NO_SPACE');
    await second.evaluate(() => { navigator.storage.estimate = window.estimate; window.put = IDBObjectStore.prototype.put; });
    for (const full of ['media', 'sources', 'catalog']) {
      await second.evaluate(full => {
        IDBObjectStore.prototype.put = function (...args) {
          if (this.name === full) throw new DOMException('pieno', 'QuotaExceededError');
          return window.put.apply(this, args);
        };
      }, full);
      assert.equal(await restore(second), 'NO_SPACE', full);
      await second.evaluate(() => { IDBObjectStore.prototype.put = window.put; });
      await empty(second);
      assert.equal(await stored(second), 0, full);
    }
    assert.equal(await restore(second), 'fatto');
  } finally { await from.close(); await to.close(); }
});

// ---- Dalla pagina ----

async function mac({wrapper = PICKER} = {}) {
  const pick = path.join(tempDir(), 'scelta');
  fs.writeFileSync(pick, '');
  const server = await startServer({wrapper, env: {SG_PICK: pick}});
  const context = await browser.newContext(), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const reload = async () => {
    await page.goto(server.origin + '/app/');
    await page.locator('#folder:enabled').waitFor();
    await page.evaluate(async () => { window.archive = await (await import('/archive/open.js')).openArchive(); });
  };
  await reload();
  const choose = () => { const folder = fs.realpathSync(tempDir()); fs.writeFileSync(pick, folder); return folder; };
  return {pick, choose, server, page, errors, reload, close: async () => { await context.close(); await server.stop(); }};
}
// Il solo archivio del browser: nessun server.
async function web() {
  const context = await newContext(browser), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  await page.goto(ORIGIN + '/app/');
  await page.locator('#folder:enabled').waitFor();
  await page.evaluate(async () => { window.archive = await (await import('/archive/open.js')).openArchive(); });
  return {page, errors, close: () => context.close()};
}

const press = (m, name) => m.page.getByRole('button', {name, exact: true}).click();
const says = (m, id, text) => m.page.locator(id).filter({hasText: text}).waitFor({timeout: 60000});
const files = folder => fs.readdirSync(folder, {recursive: true}).filter(name => fs.statSync(path.join(folder, name)).isFile()).sort();

// Crea la chiave mostrata nel riquadro e la riscrive.
async function confirmKey(m) {
  const key = await m.page.locator('#backup-recovery').textContent();
  await m.page.locator('#backup-key').fill(key);
  await press(m, 'Conferma');
  return key;
}
// Sceglie cosa ripristinare, scrive la chiave e ripristina la versione in posizione at.
async function bring(m, selector, what, key, at = 0) {
  await m.page.locator(selector).setInputFiles(what);
  await m.page.locator('#backup-key').fill(key);
  await press(m, 'Apri');
  await says(m, '#backup-status', 'Scegli la versione');
  const items = m.page.locator('#backup-versions li');
  assert.match(await items.nth(at).textContent(), /Spazio richiesto.*Libero/);
  const count = await items.count();
  await items.nth(at).getByRole('button').click();
  await says(m, '#status', 'Archivio ripristinato.');
  return count;
}

test('dal Mac in una cartella e nella cartella sincronizzata con la stessa chiave, poi su un Mac vuoto', async () => {
  const a = await mac(), b = await mac(), c = await mac();
  try {
    await seed(a.page);
    await a.reload();
    const seen = await look(a.page), target = a.choose();
    await press(a, 'Crea backup');
    await says(a, '#backup-status', /Spazio richiesto: al massimo .* Libero:/);
    await press(a, 'Avvia il backup');
    const key = await confirmKey(a);
    await says(a, '#backup-status', 'Backup completato: 1 notte');
    for (const name of files(target)) {
      assert.match(name, /^(archive\.json|latest|revisions\/[0-9a-f]{64}|blocks\/[0-9a-f]{2}\/[0-9a-f]{64})$/);
      const bytes = fs.readFileSync(path.join(target, name));
      for (const leak of ['SQLite', '2026-12', 'Sintetico', 'Nota.', 'DATALOG', 'STR.EDF', markers()[0].media[0].name])
        assert.ok(!bytes.includes(leak), `${name}: ${leak}`);
    }

    // La cartella sincronizzata collegata dopo usa la stessa chiave: non ne mostra una nuova.
    const synced = a.choose();
    await press(a, 'Scegli la cartella');
    await says(a, '#sync-status', 'Pubblicato nella cartella');
    assert.equal(await a.page.locator('#sync-recovery').count(), 0);

    await bring(b, '#backup-folder', target, key);
    assert.deepEqual(JSON.parse(await look(b.page)), JSON.parse(seen));
    await says(b, '#sync-status', 'Nessuna cartella collegata');

    // Ricollegata la cartella sincronizzata: le due versioni restano, nessuna sovrascrive l'altra.
    fs.writeFileSync(b.pick, synced);
    await press(b, 'Scegli la cartella');
    await says(b, '#sync-status', 'modificate in parallelo');
    assert.equal(await b.page.locator('#sync-versions li').count(), 2);

    // Dalla cartella sincronizzata si recupera anche la versione che non è l'ultima.
    assert.equal(await bring(c, '#backup-folder', synced, key, 1), 2);
    assert.deepEqual(JSON.parse(await look(c.page)).nights, JSON.parse(seen).nights);
    assert.deepEqual([...a.errors, ...b.errors, ...c.errors], []);
  } finally { await a.close(); await b.close(); await c.close(); }
});

test('dal browser in un file ZIP, che si ripristina nel browser e sul Mac; una cartella anche nel browser', async () => {
  const first = await web(), second = await web(), third = await web(), onMac = await mac();
  try {
    await seed(first.page);
    await first.page.reload();
    await first.page.locator('#folder:enabled').waitFor();
    await first.page.evaluate(async () => { window.archive = await (await import('/archive/open.js')).openArchive(); });
    const seen = await look(first.page);
    await press(first, 'Crea backup');
    await says(first, '#backup-status', /Spazio richiesto: al massimo .* Libero:/);
    await press(first, 'Avvia il backup');
    const download = first.page.waitForEvent('download');
    const key = await confirmKey(first);
    const file = path.join(tempDir(), 'backup.zip');
    await (await download).saveAs(file);
    await says(first, '#backup-status', 'Backup completato');

    await bring(second, '#backup-zip', file, key);
    assert.deepEqual(JSON.parse(await look(second.page)), JSON.parse(seen));
    await bring(onMac, '#backup-zip', file, key);
    assert.deepEqual(JSON.parse(await look(onMac.page)), JSON.parse(seen));

    // La cartella scritta dal Mac si ripristina nel solo browser.
    const target = onMac.choose();
    await press(onMac, 'Crea backup');
    await press(onMac, 'Avvia il backup');
    await says(onMac, '#backup-status', 'Backup completato');
    await bring(third, '#backup-folder', target, key);
    assert.deepEqual(JSON.parse(await look(third.page)), JSON.parse(seen));
    assert.deepEqual([...first.errors, ...second.errors, ...third.errors, ...onMac.errors], []);
  } finally { await first.close(); await second.close(); await third.close(); await onMac.close(); }
});

test('"Annulla" ferma il backup e il ripristino senza lasciare niente a metà', async () => {
  // Ogni file scritto dal server costa un po', così c'è il tempo di annullare.
  const slow = PICKER + '\nimport os,time\n_sync=os.fsync\nos.fsync=lambda fd:(time.sleep(0.4),_sync(fd))[1]';
  const a = await mac({wrapper: slow}), b = await mac({wrapper: slow});
  try {
    await seed(a.page);
    await a.reload();
    const target = a.choose();
    await press(a, 'Crea backup');
    await press(a, 'Avvia il backup');
    const key = await confirmKey(a);
    await says(a, '#backup-status', 'File');
    await press(a, 'Annulla');
    await says(a, '#backup-status', 'Annullato');
    assert.ok(!files(target).includes('latest'));
    await press(a, 'Chiudi');
    await press(a, 'Crea backup');
    await press(a, 'Avvia il backup');
    await says(a, '#backup-status', 'Backup completato');

    await b.page.locator('#backup-folder').setInputFiles(target);
    await b.page.locator('#backup-key').fill(key);
    await press(b, 'Apri');
    await b.page.getByRole('button', {name: 'Ripristina questa versione'}).click();
    await says(b, '#backup-status', 'File');
    await press(b, 'Annulla');
    await says(b, '#backup-status', 'Annullato');
    await empty(b.page);
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});

test('se il browser nega il file privato la pagina parte lo stesso', async () => {
  const context = await newContext(browser);
  const deny = "navigator.storage.getDirectory = () => Promise.reject(new DOMException('negato', 'UnknownError'));\n";
  await context.addInitScript(deny);
  await context.route(ORIGIN + '/app/backup-worker.js', route => route.fulfill({contentType: 'text/javascript',
    body: "import './deny.js';\n" + fs.readFileSync(path.join(__dirname, '../../app/backup-worker.js'), 'utf8')}));
  await context.route(ORIGIN + '/app/deny.js', route => route.fulfill({contentType: 'text/javascript', body: deny}));
  try {
    const page = await context.newPage();
    await page.goto(ORIGIN + '/app/');
    await page.locator('#folder:enabled').waitFor({timeout: 10000});
    await page.locator('#backup-zip').waitFor({timeout: 10000});
    await page.evaluate(async () => { window.archive = await (await import('/archive/open.js')).openArchive(); });
    await seed(page);
    await page.reload();
    await page.getByRole('button', {name: 'Crea backup'}).click();
    await page.getByRole('button', {name: 'Avvia il backup'}).click();
    const key = await page.locator('#backup-recovery').textContent();
    await page.locator('#backup-key').fill(key);
    await page.getByRole('button', {name: 'Conferma'}).click();
    await page.locator('#backup-status').filter({hasText: 'finestra privata'}).waitFor({timeout: 20000});
  } finally { await context.close(); }
});

test('una cartella scelta da un\'altra scheda non prende il posto di quella mostrata', async () => {
  const a = await mac();
  try {
    await seed(a.page);
    await a.reload();
    const first = a.choose();
    await press(a, 'Crea backup');
    await says(a, '#backup-status', 'Spazio richiesto');
    const second = a.choose();
    await a.page.evaluate(async () => { await window.archive.backup.choose(); });
    await press(a, 'Avvia il backup');
    await confirmKey(a);
    await says(a, '#backup-status', 'cambiata');
    assert.deepEqual([files(first), files(second)], [[], []]);
  } finally { await a.close(); }
});

test('per lo ZIP conta lo spazio del browser, non quello del server', async () => {
  const a = await mac({wrapper: 'import shutil\nshutil.which=lambda *a,**k:None'});
  try {
    await seed(a.page);
    await a.page.addInitScript(() => { navigator.storage.estimate = async () => ({quota: 1000, usage: 0}); });
    await a.reload();
    await press(a, 'Crea backup');
    await says(a, '#backup-status', 'Libero: 1 MB');
  } finally { await a.close(); }
});

test('nel browser il ripristino conta due volte gli originali e si ferma prima di copiare', async () => {
  const from = await BACKENDS.browser(browser), to = await BACKENDS.browser(browser);
  try {
    const first = await open(from);
    await seed(first);
    const originals = await first.evaluate(async () => { const found = await (await import('/archive/browser.js')).openArchive(); return (await found.backup.estimate()); });
    const second = await open(to);
    await prepare(second, await pack(first));
    await second.evaluate(async () => {
      const [version] = await window.archive.backup.versions(await M.unlock(window.header, window.recovery), window.source);
      navigator.storage.estimate = async () => ({quota: version.size + version.originals / 2, usage: 0});
      window.puts = 0;
      const put = IDBObjectStore.prototype.put;
      IDBObjectStore.prototype.put = function (...args) { if (this.name !== 'meta') window.puts++; return put.apply(this, args); };
    });
    assert.ok(originals);
    assert.equal(await restore(second), 'NO_SPACE');
    assert.equal(await second.evaluate(() => window.puts), 0);
  } finally { await from.close(); await to.close(); }
});

test('una seconda scheda non cancella lo ZIP pronto da scaricare', async () => {
  const a = await web();
  try {
    await seed(a.page);
    await a.page.reload();
    await a.page.locator('#folder:enabled').waitFor();
    await press(a, 'Crea backup');
    await press(a, 'Avvia il backup');
    await confirmKey(a);
    await says(a, '#backup-status', 'Backup completato');
    const other = await a.page.context().newPage();
    await other.goto(ORIGIN + '/app/');
    await other.locator('#folder:enabled').waitFor();
    const size = () => a.page.evaluate(async () => (await (await fetch(document.querySelector('#backup-actions a').href)).blob()).size);
    assert.ok(await size() > 0);
    // Né lo riscrive: lo dice, e il primo resta scaricabile. Chiuso quello, si può.
    const b = {page: other};
    await press(b, 'Crea backup');
    await press(b, 'Avvia il backup');
    await says(b, '#backup-status', 'un\'altra scheda');
    assert.ok(await size() > 0);
    await press(a, 'Chiudi');
    await press(b, 'Chiudi');
    await press(b, 'Crea backup');
    await press(b, 'Avvia il backup');
    await says(b, '#backup-status', 'Backup completato');
  } finally { await a.close(); }
});

test('una cartella cambiata mentre si copia: il backup non risulta riuscito', async () => {
  const env = await BACKENDS.portatile(browser);
  try {
    const pick = path.join(tempDir(), 'scelta'), first = fs.realpathSync(tempDir()), second = fs.realpathSync(tempDir());
    await env.server.stop();
    env.server = await startServer({dir: env.server.dir, wrapper: PICKER, env: {SG_PICK: pick}});
    env.origin = env.server.origin;
    const page = await open(env);
    await seed(page);
    fs.writeFileSync(pick, first);
    await page.evaluate(() => window.archive.backup.choose());
    await page.exposeFunction('other', () => fs.writeFileSync(pick, second));
    // Una finestra rimasta aperta da una pagina ricaricata: risponde senza il lucchetto.
    const code = await page.evaluate(async folder => {
      let changed = false;
      try {
        await window.archive.backup.create(await M.createKeys(), null, {folder, async onProgress() {
          if (changed) return;
          changed = true;
          await window.other();
          await fetch('/api/backup/choose', {method: 'POST', headers: {'X-Sleep-Guardian': '1'}, body: '{}'});
        }});
        return 'fatto';
      } catch (e) { return e.code; }
    }, first);
    assert.equal(code, 'CONFLICT');
  } finally { await env.close(); }
});
