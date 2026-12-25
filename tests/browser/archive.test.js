// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const {chromium} = require('playwright');
const {ORIGIN, newContext, encode} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');
const {writeEVE} = require('../synthetic/edf.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const sample = () => sampleNight().filter(f => f.path.endsWith('.edf'));
const text = (path, body) => ({path, data: Buffer.from(body)});

// Una pagina con l'archivio aperto in window.archive.
async function open(context) {
  const page = await context.newPage();
  await page.goto(ORIGIN + '/blank');
  await page.evaluate(async () => {
    const {openArchive} = await import('/archive/browser.js');
    window.toFiles = list => list.map(({path, data}) => ({path,
      file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))}));
    window.archive = await openArchive();
    window.read = (store, method = 'getAll') => new Promise((resolve, reject) => {
      const request = indexedDB.open('sleep-guardian');
      request.onsuccess = () => {
        const all = request.result.transaction(store).objectStore(store)[method]();
        all.onsuccess = () => { request.result.close(); resolve(all.result); };
        all.onerror = () => reject(all.error);
      };
    });
  });
  return page;
}
const importFiles = (page, files) => page.evaluate(list => window.archive.importSources(window.toFiles(list))
  .then(result => ({result}), ({code, message, errors}) => ({code, message, errors})), encode(files));
const nights = page => page.evaluate(() => window.archive.listNights());

async function fresh(run) {
  const context = await newContext(browser);
  try { await run(context, await open(context)); } finally { await context.close(); }
}

test('dopo un import, la riapertura dà le stesse notti', () => fresh(async (context, page) => {
  const {result} = await importFiles(page, sample());
  assert.deepEqual(result, {nights: 2, saved: sample().length, ignored: 0, empty: 0, errors: []});
  const first = await nights(page);
  assert.deepEqual(first.map(n => [n.key, n.usage, n.intervals.length]), [['2026-12-19', 4, 0], ['2026-12-20', 3, 3]]);
  assert.ok(first[1].channels.includes('Flow.40ms'));
  await page.close();
  const again = await open(context);
  assert.deepStrictEqual(await nights(again), first);
  const trend = await again.evaluate(() => window.archive.getTrend({from: '2026-12-19', to: '2026-12-20'}, ['usage', 'apnea', 'mean:Press.2s', 'mean:Leak.2s']));
  assert.deepEqual(trend.units, {usage: 'h', apnea: 'eventi', 'mean:Press.2s': 'cmH2O', 'mean:Leak.2s': 'L/min'});
  assert.deepEqual(trend.rows[0], {key: '2026-12-19', usage: 4, apnea: null, 'mean:Press.2s': null, 'mean:Leak.2s': null});
  assert.equal(trend.rows[1].apnea, 4);
  assert.ok(Math.abs(trend.rows[1]['mean:Press.2s'] - 23 / 3) < 1e-9);
  assert.deepEqual(await again.evaluate(() => window.archive.listNights({from: '2026-12-20'}).then(l => l.map(n => n.key))), ['2026-12-20']);
}));

test('gli originali sono salvati byte per byte, con percorso logico e impronta', () => fresh(async (context, page) => {
  const files = sample().map(f => ({...f, path: 'Scheda/' + f.path}));
  await importFiles(page, files);
  const stored = await page.evaluate(async () => Promise.all((await window.read('sources')).map(async s => {
    const bytes = new Uint8Array(await s.blob.arrayBuffer());
    return {path: s.path, size: s.size, sha256: s.sha256, reader: s.reader,
      actual: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('')};
  })));
  const expected = files.map(f => {
    const sha256 = createHash('sha256').update(f.data).digest('hex');
    return {path: f.path.replace('Scheda/', '').toUpperCase(), size: f.data.length, sha256, reader: 'resmed-edf-v1', actual: sha256};
  });
  const byPath = (a, b) => a.path < b.path ? -1 : 1;
  assert.deepEqual(stored.sort(byPath), expected.sort(byPath));
}));

test('un secondo import è rifiutato e lascia tutto com\'era', () => fresh(async (context, page) => {
  await importFiles(page, sample());
  const before_ = await page.evaluate(async () => [await window.read('meta'), await window.read('catalog'), await window.read('sources', 'count')]);
  assert.equal((await importFiles(page, sample().slice(0, 2))).code, 'ARCHIVE_EXISTS');
  assert.deepStrictEqual(await page.evaluate(async () => [await window.read('meta'), await window.read('catalog'), await window.read('sources', 'count')]), before_);
}));

test('un import interrotto lascia l\'archivio vuoto e si può rifare senza resti', () => fresh(async (context, page) => {
  await page.evaluate(list => { window.archive.importSources(window.toFiles(list), {onProgress: p => {
    if (p.phase === 'nights') { window.stuck = true; return new Promise(() => {}); }
  }}); }, encode(sample()));
  await page.waitForFunction(() => window.stuck);
  await page.close();
  const again = await open(context);
  assert.deepEqual(await nights(again), []);
  assert.equal(await again.evaluate(() => window.read('sources', 'count')), sample().length);
  assert.equal((await importFiles(again, sample())).result.nights, 2);
  assert.equal(await again.evaluate(() => window.read('sources', 'count')), sample().length);
}));

test('i file illeggibili, vuoti, ripetuti o estranei non bloccano gli altri', () => fresh(async (context, page) => {
  const files = sample();
  const headerOnly = Buffer.from(files[0].data.subarray(0, 256));
  headerOnly.write('-1'.padEnd(8), 236);
  const {result} = await importFiles(page, [...files,
    text('DATALOG/20261220/20261220_230000_BRP.edf', 'rotto'),
    {path: 'DATALOG/20261221/20261221_220000_BRP.edf', data: headerOnly},
    {path: 'copia/' + files[0].path, data: files[0].data},
    {path: 'DATALOG/20261222/20261222_220000_EVE.edf', data: writeEVE({start: Date.UTC(2026, 11, 22, 22), events: [{onset: 99999999999999, duration: 1, text: 'Hypopnea'}]})},
    text('SETTINGS/nota.txt', 'x'), text('.Trashes/a.edf', 'x')]);
  assert.equal(result.saved, files.length);
  assert.equal(result.empty, 1);
  assert.equal(result.ignored, 2);
  assert.deepEqual(result.errors.map(e => e.path), [files[0].path.toUpperCase(), 'DATALOG/20261220/20261220_230000_BRP.EDF', 'DATALOG/20261222/20261222_220000_EVE.EDF']);
  assert.match(result.errors[0].message, /ripetuto/);
  assert.equal(result.nights, 2);
}));

test('due apparecchi, Philips o nessuna notte: nessun archivio', () => fresh(async (context, page) => {
  const serial = n => text(`SD${n}/Identification.tgt`, `#SRN ${n}\n#PNA AirSense_10\n`);
  // Due copie di schede: stesso percorso logico, seriali diversi.
  const two = [...sample(), serial(1), serial(2)];
  assert.equal((await importFiles(page, two)).code, 'TWO_DEVICES');
  assert.equal((await importFiles(page, [...sample(), text('P-SERIES/PROP.TXT', 'x')])).code, 'PHILIPS');
  const nothing = await importFiles(page, [text('DATALOG/a_BRP.edf', 'rotto')]);
  assert.equal(nothing.code, 'NO_NIGHTS');
  assert.equal(nothing.errors.length, 1);
  assert.deepEqual(await nights(page), []);
  assert.equal(await page.evaluate(() => window.read('sources', 'count')), 0);
  await importFiles(page, [...sample(), serial(1)]);
  assert.equal((await page.evaluate(() => window.read('meta')))[0].device, 'AirSense 10');
}));

test('senza spazio non si salva nulla', () => fresh(async (context, page) => {
  await page.evaluate(() => { navigator.storage.estimate = async () => ({quota: 1000, usage: 0}); });
  assert.equal((await importFiles(page, sample())).code, 'NO_SPACE');
  assert.equal(await page.evaluate(() => window.read('sources', 'count')), 0);
}));

test('un archivio di una versione più recente non si apre e non si tocca', () => fresh(async (context, page) => {
  await page.evaluate(() => new Promise(resolve => {
    window.archive.close();
    const request = indexedDB.open('sleep-guardian', 2);
    request.onsuccess = () => { request.result.close(); resolve(); };
  }));
  const error = await page.evaluate(async () => (await import('/archive/browser.js')).openArchive().then(() => null, e => e.code));
  assert.equal(error, 'ARCHIVE_NEWER');
}));

test('due import insieme: uno entra, l\'altro è rifiutato', () => fresh(async (context, page) => {
  const other = await open(context);
  const outcomes = await Promise.all([importFiles(page, sample()), importFiles(other, sample())]);
  assert.deepEqual(outcomes.map(o => o.code ?? 'ok').sort(), ['ARCHIVE_EXISTS', 'ok']);
  assert.equal(await page.evaluate(() => window.read('sources', 'count')), sample().length);
}));

test('lo spazio finito durante la scrittura è segnalato come tale, anche all\'ultimo passo', () => fresh(async (context, page) => {
  for (const [store, method] of [['sources', 'put'], ['catalog', 'put']]) {
    await page.evaluate(([store, method]) => {
      const original = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) {
        if (this.name !== store) return original.apply(this, args);
        IDBObjectStore.prototype[method] = original;
        throw new DOMException('pieno', 'QuotaExceededError');
      };
    }, [store, method]);
    assert.equal((await importFiles(page, sample())).code, 'NO_SPACE', store);
    assert.deepEqual(await nights(page), []);
    assert.equal(await page.evaluate(() => window.read('sources', 'count')), 0);
  }
}));

test('escludendo gli zeri cambia la media della frequenza respiratoria', () => fresh(async (context, page) => {
  const {therapyFile} = require('../synthetic/sample-night.js');
  const values = therapyFile('PLD', 0, Date.UTC(2026, 11, 20, 22), 60, {'RespRate.2s': 0});
  await importFiles(page, [{path: 'DATALOG/20261220/20261220_220000_PLD.edf', data: values}]);
  const mean = excludeZeros => page.evaluate(excludeZeros => window.archive.getTrend({}, ['mean:RespRate.2s'], {excludeZeros}).then(t => t.rows[0]['mean:RespRate.2s']), excludeZeros);
  assert.equal(await mean(false), 0);
  assert.equal(await mean(true), null);
}));
