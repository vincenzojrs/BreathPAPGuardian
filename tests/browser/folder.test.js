// SPDX-License-Identifier: GPL-3.0-or-later
// Due Mac (due server veri con dati propri) e una cartella per ciascuno, copiata a mano come farebbe il cloud.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {startServer, tempDir, PICKER} = require('../server-helpers.js');
const {encode} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {markers} = require('../synthetic/media.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const T0 = Date.UTC(2026, 11, 20, 22), NIGHT = '2026-12-20', OLDER = '2026-12-19';

async function mac() {
  const folder = fs.realpathSync(tempDir()), pick = path.join(tempDir(), 'scelta');
  fs.writeFileSync(pick, folder);
  const server = await startServer({wrapper: PICKER, env: {SG_PICK: pick}});
  const context = await browser.newContext(), page = await context.newPage(), errors = [];
  page.on('pageerror', error => errors.push(error.message));
  const open = async () => {
    await page.goto(server.origin + '/app/');
    await page.locator('#folder:enabled').waitFor();
  };
  await open();
  return {folder, pick, server, page, errors, open, close: async () => { await context.close(); await server.stop(); }};
}
// Il cloud consegna i file di una cartella nell'altra: chi arriva sovrascrive, niente si cancella.
const deliver = (from, to, filter) => fs.cpSync(from.folder, to.folder, {recursive: true, filter});
const files = folder => fs.readdirSync(folder, {recursive: true}).filter(name => fs.statSync(path.join(folder, name)).isFile()).sort();

const status = (m, text) => m.page.locator('#sync-status').filter({hasText: text}).waitFor({timeout: 30000});
const press = (m, name) => m.page.getByRole('button', {name, exact: true}).click();
const published = m => status(m, 'Pubblicato nella cartella');
// Il messaggio può essere quello di prima: si aspetta che il server non abbia più modifiche da pubblicare.
async function sent(m) {
  for (let i = 0; i < 60; i++) {
    const found = await m.page.evaluate(async () => (await fetch('/api/folder', {headers: {'X-Sleep-Guardian': '1'}})).json());
    if (found.changes === found.published) return published(m);
    await new Promise(resolve => setTimeout(resolve, 500));
  }
  assert.fail('non pubblicato');
}

// Esegue nella pagina con un secondo accesso allo stesso archivio (window.other), come un'altra scheda.
const inArchive = async (m, run, arg) => {
  await m.page.evaluate(async () => { window.other ??= await (await import('/archive/open.js')).openArchive(); });
  return m.page.evaluate(run, arg);
};
const addNote = (m, title, media) => inArchive(m, async ({title, media, T0, NIGHT}) => {
  const a = window.other;
  const files = media ? [new File([Uint8Array.from(atob(media.data), c => c.charCodeAt(0))], media.name, {type: media.type})] : [];
  await a.saveAnnotation({id: crypto.randomUUID(), night: NIGHT, start: T0 + 60000, end: T0 + 90000, title, text: 'Testo di ' + title, media: files}, 0);
}, {title, media, T0, NIGHT});
const look = m => inArchive(m, async ({T0, NIGHT}) => {
  const a = window.other;
  const notes = await a.getAnnotations(NIGHT), media = notes.flatMap(n => n.media);
  const night = await a.getNight(NIGHT);
  return JSON.stringify({nights: await a.listNights(), trend: await a.getTrend({}, ['usage', 'apnea', 'mean:Press.2s', 'polar:hr']),
    night: {...night, revision: 0}, flow: await a.getSignalWindow(NIGHT, 'Flow.40ms', T0, T0 + 20000, 100000),
    ecg: await a.getSignalWindow(NIGHT, 'polar:ecg', T0, T0 + 20000, 100000), excluded: await a.getExcluded(),
    notes: notes.map(n => [n.title, n.text]).sort(),
    media: await Promise.all(media.map(async item => Array.from(new Uint8Array(await (await a.loadMedia(item)).arrayBuffer()))))});
}, {T0, NIGHT});
const titles = async m => JSON.parse(await look(m)).notes.map(([title]) => title);

async function seed(m) {
  await inArchive(m, async ({sd, band, older, NIGHT}) => {
    const a = window.other;
    const file = f => new File([Uint8Array.from(atob(f.data), c => c.charCodeAt(0))], f.path.split('/').at(-1));
    await a.importSources(sd.map(f => ({path: f.path, file: file(f)})));
    await a.importPolar(band.map(file), {zone: 'Europe/Rome', night: NIGHT});
    await a.excludeNight(older);
  }, {sd: encode(sampleNight().filter(f => f.path.endsWith('.edf'))), older: OLDER, NIGHT,
    band: encode(writePolar({night: 0, start: T0 - 3600000, fragments: 2, fragmentSeconds: 60, timeZone: 'Europe/Rome'}))});
  const photo = markers()[0].media[0];
  await addNote(m, 'di A', {name: photo.name, type: photo.type, data: photo.data.toString('base64')});
  await m.open();
}

// Collega la cartella vuota e restituisce la chiave mostrata.
async function create(m) {
  await press(m, 'Scegli la cartella');
  const key = await m.page.locator('#sync-recovery').textContent();
  await m.page.locator('#sync-key').fill(key.replace(/^./, c => c === '0' ? '1' : '0'));
  await press(m, 'Conferma');
  await status(m, /chiave/i);
  assert.equal(files(m.folder).length, 0, 'con la chiave sbagliata non si scrive niente');
  await m.page.locator('#sync-key').fill(key.toLowerCase());
  await press(m, 'Conferma');
  await published(m);
  return key;
}
// Collega una cartella che ha già un archivio.
async function join(m, key) {
  await press(m, 'Scegli la cartella');
  await m.page.locator('#sync-key').fill(key);
  await press(m, 'Apri');
}
async function load(m) {
  const button = m.page.getByRole('button', {name: 'Carica la versione dell\'altro Mac'});
  await button.waitFor({timeout: 30000});
  assert.equal(await button.isDisabled(), true, 'prima la conferma');
  await m.page.getByRole('checkbox', {name: /Ho chiuso/}).check();
  await button.click();
  await published(m);
}

test('si passa da un Mac all\'altro, le modifiche in parallelo restano entrambe e nella cartella non c\'è nulla in chiaro', async () => {
  const a = await mac(), b = await mac();
  try {
    await seed(a);
    const key = await create(a), seen = await look(a);
    assert.ok(JSON.parse(seen).flow.segments.length && JSON.parse(seen).ecg.segments.length);

    // B, vuoto: chiave sbagliata, poi giusta, poi carica.
    deliver(a, b);
    await join(b, 'non è una chiave');
    await status(b, /chiave/i);
    assert.deepEqual(await inArchive(b, async () => (await window.other.listNights()).length), 0);
    await b.page.locator('#sync-key').fill(key);
    await press(b, 'Apri');
    await status(b, 'bloccate');
    assert.equal(await inArchive(b, () => window.other.excludeNight('2026-12-20').then(() => 'fatto', e => e.code)), 'NO_NIGHT');
    await load(b);
    assert.deepEqual(JSON.parse(await look(b)), JSON.parse(seen));

    // B annota: la pubblicazione parte da sé. A si blocca finché non carica.
    await addNote(b, 'di B');
    await sent(b);
    deliver(b, a);
    await a.open();
    await status(a, 'bloccate');
    assert.equal(await addNote(a, 'vietata').then(() => 'scritta', e => e.message.includes('altro Mac')), true);
    await load(a);
    assert.deepEqual(await titles(a), ['di A', 'di B']);

    // Tutti e due scrivono prima che il cloud consegni.
    await addNote(a, 'solo A');
    await press(a, 'Pubblica ora');
    await sent(a);
    await addNote(b, 'solo B');
    await press(b, 'Pubblica ora');
    await sent(b);
    deliver(b, a);
    await a.open();
    await status(a, 'modificate in parallelo');
    const choices = a.page.locator('#sync-versions li');
    assert.equal(await choices.count(), 2);
    assert.match(await choices.filter({hasText: 'Altro Mac'}).textContent(), /solo B/);
    await choices.filter({hasText: 'Altro Mac'}).getByRole('button').click();
    await published(a);
    assert.deepEqual(await titles(a), ['di A', 'di B', 'solo B']);
    deliver(a, b);
    await b.open();
    await load(b);
    assert.deepEqual(await titles(b), ['di A', 'di B', 'solo B']);

    const leaks = ['SQLite', '2026-12', 'Testo di', 'solo B', 'DATALOG', 'STR.EDF', 'nota', markers()[0].media[0].name];
    for (const name of files(a.folder)) {
      assert.match(name, /^(archive\.json|latest|revisions\/[0-9a-f]{64}|blocks\/[0-9a-f]{2}\/[0-9a-f]{64})$/);
      const bytes = fs.readFileSync(path.join(a.folder, name));
      for (const leak of leaks) assert.ok(!bytes.includes(leak), `${name}: ${leak}`);
    }
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});

test('una versione arrivata a metà non cambia niente; una cartella tornata indietro si segnala', async () => {
  const a = await mac(), b = await mac(), old = tempDir();
  try {
    await seed(a);
    const key = await create(a);
    fs.cpSync(a.folder, old, {recursive: true});
    deliver(a, b);
    await join(b, key);
    await load(b);
    const before = await look(b);

    await addNote(a, 'in arrivo', {name: 'nuova.png', type: 'image/png', data: Buffer.from('foto nuova').toString('base64')});
    await press(a, 'Pubblica ora');
    await sent(a);
    const known = new Set(files(b.folder)), late = files(a.folder).filter(name => name.startsWith('blocks/') && !known.has(name));
    assert.ok(late.length);
    deliver(a, b, source => !late.some(name => source.endsWith(name)));
    await b.open();
    await status(b, 'arrivata a metà');
    assert.equal(await look(b), before);
    deliver(a, b);
    await b.open();
    await load(b);
    assert.deepEqual(await titles(b), ['di A', 'in arrivo']);

    fs.rmSync(a.folder, {recursive: true});
    fs.cpSync(old, a.folder, {recursive: true});
    await a.open();
    await status(a, 'più vecchia');
    await press(a, 'Ripubblica da questo Mac');
    await published(a);
    assert.deepEqual([...a.errors, ...b.errors], []);
  } finally { await a.close(); await b.close(); }
});

test('tornando dalla finestra del Mac la chiave appena mostrata resta', async () => {
  const a = await mac();
  try {
    await seed(a);
    await create(a);
    fs.writeFileSync(a.pick, fs.realpathSync(tempDir()));
    await press(a, 'Cambia cartella');
    await a.page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await a.page.locator('#sync-recovery').waitFor({timeout: 10000});
    await a.page.waitForTimeout(3000);
    assert.equal(await a.page.locator('#sync-recovery').count(), 1);
  } finally { await a.close(); }
});
