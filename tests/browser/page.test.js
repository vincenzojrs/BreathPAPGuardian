// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');
const {ORIGIN, newContext} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');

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

test('import dalla cartella, poi riapertura dal solo catalogo', async () => {
  const context = await newContext(browser);
  try {
    let page = await context.newPage();
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN + '/app/');
    await page.locator('#folder:enabled').setInputFiles(card);
    await page.locator('#nights tbody tr').first().waitFor();
    const first = await rows(page);
    assert.deepEqual(first.map(r => r[0]), ['2026-12-20', '2026-12-19']);
    assert.deepEqual([first[0][1], first[0][3], first[0][4], first[0][5], first[0][6]], ['3 h 00 min', '4', '6', '7,67', '6']);
    assert.match(first[0][2], /^\d+ segnali$/);
    assert.deepEqual(first[1].slice(1), ['4 h 00 min', 'solo riepilogo', '-', '-', '-', '-', '-']);
    assert.match(await page.locator('#status').textContent(), /Importate 2 notti/);
    // Il nome del file escluso si vede come testo.
    assert.match(await page.locator('#errors').textContent(), /<IMG SRC=X>\.EDF/);
    assert.equal(await page.locator('#errors img').count(), 0);

    await page.locator('#folder:enabled').setInputFiles(card);
    await page.waitForFunction(() => /contiene già/.test(document.getElementById('status').textContent));
    assert.deepEqual(await rows(page), first);
    await page.close();

    await context.addInitScript(spy);
    page = await context.newPage();
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN + '/app/');
    await page.locator('#nights tbody tr').first().waitFor();
    assert.deepEqual(await rows(page), first);
    const reads = await page.evaluate(() => window.reads);
    assert.ok(reads.stores.includes('catalog'));
    assert.deepEqual(reads.stores.filter(s => s !== 'catalog' && s !== 'meta'), []);
    assert.equal(reads.blobs, 0);
    assert.equal(reads.workers, 0);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
});
