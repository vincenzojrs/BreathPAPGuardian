// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');
const {BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile} = require('../synthetic/sample-night.js');

// La cartella della SD, scritta su disco perché la si sceglie dal campo della pagina.
const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-'));
const write = (name, data) => {
  fs.mkdirSync(path.dirname(path.join(card, name)), {recursive: true});
  fs.writeFileSync(path.join(card, name), data);
};
for (const f of sampleNight()) if (f.path.endsWith('.edf')) write(f.path, f.data);
write('DATALOG/20261220/<img src=x>.edf', 'rotto');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); fs.rmSync(card, {recursive: true, force: true}); });

// Registra cosa legge la pagina: archivi di IndexedDB, byte dei Blob, worker avviati.
const spy = () => {
  window.reads = {stores: [], blobs: 0, workers: 0};
  const transaction = IDBDatabase.prototype.transaction;
  IDBDatabase.prototype.transaction = function (stores, ...rest) {
    window.reads.stores.push(...[].concat(stores));
    return transaction.call(this, stores, ...rest);
  };
  for (const method of ['arrayBuffer', 'stream', 'text', 'slice']) {
    const original = Blob.prototype[method];
    Blob.prototype[method] = function (...args) { window.reads.blobs++; return original.apply(this, args); };
  }
  const Original = window.Worker;
  window.Worker = class extends Original { constructor(...args) { super(...args); window.reads.workers++; } };
};

const rows = page => page.locator('#nights tbody tr').evaluateAll(list => list.map(tr => [...tr.cells].map(c => c.textContent)));

for (const name of Object.keys(BACKENDS)) test(`${name}: import dalla cartella, poi riapertura dal solo catalogo`, async () => {
  const env = await BACKENDS[name](browser);
  const {context} = env;
  try {
    let page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(env.origin + '/app/');
    await page.locator('#folder:enabled').setInputFiles(card);
    await page.locator('#nights tbody tr').first().waitFor();
    const first = await rows(page);
    assert.deepEqual(first.map(r => r[0]), ['2026-12-20', '2026-12-19']);
    assert.deepEqual([first[0][1], first[0][3], first[0][4], first[0][5], first[0][6]], ['3 h 00 min', '4', '6', '7,67', '6']);
    assert.match(first[0][2], /^\d+ segnali$/);
    assert.deepEqual(first[1].slice(1), ['4 h 00 min', 'solo riepilogo', '-', '-', '-', '-', '-']);
    assert.match(await page.locator('#status').textContent(), /Importate 2 notti nuove/);
    // Il nome del file escluso si vede come testo.
    assert.match(await page.locator('#errors').textContent(), /<IMG SRC=X>\.EDF/);
    assert.equal(await page.locator('#errors img').count(), 0);

    await page.locator('#folder:enabled').setInputFiles(card);
    await page.waitForFunction(() => /Importate 0 notti nuove/.test(document.getElementById('status').textContent));
    assert.deepEqual(await rows(page), first);
    // La scheda con una notte in più.
    const later = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd2-'));
    fs.cpSync(card, later, {recursive: true});
    fs.writeFileSync(path.join(later, 'DATALOG/20261220/20261221_220000_PLD.edf'), therapyFile('PLD', 0, Date.UTC(2026, 11, 21, 22), 60));
    await page.locator('#folder:enabled').setInputFiles(later);
    await page.waitForFunction(() => /Importate 1 notti nuove/.test(document.getElementById('status').textContent));
    fs.rmSync(later, {recursive: true, force: true});
    const grown = await rows(page);
    assert.deepEqual(grown.slice(1), first);
    assert.equal(grown[0][0], '2026-12-21');
    // Glasgow finisce di calcolarsi: alla riapertura è già salvato.
    await page.waitForFunction(() => document.getElementById('glasgow-status').textContent === '');
    await page.close();

    // Alla riapertura il server portatile è stato riavviato: i dati vengono dal disco.
    await env.restart?.();
    await context.addInitScript(spy);
    page = await context.newPage();
    const requests = [];
    page.on('request', request => requests.push(request.method() + ' ' + new URL(request.url()).pathname));
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(env.origin + '/app/');
    await page.locator('#nights tbody tr').first().waitFor();
    assert.deepEqual(await rows(page), grown);
    const reads = await page.evaluate(() => window.reads);
    assert.equal(reads.blobs, 0);
    assert.equal(reads.workers, 0);
    // Oltre ai file dell'app, solo stato, spazio libero, catalogo e risultati salvati: nessun originale.
    assert.deepEqual([...new Set(requests.filter(r => r.includes('/api/')))].sort(),
      name === 'browser' ? ['GET /api/status'] : ['GET /api/backup', 'GET /api/catalog', 'GET /api/excluded', 'GET /api/folder', 'GET /api/glasgow', 'GET /api/polar', 'GET /api/status']);
    assert.ok(requests.every(r => r.startsWith('GET ')));
    if (name === 'browser') {
      assert.ok(reads.stores.includes('catalog'));
      assert.deepEqual(reads.stores.filter(s => !['catalog', 'excluded', 'meta', 'glasgow', 'polar'].includes(s)), []);
      assert.match(await page.locator('#where').textContent(), /in questo browser/);
    } else {
      assert.deepEqual(reads.stores, []);
      assert.ok((await page.locator('#where').textContent()).includes(fs.realpathSync(env.server.dir)));
    }
    assert.deepEqual(errors, []);
  } finally { await env.close(); }
});

for (const name of Object.keys(BACKENDS)) test(`${name}: escludere una notte dalla sua vista, reimportare la scheda e ripristinarla`, async () => {
  const env = await BACKENDS[name](browser);
  try {
    const page = await env.context.newPage();
    const errors = [], questions = [];
    let answer = false;
    page.on('pageerror', error => errors.push(error.message));
    page.on('dialog', dialog => { questions.push(dialog.message()); return answer ? dialog.accept() : dialog.dismiss(); });
    const status = pattern => page.waitForFunction(source => new RegExp(source).test(document.getElementById('status').textContent), pattern.source);
    const pick = async () => { await page.locator('#folder:enabled').setInputFiles(card); await status(/Importate/); };
    const openLast = async () => {
      await page.locator('#chart').focus();
      await page.keyboard.press('End');
      await page.locator('#open-night').click();
      await page.locator('#night-exclude:enabled').waitFor();
    };
    await page.goto(env.origin + '/app/');
    await pick();
    const first = await rows(page);
    assert.equal(await page.locator('#excluded').isVisible(), false);

    await openLast();
    await page.locator('#night-exclude').click();
    assert.match(questions[0], /^Escludere la notte del 2026-12-20\?.*reimportando la scheda SD.*restano nell'archivio/);
    // Annullata la conferma non cambia nulla.
    assert.equal(await page.locator('#night').isVisible(), true);

    answer = true;
    await page.locator('#night-exclude').click();
    await status(/Notte del 2026-12-20 esclusa/);
    assert.equal(await page.locator('#night').isVisible(), false);
    assert.deepEqual(await rows(page), first.slice(1));
    assert.equal(await page.locator('#excluded legend').textContent(), 'Notti escluse (1)');
    assert.equal(await page.evaluate(() => document.activeElement.textContent), 'Ripristina');

    await page.reload();
    await page.locator('#excluded:visible').waitFor();
    await pick();
    assert.deepEqual(await rows(page), first.slice(1));
    // Tutte escluse: l'elenco resta raggiungibile.
    await openLast();
    await page.locator('#night-exclude').click();
    await status(/Notte del 2026-12-19 esclusa/);
    assert.equal(await page.locator('#nights').isVisible(), false);
    assert.equal(await page.locator('#excluded legend').textContent(), 'Notti escluse (2)');

    await page.getByRole('button', {name: 'Ripristina la notte del 2026-12-20'}).click();
    await status(/Notte del 2026-12-20 ripristinata/);
    assert.deepEqual(await rows(page), first.slice(0, 1));
    await page.getByRole('button', {name: 'Ripristina la notte del 2026-12-19'}).click();
    await status(/Notte del 2026-12-19 ripristinata/);
    assert.deepEqual(await rows(page), first);
    assert.equal(await page.locator('#excluded').isVisible(), false);

    // La scheda cambia una notte esclusa: l'import lo dice.
    await openLast();
    await page.locator('#night-exclude').click();
    await status(/Notte del 2026-12-20 esclusa/);
    const more = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd3-'));
    fs.cpSync(card, more, {recursive: true});
    fs.writeFileSync(path.join(more, 'DATALOG/20261220/20261221_030000_PLD.edf'), therapyFile('PLD', 0, Date.UTC(2026, 11, 21, 3), 60));
    await page.locator('#folder:enabled').setInputFiles(more);
    await status(/aggiornate 0.*1 resta esclusa\./);
    fs.rmSync(more, {recursive: true, force: true});

    // Finché la pagina si avvia i comandi sono spenti.
    if (name === 'portatile') {
      let release;
      const held = new Promise(resolve => { release = resolve; });
      await page.route('**/api/glasgow', async route => { await held; await route.continue(); });
      await page.reload();
      await page.locator('#excluded:visible').waitFor();
      assert.equal(await page.getByRole('button', {name: /Ripristina/}).isDisabled(), true);
      release();
    }
    await page.getByRole('button', {name: 'Ripristina la notte del 2026-12-20'}).click();
    await status(/Notte del 2026-12-20 ripristinata/);

    // Un errore si dice e la notte resta.
    await openLast();
    await page.evaluate(() => { IDBDatabase.prototype.transaction = () => { throw Error('guasto'); }; });
    await env.server?.stop();
    await page.locator('#night-exclude').click();
    await status(/guasto|non risponde/);
    assert.equal(await page.locator('#night').isVisible(), true);
    assert.equal(await page.locator('#night-exclude').isEnabled(), true);
    assert.deepEqual(errors, []);
  } finally { await env.close(); }
});
