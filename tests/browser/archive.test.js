// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const zlib = require('node:zlib');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {encode, BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile, summaryFile, stamp} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {writeManifest, writeLogger, writeRegular, sha256: digest, csv} = require('../synthetic/sensor.js');
const {zip} = require('../synthetic/zip.js');
const S = require('../synthetic/signals.js');
const {writeEVE} = require('../synthetic/edf.js');
const {markers} = require('../synthetic/media.js');
const {brp, expected} = require('../synthetic/flow.js');
const {readEDF} = require('../../engine/edf.js');
const {buildNights} = require('../../engine/nights.js');
const {analyzeChannel, heatBins, breathStats} = require('../../engine/glasgow.js');
const {chunk, summary} = require('../synthetic/philips.js');
const {philipsCard, events, flow, later, laterSummary, DEVICE} = require('../synthetic/philips-card.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const sample = () => sampleNight().filter(f => f.path.endsWith('.edf'));
const text = (path, body) => ({path, data: Buffer.from(body)});

// Una pagina con l'archivio aperto in window.archive.
async function open(env) {
  const page = await env.context.newPage();
  await page.goto(env.origin + env.blank);
  await page.evaluate(async module => {
    const {openArchive} = await import(module);
    window.toFiles = list => list.map(({path, data}) => ({path,
      file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))}));
    window.archive = await openArchive();
  }, env.module);
  return page;
}
const importFiles = (page, files) => page.evaluate(list => window.archive.importSources(window.toFiles(list))
  .then(result => ({result}), ({code, message, errors}) => ({code, message, errors})), encode(files));
const nights = page => page.evaluate(() => window.archive.listNights());

async function fresh(name, run) {
  const env = Object.assign(await BACKENDS[name](browser), {name});
  try { await run(env, await open(env)); } finally { await env.close(); }
}
// Lo stesso contratto sui due archivi.
const both = (title, run) => { for (const name of Object.keys(BACKENDS)) test(`${name}: ${title}`, () => fresh(name, run)); };
const only = (name, title, run) => test(`${name}: ${title}`, () => fresh(name, run));

both('dopo un import, la riapertura dà le stesse notti', async (env, page) => {
  const {result} = await importFiles(page, sample());
  assert.deepEqual(result, {added: 2, updated: 0, excluded: 0, saved: sample().length, replaced: 0, present: 0, ignored: 0, empty: 0, errors: []});
  const first = await nights(page);
  assert.deepEqual(first.map(n => [n.key, n.usage, n.intervals.length]), [['2026-12-19', 4, 0], ['2026-12-20', 3, 3]]);
  assert.ok(first[1].channels.includes('Flow.40ms'));
  await page.close();
  const again = await open(env);
  assert.deepStrictEqual(await nights(again), first);
  const trend = await again.evaluate(() => window.archive.getTrend({from: '2026-12-19', to: '2026-12-20'}, ['usage', 'apnea', 'mean:Press.2s', 'mean:Leak.2s']));
  assert.deepEqual(trend.units, {usage: 'h', apnea: 'eventi', 'mean:Press.2s': 'cmH2O', 'mean:Leak.2s': 'L/min'});
  assert.deepEqual(trend.rows[0], {key: '2026-12-19', usage: 4, apnea: null, 'mean:Press.2s': null, 'mean:Leak.2s': null});
  assert.equal(trend.rows[1].apnea, 4);
  assert.ok(Math.abs(trend.rows[1]['mean:Press.2s'] - 23 / 3) < 1e-9);
  assert.deepEqual(await again.evaluate(() => window.archive.listNights({from: '2026-12-20'}).then(l => l.map(n => n.key))), ['2026-12-20']);
});

both('gli originali sono salvati byte per byte, con percorso logico e impronta', async (env, page) => {
  const files = sample().map(f => ({...f, path: 'Scheda/' + f.path}));
  await importFiles(page, files);
  const stored = (await env.dump(page)).sources;
  const expected = files.map(f => {
    const sha256 = createHash('sha256').update(f.data).digest('hex');
    return {path: f.path.replace('Scheda/', '').toUpperCase(), size: f.data.length, sha256, reader: 'resmed-edf-v1', actual: sha256};
  });
  const byPath = (a, b) => a.path < b.path ? -1 : 1;
  assert.deepEqual(stored.sort(byPath), expected.sort(byPath));
});

both('la stessa SD due volte, anche scelta da una sottocartella, non aggiunge nulla', async (env, page) => {
  await importFiles(page, sample());
  const before_ = await env.dump(page);
  const flat = sample().map(f => ({...f, path: f.path.split('/').at(-1)}));
  for (const files of [sample(), flat]) {
    assert.deepEqual((await importFiles(page, files)).result,
      {added: 0, updated: 0, excluded: 0, saved: 0, replaced: 0, present: files.length, ignored: 0, empty: 0, errors: []});
    assert.deepStrictEqual(await env.dump(page), before_);
  }
});

const START = Date.UTC(2026, 11, 20, 22);
const DAYS = Date.UTC(2026, 11, 19, 12);
const str = minutes => ({path: 'STR.edf', data: summaryFile(DAYS, minutes)});
const pld = (day, seconds = 60) => {
  const start = START + (day - 20) * 86400000;
  return {path: `DATALOG/202612${day}/${stamp(start)}_PLD.edf`, data: therapyFile('PLD', 0, start, seconds)};
};
const catalog = async (env, page) => (await env.dump(page)).catalog;
// Il catalogo che darebbe un import unico degli stessi file.
async function once(name, files) {
  let result;
  await fresh(name, async (env, page) => { await importFiles(page, files); result = await catalog(env, page); });
  return result;
}

for (const name of Object.keys(BACKENDS)) test(`${name}: metà SD e poi tutta dà lo stesso catalogo di un import unico`, async () => {
  await fresh(name, async (env, page) => {
    const files = sample();
    await importFiles(page, files.slice(0, 4));
    const {result} = await importFiles(page, files);
    assert.deepEqual([result.saved, result.present, result.replaced], [files.length - 4, 4, 0]);
    assert.deepStrictEqual(await catalog(env, page), await once(name, files));
  });
});

for (const name of Object.keys(BACKENDS)) test(`${name}: un file aggiornato e lo STR cambiato in un giorno rigenerano solo le notti coinvolte`, async () => {
  await fresh(name, async (env, page) => {
    const before_ = [str([240, 180, 100]), pld(20), pld(21)];
    await importFiles(page, before_);
    // Un file cresciuto.
    let {result} = await importFiles(page, [before_[0], pld(20), pld(21, 120)]);
    assert.deepEqual([result.added, result.updated, result.saved, result.replaced], [0, 1, 1, 1]);
    // Lo STR cambia a ogni lettura: qui solo nel terzo giorno.
    ({result} = await importFiles(page, [str([240, 180, 130]), pld(20), pld(21, 120)]));
    assert.deepEqual([result.added, result.updated, result.saved, result.replaced], [0, 1, 1, 1]);
    assert.deepStrictEqual(await catalog(env, page), await once(name, [str([240, 180, 130]), pld(20), pld(21, 120)]));
    // Le versioni precedenti restano.
    assert.equal((await env.dump(page)).sources.length, 5);
  });
});

both('una SD senza i file vecchi li conserva e li usa, e uno STR accorciato non toglie giorni', async (env, page) => {
  await importFiles(page, [str([240, 180]), pld(20)]);
  const later = {path: 'DATALOG/20261220/20261220_230000_PLD.edf', data: therapyFile('PLD', 0, START + 3600000, 60)};
  // Sulla scheda resta solo il file nuovo, e lo STR non ha più il primo giorno.
  const short = {path: 'STR.edf', data: summaryFile(DAYS + 86400000, [200])};
  const {result} = await importFiles(page, [short, later]);
  assert.deepEqual([result.added, result.updated], [0, 1]);
  const stored = await catalog(env, page);
  assert.deepEqual(stored.map(n => [n.key, n.intervals.length]), [['2026-12-19', 0], ['2026-12-20', 2]]);
  assert.equal(stored[0].usage, 4);
});

both('un file aggiornato ma illeggibile lascia la versione precedente', async (env, page) => {
  await importFiles(page, sample());
  const before_ = await env.dump(page);
  const {result} = await importFiles(page, [{path: sample()[0].path, data: Buffer.from('troncato')}]);
  assert.deepEqual([result.saved, result.errors.length], [0, 1]);
  assert.deepStrictEqual(await env.dump(page), before_);
});

both('un file aggiornato scelto dalla cartella della notte sostituisce quello di prima, in entrambi gli ordini', async (env, page) => {
  const bare = f => ({...f, path: f.path.split('/').at(-1)});
  for (const [first, second, day] of [[pld(20), bare(pld(20, 120)), 20], [bare(pld(21)), pld(21, 120), 21]]) {
    await importFiles(page, [first]);
    const {result} = await importFiles(page, [second]);
    assert.deepEqual([result.saved, result.replaced], [1, 1]);
    const night = (await catalog(env, page)).find(n => n.key === `2026-12-${day}`);
    assert.ok(Math.abs(night.usage - 120 / 3600) < 1e-9, `${day}: ${night.usage}`);
  }
});

const at = (folder, f) => ({...f, path: folder + '/' + f.path.split('/').at(-1)});

both('due file con lo stesso nome non si fondono in uno', async (env, page) => {
  await importFiles(page, [{...pld(20), path: pld(20).path.split('/').at(-1)}]);
  const {result} = await importFiles(page, [pld(20, 120), at('DATALOG/20261220 copia', pld(20, 180))]);
  assert.deepEqual([result.saved, result.present, result.errors], [2, 0, []]);
});

both('con due copie già salvate, l\'aggiornamento va su quella con lo stesso percorso', async (env, page) => {
  await importFiles(page, [pld(20)]);
  await importFiles(page, [pld(20), at('copia', pld(20))]);
  await importFiles(page, [pld(20, 7200)]);
  assert.equal((await catalog(env, page))[0].usage, 2);
});

both('un contenuto uguale a quello di un altro file non lo fa saltare', async (env, page) => {
  const events = writeEVE({start: START, events: [{onset: 10, duration: 12, text: 'Obstructive apnea'}]});
  const at = kind => ({path: `DATALOG/20261220/20261220_220000_${kind}.edf`, data: events});
  await importFiles(page, [pld(20), at('CSL')]);
  assert.equal((await importFiles(page, [at('EVE')])).result.saved, 1);
});

both('una copia più vecchia della SD torna a valere, e le versioni restano tutte', async (env, page) => {
  const old = [str([240, 180]), pld(20)], recent = [str([240, 200]), pld(20, 120)];
  await importFiles(page, old);
  await importFiles(page, recent);
  const {result} = await importFiles(page, old);
  assert.deepEqual([result.saved, result.replaced, result.updated], [2, 2, 1]);
  assert.deepStrictEqual(await catalog(env, page), await once(env.name, old));
  assert.equal((await env.dump(page)).sources.length, 6);
});

both('la SD di un altro apparecchio è rifiutata', async (env, page) => {
  const serial = n => text('Identification.tgt', `#SRN ${n}\n#PNA AirSense_10\n`);
  await importFiles(page, [serial(1), pld(20)]);
  const before_ = await env.dump(page);
  assert.equal((await importFiles(page, [serial(2), pld(21)])).code, 'OTHER_DEVICE');
  assert.deepStrictEqual(await env.dump(page), before_);
  // Senza numero di serie nella cartella si accetta, e l'archivio ricorda il suo.
  assert.equal((await importFiles(page, [pld(21)])).result.added, 1);
  assert.equal((await importFiles(page, [serial(2)])).code, 'OTHER_DEVICE');
  assert.deepEqual((await env.dump(page)).meta.find(m => m.revision).device, 'AirSense 10');
});

both('un secondo import interrotto, anche alla conclusione, non tocca ciò che c\'era', async (env, page) => {
  const first = [str([240, 180]), pld(20)];
  await importFiles(page, first);
  const before_ = await env.dump(page);
  await page.evaluate(list => { window.archive.importSources(window.toFiles(list), {onProgress: p => {
    if (p.phase === 'nights') { window.stuck = true; return new Promise(() => {}); }
  }}); }, encode([...first, pld(21)]));
  await page.waitForFunction(() => window.stuck);
  await page.close();
  await env.restart?.();
  const again = await open(env);
  const after_ = await env.dump(again);
  assert.deepStrictEqual(after_.catalog, before_.catalog);
  assert.deepStrictEqual(after_.meta.filter(m => m.revision), before_.meta);
  assert.equal((await importFiles(again, [...first, pld(21)])).result.added, 1);
  assert.equal((await env.dump(again)).sources.length, 3);
  assert.deepStrictEqual(await catalog(env, again), await once(env.name, [...first, pld(21)]));
});

both('un import interrotto lascia l\'archivio vuoto e si può rifare senza resti', async (env, page) => {
  await page.evaluate(list => { window.archive.importSources(window.toFiles(list), {onProgress: p => {
    if (p.phase === 'nights') { window.stuck = true; return new Promise(() => {}); }
  }}); }, encode(sample()));
  await page.waitForFunction(() => window.stuck);
  await page.close();
  const again = await open(env);
  assert.deepEqual(await nights(again), []);
  assert.equal((await env.dump(again)).sources.length, sample().length);
  assert.equal((await importFiles(again, sample())).result.added, 2);
  assert.equal((await env.dump(again)).sources.length, sample().length);
});

both('i file illeggibili, vuoti, ripetuti o estranei non bloccano gli altri', async (env, page) => {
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
  assert.equal(result.added, 2);
});

both('due apparecchi, Philips o nessuna notte: nessun archivio', async (env, page) => {
  const serial = n => text(`SD${n}/Identification.tgt`, `#SRN ${n}\n#PNA AirSense_10\n`);
  // Due copie di schede: stesso percorso logico, seriali diversi.
  const two = [...sample(), serial(1), serial(2)];
  assert.equal((await importFiles(page, two)).code, 'TWO_DEVICES');
  assert.equal((await importFiles(page, [...sample(), ...philipsCard()])).code, 'TWO_DEVICES');
  const nothing = await importFiles(page, [text('DATALOG/a_BRP.edf', 'rotto')]);
  assert.equal(nothing.code, 'NO_NIGHTS');
  assert.equal(nothing.errors.length, 1);
  assert.deepEqual(await nights(page), []);
  assert.equal((await env.dump(page)).sources.length, 0);
  await importFiles(page, [...sample(), serial(1)]);
  assert.equal((await env.dump(page)).meta.find(m => m.revision).device, 'AirSense 10');
});

only('browser', 'senza spazio non si salva nulla', async (env, page) => {
  await page.evaluate(() => { navigator.storage.estimate = async () => ({quota: 1000, usage: 0}); });
  assert.equal((await importFiles(page, sample())).code, 'NO_SPACE');
  assert.equal((await env.dump(page)).sources.length, 0);
});

only('browser', 'un archivio di una versione più recente non si apre e non si tocca', async (env, page) => {
  await page.evaluate(() => new Promise(resolve => {
    window.archive.close();
    const request = indexedDB.open('sleep-guardian', 10);
    request.onsuccess = () => { request.result.close(); resolve(); };
  }));
  const error = await page.evaluate(async () => (await import('/archive/browser.js')).openArchive().then(() => null, e => e.code));
  assert.equal(error, 'ARCHIVE_NEWER');
});

only('browser', 'un archivio di prova della versione precedente non si apre e non si tocca', async (env, page) => {
  const outcome = await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 1);
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
    const code = await (await import('/archive/browser.js')).openArchive().then(() => null, e => e.code);
    return [code, (await indexedDB.databases()).find(d => d.name === 'sleep-guardian').version];
  });
  assert.deepEqual(outcome, ['ARCHIVE_OLD', 1]);
});

both('due import insieme: il secondo non aggiunge nulla', async (env, page) => {
  const other = await open(env);
  const outcomes = await Promise.all([importFiles(page, sample()), importFiles(other, sample())]);
  assert.deepEqual(outcomes.map(o => o.result?.saved).sort((a, b) => a - b), [0, sample().length]);
  assert.equal((await env.dump(page)).sources.length, sample().length);
});

only('browser', 'lo spazio finito durante la scrittura è segnalato come tale, anche all\'ultimo passo', async (env, page) => {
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
    assert.equal((await env.dump(page)).sources.length, 0);
  }
  // Lo stesso al secondo import: resta ciò che c'era.
  await importFiles(page, sample().slice(0, 3));
  const before_ = await env.dump(page);
  await page.evaluate(() => {
    const put = IDBObjectStore.prototype.put;
    IDBObjectStore.prototype.put = function (...args) {
      if (this.name === 'catalog') throw new DOMException('pieno', 'QuotaExceededError');
      return put.apply(this, args);
    };
  });
  assert.equal((await importFiles(page, sample())).code, 'NO_SPACE');
  assert.deepStrictEqual(await env.dump(page), before_);
});

both('escludendo gli zeri cambia la media della frequenza respiratoria', async (env, page) => {
  const values = therapyFile('PLD', 0, Date.UTC(2026, 11, 20, 22), 60, {'RespRate.2s': 0});
  await importFiles(page, [{path: 'DATALOG/20261220/20261220_220000_PLD.edf', data: values}]);
  const mean = excludeZeros => page.evaluate(excludeZeros => window.archive.getTrend({}, ['mean:RespRate.2s'], {excludeZeros}).then(t => t.rows[0]['mean:RespRate.2s']), excludeZeros);
  assert.equal(await mean(false), 0);
  assert.equal(await mean(true), null);
});

// Rovina gli originali già salvati il cui nome contiene la parte data.
async function damage(env, page, part) {
  if (env.name === 'portatile') {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
    for (const {path: name, sha256} of db.prepare('SELECT path, sha256 FROM sources').all())
      if (name.includes(part)) fs.rmSync(path.join(env.server.dir, 'sources', sha256));
    return db.close();
  }
  await page.evaluate(part => new Promise((resolve, reject) => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('sources', 'readwrite'), store = tx.objectStore('sources');
      store.getAll().onsuccess = e => { for (const s of e.target.result) if (s.path.includes(part)) store.put({...s, blob: new Blob(['rotto'])}); };
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), part);
}
const episodes = (page, keys, requests) => page.evaluate(async ([keys, requests]) => {
  const result = [];
  await window.archive.episodes(keys, requests, night => { result.push(night); });
  return result;
}, [keys, requests]);

both('gli episodi si contano dagli originali, con la soglia scelta', async (env, page) => {
  await importFiles(page, sample());
  const got = await episodes(page, ['2026-12-20', '2026-12-19'], [{channel: 'Snore.2s', threshold: 0},
    {channel: 'FlowLim.2s', threshold: 0.1}, {channel: 'FlowLim.2s', threshold: 0.3}, {channel: 'Assente', threshold: 0}]);
  // Tre tratti di 60, 90 e 30 minuti: ogni 200 s un episodio di 20 s, cioè 18 + 27 + 9 episodi.
  assert.deepEqual(got[0], {key: '2026-12-20', values: [{count: 0, minutes: 0}, {count: 54, minutes: 18}, {count: 0, minutes: 0}, null]});
  assert.deepEqual(got[1], {key: '2026-12-19', values: [null, null, null, null]});
  assert.equal(got.length, 2);
});

both('per gli episodi vale l\'ultima versione di un file, e un originale rovinato toglie solo la sua notte', async (env, page) => {
  await importFiles(page, [pld(20, 600), pld(21, 600)]);
  await importFiles(page, [pld(20, 1200)]);
  const ask = [{channel: 'FlowLim.2s', threshold: 0.1}];
  assert.deepEqual(await episodes(page, ['2026-12-20', '2026-12-21'], ask), [
    {key: '2026-12-20', values: [{count: 6, minutes: 2}]}, {key: '2026-12-21', values: [{count: 3, minutes: 1}]}]);
  await damage(env, page, '20261220_');
  const [bad, good] = await episodes(page, ['2026-12-20', '2026-12-21'], ask);
  assert.equal(bad.key, '2026-12-20');
  assert.equal(bad.values, undefined);
  assert.equal(typeof bad.error, 'string');
  assert.deepEqual(good, {key: '2026-12-21', values: [{count: 3, minutes: 1}]});
});

only('portatile', 'il server chiuso a forza a metà import lascia l\'archivio vuoto e si rifà senza resti', async (env, page) => {
  await page.evaluate(list => { window.archive.importSources(window.toFiles(list), {onProgress: p => {
    if (p.phase === 'nights') { window.stuck = true; return new Promise(() => {}); }
  }}); }, encode(sample()));
  await page.waitForFunction(() => window.stuck);
  await page.close();
  await env.restart();
  const again = await open(env);
  assert.deepEqual(await nights(again), []);
  assert.equal((await importFiles(again, sample())).result.added, 2);
  assert.equal((await env.dump(again)).sources.length, sample().length);
  assert.deepEqual(fs.readdirSync(path.join(env.server.dir, 'sources')).sort(),
    [...new Set(sample().map(f => createHash('sha256').update(f.data).digest('hex')))].sort());
});

test('i due archivi danno le stesse notti e gli stessi trend', async () => {
  const views = [];
  for (const name of Object.keys(BACKENDS)) {
    await fresh(name, async (env, page) => {
      await importFiles(page, sample());
      views.push(await page.evaluate(async () => [await window.archive.listNights(),
        await window.archive.getTrend({}, ['usage', 'apnea', 'hypopnea', 'mean:Press.2s', 'mean:Leak.2s', 'mean:RespRate.2s'], {excludeZeros: true})]));
    });
  }
  assert.deepStrictEqual(views[1], views[0]);
});

// La notte aperta: ciò che arriva alla pagina, più una finestra di flusso intera.
const openNight = (page, key) => page.evaluate(key => window.archive.getNight(key), key);
const windowOf = (page, label, from, to, pixels, key = '2026-12-20') => page.evaluate(async args => {
  const {lo, hi, extremes, segments} = await window.archive.getSignalWindow(...args);
  return {lo, hi, extremes: extremes && [...extremes], segments: segments?.map(s => ({...s, values: [...s.values]}))};
}, [key, label, START + from * 1000, START + to * 1000, pixels]);
const moment = seconds => START + seconds * 1000;
const TRACTS = [[moment(0), moment(3600)], [moment(4500), moment(9900)], [moment(10800), moment(12600)]];
// Toglie dall'archivio l'originale con quel percorso.
async function lose(env, page, name) {
  if (env.name === 'portatile') {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
    const {sha256} = db.prepare('SELECT sha256 FROM sources WHERE path = ?').get(name);
    db.close();
    fs.rmSync(path.join(env.server.dir, 'sources', sha256));
  } else await page.evaluate(name => new Promise((resolve, reject) => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('sources', 'readwrite'), store = tx.objectStore('sources');
      store.getAll().onsuccess = e => { for (const s of e.target.result) if (s.path === name) store.delete([s.operation, s.path]); };
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), name);
}

both('la notte campione si apre con tratti, eventi e segnali attesi', async (env, page) => {
  await importFiles(page, sample());
  const night = await openNight(page, '2026-12-20');
  assert.deepEqual([night.key, night.usage, night.origin, night.end], ['2026-12-20', 3, moment(0), moment(12600)]);
  assert.deepEqual(night.intervals, TRACTS);
  assert.deepEqual([night.missing, night.gaps], [[], []]);
  assert.deepEqual(night.events.map(e => [(e.time - START) / 1000, e.duration, e.text]), [
    [600, 12, 'Obstructive apnea'], [900, 15, 'Hypopnea'], [1200, 12, 'Obstructive apnea'], [1800, 15, 'Hypopnea'], [2700, 15, 'Hypopnea'],
    [5000, 12, 'Obstructive apnea'], [6000, 15, 'Hypopnea'], [7000, 15, 'Hypopnea'], [11000, 12, 'Obstructive apnea'], [11500, 15, 'Hypopnea']]);
  assert.deepEqual(night.channels.find(c => c.label === 'Flow.40ms'), {label: 'Flow.40ms', unit: 'L/min'});
  assert.equal(night.channels.length, 11);

  // 126 colonne da 100 s: onda quadra tra -30 e 30, vuote quelle delle due lacune.
  const whole = await windowOf(page, 'Flow.40ms', 0, 12600, 126);
  assert.deepEqual([whole.lo, whole.hi], [-30, 30]);
  const empty = whole.extremes.flatMap((v, i) => i % 2 || Number.isFinite(v) ? [] : [i / 2]);
  assert.deepEqual(empty, [...Array(9).keys()].flatMap(i => [36 + i, 99 + i]).sort((a, b) => a - b));
  // Ingrandendo, i campioni: 25 al secondo, positivi nei primi 2 s di ogni 4.
  const near = await windowOf(page, 'Flow.40ms', 4501.8, 4502.12, 800);
  assert.deepEqual(near.segments, [{start: moment(4501.76), dt: 0.04, values: [...Array(6).fill(30), ...Array(5).fill(-30)]}]);
  assert.deepEqual(await page.evaluate(t => window.archive.getSamples('2026-12-20', ['Flow.40ms', 'Press.2s'], t), moment(4502.05)),
    [{time: moment(4502.04), value: -30}, {time: moment(4502), value: 8}]);
  assert.deepEqual(await page.evaluate(t => window.archive.getSamples('2026-12-20', ['Flow.40ms', 'Press.2s'], t), moment(4000)), [null, null]);

  assert.deepEqual(await openNight(page, '2026-12-19'),
    {key: '2026-12-19', usage: 4, intervals: [], origin: null, end: null, vendor: 'ResMed', events: null, partialEvents: false, estimated: false, unsummarized: [], channels: [], missing: [], gaps: [], stats: {}, polar: [], sensors: [], revision: 1});
  assert.match(await openNight(page, '2020-01-01').catch(e => e.message), /non è nell'archivio/);
});

both('un originale mancante si dice, il resto della notte si vede', async (env, page) => {
  await importFiles(page, sample());
  await lose(env, page, `DATALOG/20261220/${stamp(moment(4500))}_BRP.EDF`);
  const night = await openNight(page, '2026-12-20');
  // L'asse e l'uso restano quelli della notte importata.
  assert.deepEqual([night.usage, night.origin, night.end, night.intervals], [3, moment(0), moment(12600), TRACTS]);
  assert.deepEqual(night.gaps, [[moment(4500), moment(9900)]]);
  // Nel browser anche l'elenco dei file ha perso la riga: lo si riconosce solo dalle ore scoperte.
  assert.deepEqual(night.missing.map(m => m.path), env.name === 'browser' ? [] : [`DATALOG/20261220/${stamp(moment(4500))}_BRP.EDF`]);
  assert.equal(night.events.length, 10);
  assert.deepEqual([(await windowOf(page, 'Press.2s', 0, 12600, 126)).hi, (await windowOf(page, 'Flow.40ms', 4600, 9000, 126)).hi], [10, null]);
});

only('portatile', 'riaprendo la notte si ritenta l\'originale che mancava', async (env, page) => {
  await importFiles(page, sample());
  const folder = path.join(env.server.dir, 'sources');
  const kept = fs.readdirSync(folder).map(name => [name, fs.readFileSync(path.join(folder, name))]);
  await lose(env, page, `DATALOG/20261220/${stamp(moment(4500))}_BRP.EDF`);
  assert.equal((await openNight(page, '2026-12-20')).missing.length, 1);
  for (const [name, data] of kept) fs.writeFileSync(path.join(folder, name), data);
  const night = await openNight(page, '2026-12-20');
  assert.deepEqual([night.missing, night.gaps], [[], []]);
});

both('senza il file degli eventi l\'elenco non è vuoto: non si sa', async (env, page) => {
  await importFiles(page, sample());
  await lose(env, page, `DATALOG/20261220/${stamp(START)}_EVE.EDF`);
  const night = await openNight(page, '2026-12-20');
  assert.deepEqual([night.events, night.gaps], [null, []]);
  assert.equal(night.channels.length, 11);
});

both('annullare ferma la lettura e non lascia notti a metà', async (env, page) => {
  await importFiles(page, sample());
  const outcome = await page.evaluate(async () => {
    const controller = new AbortController(), pending = window.archive.getNight('2026-12-20', controller.signal).then(() => 'letta', e => e.name);
    controller.abort();
    return pending;
  });
  assert.equal(outcome, 'AbortError');
  assert.equal(await page.evaluate(() => window.archive.getSignalWindow('2026-12-20', 'Flow.40ms', 0, 1, 1, AbortSignal.abort()).then(() => 'letta', e => e.name)), 'AbortError');
  assert.equal((await openNight(page, '2026-12-20')).channels.length, 11);
});

both('la memoria tiene le ultime notti e un import da un\'altra scheda la rinnova', async (env, page) => {
  // Due notti da quasi 24 ore: 35 MB di campioni ciascuna, insieme oltre il limite.
  const long = day => { const start = Date.UTC(2026, 11, day, 12); return {path: `DATALOG/202612${day}/${stamp(start)}_BRP.edf`, data: therapyFile('BRP', 0, start, 86340)}; };
  await importFiles(page, [long(17), long(18), pld(20)]);
  await page.evaluate(() => {
    window.loaded = 0;
    const read = Blob.prototype.arrayBuffer, get = window.fetch;
    Blob.prototype.arrayBuffer = function () { window.loaded++; return read.call(this); };
    window.fetch = (url, ...rest) => { if (String(url).includes('/source?')) window.loaded++; return get(url, ...rest); };
  });
  const loads = async key => {
    const before_ = await page.evaluate(() => window.loaded);
    await openNight(page, key);
    return await page.evaluate(() => window.loaded) - before_;
  };
  assert.deepEqual([await loads('2026-12-17'), await loads('2026-12-20'), await loads('2026-12-17')], [1, 1, 0]);
  // La 18 fa uscire prima la 20, usata meno di recente, poi la 17.
  assert.deepEqual([await loads('2026-12-18'), await loads('2026-12-18'), await loads('2026-12-20'), await loads('2026-12-17')], [1, 0, 1, 1]);

  assert.equal((await windowOf(page, 'Press.2s', 0, 60, 800)).hi, 6);
  const other = await open(env);
  await importFiles(other, [{path: pld(20).path, data: therapyFile('PLD', 0, START, 120, {'Press.2s': 9})}]);
  assert.equal((await openNight(page, '2026-12-20')).end, moment(120));
  assert.equal((await windowOf(page, 'Press.2s', 0, 120, 800)).hi, 9);
});

both('con uno solo dei due file degli eventi l\'elenco è dichiarato incompleto', async (env, page) => {
  const second = {path: `DATALOG/20261220/${stamp(moment(7200))}_EVE.edf`, data: writeEVE({start: moment(7200), events: [{onset: 60, duration: 10, text: 'Hypopnea'}]})};
  await importFiles(page, [...sample(), second]);
  const whole = await openNight(page, '2026-12-20');
  assert.deepEqual([whole.events.length, whole.partialEvents], [11, false]);
  await lose(env, page, second.path.toUpperCase());
  // Una pagina nuova: l'elenco dei file si rilegge.
  const night = await openNight(await open(env), '2026-12-20');
  assert.deepEqual([night.events.length, night.partialEvents], [10, true]);
});

both('una lettura iniziata prima di un import non rimette in memoria la notte vecchia', async (env, page) => {
  await importFiles(page, [pld(20)]);
  await page.evaluate(() => {
    const gate = new Promise(resolve => { window.release = resolve; }), read = Blob.prototype.arrayBuffer, get = window.fetch;
    let first = true;
    const wait = () => { if (!first) return undefined; first = false; window.stuck = true; return gate; };
    Blob.prototype.arrayBuffer = async function () { const bytes = await read.call(this); await wait(); return bytes; };
    window.fetch = async (url, ...rest) => { const response = await get(url, ...rest); if (String(url).includes('/source?')) await wait(); return response; };
    window.early = window.archive.getNight('2026-12-20');
  });
  await page.waitForFunction(() => window.stuck);
  await importFiles(await open(env), [{path: pld(20).path, data: therapyFile('PLD', 0, START, 120, {'Press.2s': 9})}]);
  assert.equal((await openNight(page, '2026-12-20')).end, moment(120));
  await page.evaluate(() => { window.release(); return window.early; });
  assert.equal((await windowOf(page, 'Press.2s', 0, 60, 800)).hi, 9);
});

const PHILIPS_DAY = Date.UTC(2024, 0, 1, 22);
for (const ds2 of [false, true]) both(`una scheda Philips DreamStation ${ds2 ? 2 : 1} si importa e si riapre`, async (env, page) => {
  const card = philipsCard({ds2});
  const {result} = await importFiles(page, card);
  assert.deepEqual(result, {added: 1, updated: 0, excluded: 0, saved: 4, replaced: 0, present: 0, ignored: 0, empty: 0, errors: []});
  const {sources, catalog: [night], meta} = await env.dump(page);
  assert.match(meta.find(m => m.revision).device, ds2 ? /^Philips DreamStation 2 520X150C$/ : /^Philips DreamStation 500X150$/);
  assert.deepEqual(sources.map(s => s.path).sort(), [...['001', '002', '005'].map(e => 'P0/0000002A.' + (ds2 ? 'B' + e.slice(1) : e)), ds2 ? 'PROP.BIN' : 'PROP.TXT']);
  // Gli originali restano com'erano, cifrati compresi.
  for (const s of sources) {
    assert.equal(s.actual, createHash('sha256').update(card.find(f => f.path.endsWith(s.path)).data).digest('hex'));
    assert.equal(s.reader, 'prs1-f0v6-v2');
  }
  assert.deepEqual([night.key, night.events, night.channels['PRS1.TotalLeak'].all.mean], ['2024-01-01', {apnea: 1, hypopnea: 1}, 30]);
  assert.ok(Math.abs(night.usage - 1 / 30) < 1e-12);

  const again = await open(env), opened = await again.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual([opened.origin, opened.end, opened.missing, opened.gaps, opened.partialEvents, opened.estimated], [PHILIPS_DAY, PHILIPS_DAY + 120000, [], [], false, false]);
  assert.deepEqual(opened.events.map(e => [(e.time - PHILIPS_DAY) / 1000, e.duration, e.text]), [[23, 0, 'Obstructive apnea'], [87, 0, 'Hypopnea'], [100, 8, 'Periodic breathing']]);
  assert.deepEqual(await again.evaluate(t => window.archive.getSamples('2024-01-01', ['PRS1.Pressure', 'PRS1.TotalLeak', 'PRS1.Flow'], t), PHILIPS_DAY + 59700),
    [{time: PHILIPS_DAY, value: 8}, {time: PHILIPS_DAY, value: 20}, {time: PHILIPS_DAY + 59800, value: -20}]);
});

both('Philips: la sola cartella dell\'apparecchio vale come la scheda intera', async (env, page) => {
  await importFiles(page, philipsCard());
  const before_ = await env.dump(page);
  const inner = philipsCard().map(f => ({...f, path: f.path.replace(DEVICE, 'SYNTHETIC-DEVICE/')}));
  assert.deepEqual((await importFiles(page, inner)).result, {added: 0, updated: 0, excluded: 0, saved: 0, replaced: 0, present: 4, ignored: 0, empty: 0, errors: []});
  assert.deepStrictEqual(await env.dump(page), before_);
});

both('Philips: senza gli eventi di una sessione il conteggio non si sa, quando arrivano sì', async (env, page) => {
  const more = [['0000002B', '001', laterSummary]];
  await importFiles(page, philipsCard({more}));
  assert.equal((await catalog(env, page))[0].events, null);
  let night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual([night.events.length, night.partialEvents, night.intervals.length], [3, true, 2]);
  // Il flusso della seconda sessione non c'è mai stato: non è un dato perso.
  assert.deepEqual(night.gaps, []);
  const {result} = await importFiles(page, philipsCard({more: [...more, ['0000002B', '002', events(later)]]}));
  assert.deepEqual([result.saved, result.present, result.updated], [1, 5, 1]);
  assert.deepEqual((await catalog(env, page))[0].events, {apnea: 2, hypopnea: 2});
  night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual([night.events.length, night.partialEvents], [6, false]);
});

both('Philips: notte con il solo riepilogo, e notte senza riepilogo', async (env, page) => {
  await importFiles(page, philipsCard({without: ['002', '005']}));
  let night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual([night.channels, night.events, night.gaps, night.estimated], [[], null, [], false]);
  assert.equal(night.intervals.length, 1);
  await importFiles(page, philipsCard({more: [['0000002C', '005', flow(60, {start: PHILIPS_DAY / 1000 + 86400, id: 44})]]}));
  night = await page.evaluate(() => window.archive.getNight('2024-01-02'));
  assert.deepEqual([night.channels.map(c => c.label), night.events, night.estimated], [['PRS1.Flow'], null, true]);
});

both('Philips: un file guasto si segnala e non ferma gli altri', async (env, page) => {
  const card = philipsCard();
  card[2].data[card[2].data.length - 6] ^= 1;
  const {result} = await importFiles(page, card);
  assert.deepEqual([result.added, result.saved, result.errors.map(e => e.path)], [1, 3, ['P0/0000002A.002']]);
  assert.match(result.errors[0].message, /CRC/);
  assert.equal((await catalog(env, page))[0].events, null);
});

both('Philips: senza PROP, incoerente, di un altro apparecchio o mescolata non entra niente', async (env, page) => {
  const refused = async files => { const {code, message} = await importFiles(page, files); return [code, message]; };
  const card = philipsCard(), ds2 = philipsCard({ds2: true});
  const [code, message] = await refused(card.slice(1));
  assert.equal(code, 'PHILIPS');
  assert.match(message, /PROP\.TXT/);
  assert.equal((await refused([card[0], ...ds2.slice(1)]))[0], 'PHILIPS');
  assert.equal((await refused([text(DEVICE + 'PROP.TXT', 'F=5\n'), ...card.slice(1)]))[0], 'PHILIPS');
  assert.equal((await refused([...card, {...philipsCard({serial: 'ALTRO'})[0], path: 'P-SERIES/ALTRO/PROP.TXT'}]))[0], 'TWO_DEVICES');
  assert.equal((await env.dump(page)).sources.length, 0);
  // Un archivio ResMed senza numero di serie resta ResMed, e viceversa.
  await importFiles(page, sample());
  const before_ = await env.dump(page);
  assert.equal((await refused(card))[0], 'OTHER_DEVICE');
  assert.deepStrictEqual(await env.dump(page), before_);
});

both('Philips: in un archivio Philips non entra un\'altra scheda', async (env, page) => {
  await importFiles(page, philipsCard());
  for (const files of [sample(), philipsCard({serial: 'ALTRO'})]) assert.equal((await importFiles(page, files)).code, 'OTHER_DEVICE');
  assert.equal((await env.dump(page)).sources.length, 4);
});

only('browser', 'Philips: un flusso sparito dopo l\'import si dice', async (env, page) => {
  await importFiles(page, philipsCard());
  await page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('sources', 'readwrite'), store = tx.objectStore('sources');
      store.getAllKeys().onsuccess = e => store.delete(e.target.result.find(([, path]) => path.endsWith('.005')));
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }));
  const night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual(night.gaps, [[PHILIPS_DAY, PHILIPS_DAY + 120000]]);
});

const near = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} invece di ${expected}`);
const settings = (page, key) => page.evaluate(key => window.archive.getSettings(key), key);

both('le statistiche della notte campione sono quelle verificate', async (env, page) => {
  await importFiles(page, sample());
  const {stats} = await openNight(page, '2026-12-20'), press = stats['Press.2s'], flow = stats['Flow.40ms'];
  for (const [actual, expected] of [[press.all.min, 6], [press.all.med, 8], [press.all.p95, 10], [press.all.mean, 23 / 3], [stats['Leak.2s'].all.mean, 6], [flow.all.min, -30], [flow.all.p995, 30], [flow.all.mean, 0]])
    near(actual, expected, 'statistica');
  assert.deepEqual([press.unit, stats['Leak.2s'].unit, stats['TidVol.2s'].unit], ['cmH2O', 'L/min', 'mL']);
  assert.ok(stats['RespRate.2s'].withoutZeros);
  assert.deepEqual((await openNight(page, '2026-12-19')).stats, {});
});

both('le impostazioni vengono dallo STR del giorno, anche per una notte con solo riepilogo', async (env, page) => {
  assert.equal((await importFiles(page, [str([240, 180]), pld(20), pld(21)])).result.added, 3);
  for (const [key, minutes] of [['2026-12-19', 240], ['2026-12-20', 180]]) {
    const got = await settings(page, key);
    assert.deepEqual(got.settings, {Mode: 7, 'S.AV.EPAP': 6, 'S.AV.MinPS': 3, 'S.AV.MaxPS': 12});
    assert.deepEqual([got.vendor, got.summary.Duration], ['ResMed', minutes]);
  }
  // Una copia dello STR nella stessa cartella: vale quella del catalogo.
  await importFiles(page, [{path: 'STR(1).edf', data: summaryFile(DAYS, [111])}]);
  assert.deepEqual([(await settings(page, '2026-12-19')).summary.Duration, (await nights(page))[0].usage], [240, 4]);
  // Lo STR non ha quel giorno: non si sa.
  assert.equal(await settings(page, '2026-12-21'), null);
  // Lo STR nuovo non ha più il 19: vale quello di prima, e il 20 si aggiorna.
  await importFiles(page, [{path: 'STR.edf', data: summaryFile(DAYS + 86400000, [200, 100])}]);
  const minutes = async key => (await settings(page, key)).summary.Duration;
  assert.deepEqual([await minutes('2026-12-19'), await minutes('2026-12-20'), await minutes('2026-12-21')], [240, 200, 100]);
});

only('portatile', 'uno STR perso si nomina, la notte si apre', async (env, page) => {
  await importFiles(page, sample());
  const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
  const {sha256} = db.prepare("SELECT sha256 FROM sources WHERE path = 'STR.EDF'").get();
  db.close();
  fs.rmSync(path.join(env.server.dir, 'sources', sha256));
  assert.deepEqual((await openNight(page, '2026-12-20')).missing, []);
  assert.match(await settings(page, '2026-12-20').then(() => 'letto', e => e.message), /STR\.EDF/);
});

both('Philips: impostazioni di ogni sessione, valgono quelle dell\'ultima', async (env, page) => {
  await importFiles(page, philipsCard({more: [['0000002B', '001', laterSummary]]}));
  const got = await settings(page, '2024-01-01');
  assert.deepEqual([got.vendor, got.settings], ['Philips', {Mode: 'AutoCPAP', MinPressure: 6, MaxPressure: 14}]);
  assert.deepEqual(got.sessions.map(s => [s.id, s.start - PHILIPS_DAY, s.settings.Mode]), [[42, 0, 'CPAP'], [43, 3600000, 'AutoCPAP']]);
  assert.deepEqual(got.sessions[1].rawSettings, {'0x00': [2], '0x0d': [60, 140]});
});

both('Philips: una sessione senza riepilogo si vede e si dice', async (env, page) => {
  await importFiles(page, philipsCard({more: [['0000002B', '002', events(later)]]}));
  let night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.equal((await catalog(env, page))[0].events, null);
  const [from, to] = [PHILIPS_DAY + 3600000, PHILIPS_DAY + 3720000];
  assert.deepEqual([night.intervals, night.origin, night.end, night.unsummarized, night.estimated], [[[PHILIPS_DAY, PHILIPS_DAY + 120000]], PHILIPS_DAY, to, [[from, to]], false]);
  // Riepilogo con uso zero e flusso di un'altra sessione: l'asse è quello del flusso.
  const day = PHILIPS_DAY + 2 * 86400000, zero = chunk(1, [[0, [2]], [2, [5, 0, 0, 0, 0, 0, 0, 0, 0]]], {start: day / 1000, id: 50});
  await importFiles(page, philipsCard({more: [['00000032', '001', zero], ['00000033', '005', flow(60, {start: day / 1000 + 600, id: 51})]]}));
  night = await page.evaluate(() => window.archive.getNight('2024-01-03'));
  assert.deepEqual([night.usage, night.origin, night.end, night.unsummarized], [0, day + 600000, day + 660000, [[day + 600000, day + 660000]]]);
});

only('portatile', 'Philips: un riepilogo perso dopo l\'import si nomina e l\'uso resta', async (env, page) => {
  // Maschera indossata dal decimo secondo: i primi 10 s di eventi non sono "senza riepilogo".
  const card = philipsCard();
  card[1].data = summary({on: 10, use: 110});
  await importFiles(page, card);
  fs.rmSync(path.join(env.server.dir, 'sources', createHash('sha256').update(card[1].data).digest('hex')));
  const night = await page.evaluate(() => window.archive.getNight('2024-01-01'));
  assert.deepEqual([night.missing.map(m => m.path), night.estimated, night.unsummarized, night.partialEvents], [['P0/0000002A.001'], false, [], true]);
  // Una notte stimata resta tale se si perdono gli eventi, e non elenca i tratti: il riepilogo manca per tutta.
  const start = PHILIPS_DAY / 1000 + 86400, lost = events({start, id: 60});
  await importFiles(page, philipsCard({more: [['0000003C', '002', lost], ['0000003C', '005', flow(118, {start, id: 60})]]}));
  const estimated = () => page.evaluate(() => window.archive.getNight('2024-01-02').then(n => [n.missing.length, n.estimated, n.unsummarized]));
  assert.deepEqual(await estimated(), [0, true, []]);
  fs.rmSync(path.join(env.server.dir, 'sources', createHash('sha256').update(lost).digest('hex')));
  await page.reload();
  const again = await open(env);
  assert.deepEqual(await again.evaluate(() => window.archive.getNight('2024-01-02').then(n => [n.missing.length, n.estimated, n.unsummarized])), [1, true, []]);
});

const analyze = page => page.evaluate(async () => {
  const seen = [];
  await window.archive.analyzeGlasgow(night => seen.push(night));
  return seen;
});
const glasgow = page => page.evaluate(() => window.archive.getGlasgow().then(rows => rows.sort((a, b) => a.key < b.key ? -1 : 1)));
const keys = list => list.map(n => n.key);

// Conta le letture di originali fatte dalla pagina.
async function reads(env, page) {
  if (env.name === 'portatile') {
    let count = 0;
    page.on('request', request => { if (request.method() === 'GET' && request.url().includes('/source?')) count++; });
    return async () => count;
  }
  await page.evaluate(() => {
    window.reads = 0;
    const get = IDBObjectStore.prototype.get;
    IDBObjectStore.prototype.get = function (...args) { if (this.name === 'sources') window.reads++; return get.apply(this, args); };
  });
  return () => page.evaluate(() => window.reads);
}

both('Glasgow si calcola dalla notte più recente, si salva e alla riapertura non rilegge nulla', async (env, page) => {
  await importFiles(page, [str([240]), brp(20), brp(21, 1), pld(22)]);
  assert.deepEqual(await glasgow(page), []);
  const seen = await analyze(page);
  assert.deepEqual(keys(seen), ['2026-12-21', '2026-12-20']);
  assert.deepStrictEqual(seen.map(n => n.result), [expected(brp(21, 1)), expected(brp(20))]);
  assert.equal(seen[0].result.status, 'ok');
  await page.close();
  const again = await open(env), count = await reads(env, again);
  assert.deepStrictEqual(await glasgow(again), [expected(brp(20)), expected(brp(21, 1))]);
  assert.deepEqual(await analyze(again), []);
  assert.equal(await count(), 0);
});

both('un flusso nuovo ricalcola solo la sua notte, gli altri file nessuna', async (env, page) => {
  await importFiles(page, [str([240, 180, 100]), brp(20), brp(21), brp(22)]);
  await analyze(page);
  await importFiles(page, [str([240, 180, 130]), pld(21), brp(20), brp(21), brp(22)]);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-20', '2026-12-21', '2026-12-22']);
  assert.deepEqual(await analyze(page), []);
  // Un secondo tratto di flusso nella stessa notte.
  await importFiles(page, [brp(21, 1, 1)]);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-20', '2026-12-22']);
  assert.deepEqual(keys(await analyze(page)), ['2026-12-21']);
  assert.deepStrictEqual((await glasgow(page))[1], expected(brp(21), brp(21, 1, 1)));
  // Lo stesso file con un contenuto diverso.
  await importFiles(page, [brp(20, 2)]);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-21', '2026-12-22']);
});

// Cambia la versione scritta nel risultato di una notte, come dopo un aggiornamento dell'algoritmo.
async function age(env, page, key) {
  if (env.name === 'portatile') {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'));
    db.prepare("UPDATE glasgow SET payload = json_set(payload, '$.version', 'glasgow-9-v0') WHERE key = ?").run(key);
    return db.close();
  }
  await page.evaluate(key => new Promise((resolve, reject) => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('glasgow', 'readwrite'), store = tx.objectStore('glasgow');
      store.get(key).onsuccess = e => store.put({...e.target.result, version: 'glasgow-9-v0'});
      tx.oncomplete = () => { request.result.close(); resolve(); };
      tx.onerror = () => reject(tx.error);
    };
  }), key);
}

both('un algoritmo diverso ricalcola solo i risultati di un\'altra versione', async (env, page) => {
  await importFiles(page, [brp(20), brp(21)]);
  await analyze(page);
  await age(env, page, '2026-12-20');
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-21']);
  assert.deepEqual(keys(await analyze(page)), ['2026-12-20']);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-20', '2026-12-21']);
});

both('un calcolo interrotto riprende dalle notti che mancano', async (env, page) => {
  await importFiles(page, [brp(20), brp(21), brp(22)]);
  await page.evaluate(() => window.archive.analyzeGlasgow(() => { throw Error('chiusa'); }).catch(() => {}));
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-22']);
  assert.deepEqual(keys(await analyze(page)), ['2026-12-21', '2026-12-20']);
});

both('un import concluso durante il calcolo non lascia un risultato sul flusso di prima', async (env, page) => {
  await importFiles(page, [brp(20), brp(21)]);
  const outcome = await page.evaluate(async files => {
    let first = true;
    return window.archive.analyzeGlasgow(async () => {
      if (!first) return;
      first = false;
      await window.archive.importSources(window.toFiles(files));
    }).then(() => 'finito', e => e.code);
  }, encode([brp(20, 1)]));
  assert.equal(outcome, 'CONFLICT');
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-21']);
  await analyze(page);
  assert.deepStrictEqual((await glasgow(page))[0], expected(brp(20, 1)));
});

// Il dettaglio per respiro della notte fatta da questi file, dal motore già confrontato con la v1.
const breaths = (...files) => analyzeChannel(buildNights(files.map((f, i) => ({path: f.path, imported: i,
  parsed: readEDF(Uint8Array.from(f.data).buffer, f.path.split('/').at(-1))}))).nights[0].channels['Flow.40ms']);
const bins = (page, key, start, end, width) => page.evaluate(args => window.archive.getGlasgowBins(...args).then(({revision, ...rest}) => rest), [key, start, end, width]);
const perBreath = (page, key) => page.evaluate(key => window.archive.getGlasgowDetail(key).then(({revision, ...rest}) => rest), key);

both('il dettaglio Glasgow viene dal flusso letto una volta sola, e segue un import', async (env, page) => {
  const start = Date.UTC(2026, 11, 20, 22), end = start + 300000;
  await importFiles(page, [brp(20), pld(22)]);
  const count = await reads(env, page), before = breaths(brp(20));
  assert.deepStrictEqual(await bins(page, '2026-12-20', start, end, 50), {status: 'ok', bins: heatBins(before, start, end, 50)});
  const once = await count();
  assert.deepStrictEqual(await bins(page, '2026-12-20', start + 60000, start + 90000, 8), {status: 'ok', bins: heatBins(before, start + 60000, start + 90000, 8)});
  assert.deepStrictEqual(await perBreath(page, '2026-12-20'), {status: 'ok', stats: breathStats(before)});
  assert.equal(await count(), once);
  await importFiles(page, [brp(20, 2)]);
  assert.deepStrictEqual(await perBreath(page, '2026-12-20'), {status: 'ok', stats: breathStats(breaths(brp(20, 2)))});
  // Una notte di solo PLD.
  const none = {status: 'unavailable', reason: 'High-resolution flow unavailable. Import BRP EDF data.'};
  assert.deepStrictEqual(await perBreath(page, '2026-12-22'), none);
  assert.deepStrictEqual(await bins(page, '2026-12-22', start, end, 5), none);
});

both('con un originale del flusso perso il dettaglio Glasgow non è disponibile', async (env, page) => {
  await importFiles(page, [brp(20), brp(20, 1, 1)]);
  await lose(env, page, brp(20, 1, 1).path.toUpperCase());
  assert.deepStrictEqual(await perBreath(page, '2026-12-20'), {status: 'unavailable', reason: 'Manca una parte del flusso.'});
});

both('un originale del flusso perso non dà un totale parziale, e si ritenta', async (env, page) => {
  await importFiles(page, [brp(20), brp(20, 1, 1), brp(21)]);
  await lose(env, page, brp(20, 1, 1).path.toUpperCase());
  const seen = await analyze(page);
  assert.deepEqual(seen.map(n => [n.key, !!n.error, !!n.result]), [['2026-12-21', false, true], ['2026-12-20', true, false]]);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-21']);
  assert.deepEqual(keys(await analyze(page)), ['2026-12-20']);
});

// Un archivio del browser com'era alla versione 2, con una notte nel catalogo.
const version2 = page => page.evaluate(async () => {
  window.archive.close();
  await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
  await new Promise(resolve => {
    const request = indexedDB.open('sleep-guardian', 2);
    request.onupgradeneeded = () => {
      request.result.createObjectStore('meta', {keyPath: 'id'});
      request.result.createObjectStore('sources', {keyPath: ['operation', 'path']});
      request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
    };
    request.onsuccess = () => { request.result.close(); resolve(); };
  });
});

only('browser', 'un archivio di versione 2 si converte senza toccare il catalogo, o resta com\'era', async (env, page) => {
  await version2(page);
  // Interrotta: l'archivio resta alla versione 2.
  const broken = await page.evaluate(async () => {
    const create = IDBDatabase.prototype.createObjectStore;
    IDBDatabase.prototype.createObjectStore = function () { throw Error('interrotta'); };
    const failed = await (await import('/archive/browser.js')).openArchive().then(() => false, () => true);
    IDBDatabase.prototype.createObjectStore = create;
    return [failed, (await indexedDB.databases()).find(d => d.name === 'sleep-guardian').version];
  });
  assert.deepEqual(broken, [true, 2]);
  const again = await open(env);
  assert.deepEqual(keys(await nights(again)), ['2026-12-20']);
  assert.deepEqual(await glasgow(again), []);
});

only('browser', 'un archivio di versione 3 si converte tenendo catalogo e Glasgow', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 3);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('meta', {keyPath: 'id'});
        request.result.createObjectStore('sources', {keyPath: ['operation', 'path']});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        request.result.createObjectStore('glasgow', {keyPath: 'key'});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual(keys(await nights(again)), ['2026-12-20']);
});

only('browser', 'un archivio di versione 4 si converte tenendo catalogo, Glasgow e registrazioni', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 4);
      request.onupgradeneeded = () => {
        request.result.createObjectStore('meta', {keyPath: 'id'});
        request.result.createObjectStore('sources', {keyPath: ['operation', 'path']});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        request.result.createObjectStore('glasgow', {keyPath: 'key'});
        request.result.createObjectStore('polar', {keyPath: 'id'}).put({id: 'a', night: '2026-12-20', start: 1, hidden: false});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual(keys(await nights(again)), ['2026-12-20']);
  assert.equal((await recordings(again)).length, 1);
});

// La fascia Polar: nove minuti dalle 22 sull'orologio PAP, dentro la notte campione.
const T0 = Date.UTC(2026, 11, 20, 22);
const band = (start = T0 - 3600000, fragments = 9) => writePolar({night: 0, start, fragments, fragmentSeconds: 60, timeZone: 'Europe/Rome'});
const replaced = (files, name, body) => files.map(f => f.path === name ? {path: name, data: Buffer.from(body)} : f);
const polar = (page, method, files, options) => page.evaluate(([method, list, options]) => window.archive[method](window.toFiles(list).map(f => f.file), options)
  .then(result => ({result}), ({code, message}) => ({code, message})), [method, encode(files), options]);
const preview = (page, files, zone = 'Europe/Rome', options = {}) => polar(page, 'previewPolar', files, {zone, ...options});
const attach = (page, files, night = '2026-12-20') => polar(page, 'importPolar', files, {zone: 'Europe/Rome', night});
const recordings = (page, key) => page.evaluate(key => window.archive.getPolar(key), key);
const revisionOf = page => page.evaluate(() => window.archive.getRevision());

both('una registrazione Polar si collega alla notte che sovrappone, da cartella come da ZIP', async (env, page) => {
  await importFiles(page, sample());
  const stored = (await env.dump(page)).sources.length;
  const {result: seen} = await preview(page, band());
  assert.deepEqual(seen, {zone: 'Europe/Rome', start: T0, end: T0 + 540000, shift: {applied: false, offsetNs: '0', originalStartNs: String(BigInt(T0 - 3600000) * 1000000n)},
    change: null, offset: 0, dropped: 0, known: null, night: '2026-12-20', nights: [{key: '2026-12-20', overlapSeconds: 540}]});
  assert.equal(await revisionOf(page), 1);
  assert.equal((await env.dump(page)).sources.length, stored);

  const {result: row, message} = await attach(page, band());
  assert.equal(message, undefined);
  assert.deepEqual(row.summary, {meanHR: 60, meanRMSSD: 32, hrCount: 540, hrvCount: 9, overlapSeconds: 540});
  assert.deepEqual(await recordings(page, '2026-12-20'), [row]);
  assert.deepEqual(await recordings(page, '2026-12-19'), []);
  const sources = (await env.dump(page)).sources;
  // session.json e sei CSV per ciascuno dei nove frammenti.
  assert.equal(sources.length, stored + 55);
  assert.ok(sources.every(s => s.actual === s.sha256));

  // Di nuovo, dallo ZIP: stessa riga, nessun originale in più.
  const zipped = [{path: 'sessione.zip', data: zip(band())}];
  assert.deepEqual((await attach(page, zipped)).result, row);
  assert.equal((await env.dump(page)).sources.length, stored + 55);
});

both('le medie Polar escludono la FC senza contatto e le finestre HRV non usabili', async (env, page) => {
  await importFiles(page, sample());
  const ns = s => String(BigInt(T0 - 3600000 + s * 1000) * 1000000n);
  let files = replaced(band(), '000_hr.csv', `timestamp_unix_ns,hr_bpm,sensor_contact\n${ns(0)},200,false\n${ns(1)},90,true\n`);
  files = replaced(files, '000_hrv.csv', `window_start_unix_ns,window_end_unix_ns,rmssd_candidate_ms,usable_heuristic\n${ns(0)},${ns(60)},500,false\n`);
  const {result: row} = await attach(page, files);
  assert.equal(row.summary.hrCount, 481);
  assert.ok(Math.abs(row.summary.meanHR - (90 + 480 * 60) / 481) < 1e-9);
  assert.equal(row.summary.hrvCount, 8);
  assert.equal(row.summary.meanRMSSD, 32);
});

both('una registrazione che non si salva non lascia niente; nascosta torna reimportandola', async (env, page) => {
  await importFiles(page, sample());
  const stored = (await env.dump(page)).sources.length;
  assert.deepEqual((await preview(page, band(Date.UTC(2026, 6, 1)))).result.nights, []);
  assert.equal((await attach(page, band(), '2026-12-19')).code, 'NO_OVERLAP');
  assert.match((await attach(page, replaced(band(), '008_rr.csv', 'timestamp_unix_ns,rr_ms\n1,x\n'))).message, /Invalid/);
  assert.equal((await env.dump(page)).sources.length, stored);
  assert.equal(await revisionOf(page), 1);

  const {result: row} = await attach(page, band());
  await page.evaluate(id => window.archive.hidePolar(id), row.id);
  assert.deepEqual(await recordings(page), []);
  assert.equal(await revisionOf(page), 3);
  assert.deepEqual((await attach(page, band())).result, row);
  assert.deepEqual(await recordings(page), [row]);
  assert.equal((await env.dump(page)).sources.length, stored + 55);
});

both('dopo una registrazione Polar la stessa SD si reimporta, anche Philips', async (env, page) => {
  await importFiles(page, philipsCard());
  const [{key}] = await nights(page);
  const {message} = await attach(page, band(Date.UTC(2024, 0, 1, 21)), key);
  assert.equal(message, undefined);
  const again = await importFiles(page, philipsCard());
  assert.equal(again.code, undefined, again.message);
  assert.equal(again.result.saved, 0);
});

both('il trend Polar è la media per notte, pesata sui campioni di tutte le registrazioni', async (env, page) => {
  await importFiles(page, sample());
  await attach(page, band());
  const second = band(T0 - 3600000 + 600000, 1).map(f => f.path === '000_hr.csv' ? {path: f.path, data: Buffer.from(String(f.data).replaceAll(',60,true', ',90,true'))} : f);
  await attach(page, second);
  const trend = await page.evaluate(() => window.archive.getTrend({}, ['polar:hr', 'polar:rmssd']));
  assert.deepEqual(trend.units, {'polar:hr': 'bpm', 'polar:rmssd': 'ms'});
  assert.deepEqual(trend.rows[0], {key: '2026-12-19', 'polar:hr': null, 'polar:rmssd': null});
  assert.deepEqual(trend.rows[1], {key: '2026-12-20', 'polar:hr': (540 * 60 + 60 * 90) / 600, 'polar:rmssd': 32});
});

const read = (page, label, from, to) => page.evaluate(async ([label, from, to]) => {
  const found = await window.archive.getSignalWindow('2026-12-20', label, from, to, 100000);
  return found.segments.map(s => ({times: Array.from(s.times), values: Array.from(s.values)}));
}, [label, from, to]);

both('due minuti di ECG sono i campioni originali e aprono solo i blocchi che servono', async (env, page) => {
  await importFiles(page, sample());
  // Un file solo di nove minuti: 70.200 campioni, cinque blocchi da 16.384.
  await attach(page, writePolar({night: 0, start: T0 - 3600000, fragments: 1, fragmentSeconds: 540, timeZone: 'Europe/Rome'}));
  const night = await page.evaluate(() => window.archive.getNight('2026-12-20'));
  assert.deepEqual(night.channels.filter(c => c.label.startsWith('polar:')), [{label: 'polar:ecg', unit: 'µV'}, {label: 'polar:hr', unit: 'bpm'}, {label: 'polar:rr', unit: 'ms'}, {label: 'polar:hrv', unit: 'ms'}]);
  assert.equal(night.polar.length, 1);
  const asked = [];
  env.context.on('request', request => { if (/[?&]at=/.test(request.url())) asked.push(request.url()); });
  const segments = await read(page, 'polar:ecg', T0 + 200000, T0 + 320000);
  assert.equal(segments.length, 1);
  const [{times, values}] = segments;
  // Dal campione 26.000 al 41.600, uno in più per lato.
  assert.equal(values.length, 15603);
  assert.deepEqual(values, Array.from({length: 15603}, (_, i) => S.sample(0, 'ecg', 25999 + i)));
  assert.ok(Math.abs(times[1] - (T0 + 200000)) < 0.001);
  if (env.name === 'portatile') assert.equal(asked.length, 2);
  const [sample_, none] = await page.evaluate(t => window.archive.getSamples('2026-12-20', ['polar:hr', 'polar:ecg'], t), T0 + 600000)
    .then(async far => [await page.evaluate(t => window.archive.getSamples('2026-12-20', ['polar:hr'], t), T0 + 200400), far]);
  assert.deepEqual(sample_, [{time: T0 + 200000, value: 60}]);
  assert.deepEqual(none, [null, null]);
});

only('browser', 'un errore momentaneo sulle righe Polar non blocca le notti', async (env, page) => {
  await importFiles(page, sample());
  await attach(page, band());
  const failed = await page.evaluate(async () => {
    const all = IDBObjectStore.prototype.getAll;
    IDBObjectStore.prototype.getAll = function (...args) { if (this.name === 'polar') { IDBObjectStore.prototype.getAll = all; throw Error('intoppo'); } return all.apply(this, args); };
    return window.archive.getNight('2026-12-20').then(() => false, () => true);
  });
  assert.equal(failed, true);
  assert.equal((await page.evaluate(() => window.archive.getNight('2026-12-20'))).polar.length, 1);
});

const call = (page, method, ...args) => page.evaluate(([method, args]) => window.archive[method](...args)
  .then(result => ({result}), ({code, message}) => ({code, message})), [method, args]);
const exclude = (page, key) => call(page, 'excludeNight', key);
const restore = (page, key) => call(page, 'restoreNight', key);
const excluded = page => page.evaluate(() => window.archive.getExcluded());

both('una notte esclusa sparisce, resta esclusa rileggendo lo STR comune e al ripristino è aggiornata', async (env, page) => {
  const first = [str([240, 180, 100]), pld(20), pld(21)], later = [str([240, 200, 100]), pld(20), pld(21)];
  await importFiles(page, first);
  const all = await nights(page), stored = await env.dump(page);
  assert.equal((await exclude(page, '2026-12-20')).code, undefined);
  assert.deepEqual(await excluded(page), ['2026-12-20']);
  const kept = all.filter(n => n.key !== '2026-12-20');
  assert.deepEqual(await nights(page), kept);
  const trend = await page.evaluate(() => window.archive.getTrend({}, ['usage']));
  assert.deepEqual(keys(trend.rows), keys(kept));
  assert.equal((await call(page, 'getNight', '2026-12-20')).code, 'NO_NIGHT');
  // Originali e catalogo non si toccano.
  const after = await env.dump(page);
  assert.deepStrictEqual([after.sources, after.catalog], [stored.sources, stored.catalog]);
  // Escludere di nuovo, per esempio da una scheda rimasta aperta, o ripristinare ciò che non è escluso non scrive.
  assert.equal((await exclude(page, '2027-01-01')).code, 'NO_NIGHT');
  const revision = await revisionOf(page);
  assert.equal((await exclude(page, '2026-12-20')).code, undefined);
  await restore(page, '2026-12-21');
  assert.equal(await revisionOf(page), revision);

  const {result} = await importFiles(page, later);
  assert.deepEqual([result.added, result.updated, result.excluded, result.saved], [0, 0, 1, 1]);
  assert.deepEqual(await nights(page), kept);
  assert.equal((await restore(page, '2026-12-20')).code, undefined);
  assert.deepEqual(await excluded(page), []);
  assert.deepStrictEqual(await catalog(env, page), await once(env.name, later));
});

both('Philips: esclusa una notte, l\'altra che usa gli stessi file resta intera', async (env, page) => {
  const start = Date.UTC(2024, 0, 2, 12) / 1000 - 60;
  const card = [philipsCard()[0], ...[['001', summary({on: 0, use: 120, start})], ['002', events({start})], ['005', flow(120, {start})]]
    .map(([ext, data]) => ({path: `${DEVICE}P0/0000002A.${ext}`, data}))];
  await importFiles(page, card);
  assert.deepEqual(keys(await nights(page)), ['2024-01-01', '2024-01-02']);
  const read = () => page.evaluate(() => window.archive.getNight('2024-01-02').then(({revision, ...night}) => night));
  const before_ = await read();
  assert.ok(before_.events.length > 0 && before_.channels.length > 0 && before_.usage > 0);
  // La sessione del riepilogo è a cavallo: un minuto per notte.
  assert.deepEqual((await nights(page)).map(n => n.intervals), [[[(start) * 1000, (start + 60) * 1000]], [[(start + 60) * 1000, (start + 120) * 1000]]]);
  await exclude(page, '2024-01-01');
  assert.deepStrictEqual(await read(), before_);
  assert.deepEqual(keys(await nights(page)), ['2024-01-02']);
});

both('una notte esclusa in un\'altra scheda non si apre più, e la sua registrazione Polar sparisce e torna', async (env, page) => {
  await importFiles(page, sample());
  await attach(page, band());
  const other = await open(env);
  assert.equal((await call(other, 'getNight', '2026-12-20')).code, undefined);
  await exclude(page, '2026-12-20');
  assert.equal((await call(other, 'getNight', '2026-12-20')).code, 'NO_NIGHT');
  assert.deepEqual(await recordings(other), []);
  assert.deepEqual((await preview(other, band())).result.nights, []);
  await restore(page, '2026-12-20');
  assert.equal((await recordings(other)).length, 1);
  assert.equal((await call(other, 'getNight', '2026-12-20')).result.polar.length, 1);
});

both('escludere durante il calcolo di Glasgow scarta il risultato in ritardo, le altre notti si completano', async (env, page) => {
  await importFiles(page, [brp(20), brp(21), brp(22)]);
  const outcome = await page.evaluate(() => {
    let first = true;
    return window.archive.analyzeGlasgow(async () => {
      if (!first) return;
      first = false;
      await window.archive.excludeNight('2026-12-21');
    }).then(() => 'finito', e => e.code);
  });
  assert.equal(outcome, 'CONFLICT');
  assert.deepEqual(keys(await analyze(page)), ['2026-12-20']);
  assert.deepEqual(keys(await glasgow(page)), ['2026-12-20', '2026-12-22']);
});

both('di due esclusioni partite dalla stessa revisione la seconda riceve un conflitto', async (env, page) => {
  await importFiles(page, sample());
  const outcome = await page.evaluate(async () => {
    // Senza il blocco tra schede resta solo il controllo della revisione.
    navigator.locks.request = (name, run) => run();
    const done = await Promise.allSettled(['2026-12-19', '2026-12-20'].map(key => window.archive.excludeNight(key)));
    return [done.map(d => d.reason?.code ?? 'ok').sort(), (await window.archive.getExcluded()).length, await window.archive.getRevision()];
  });
  assert.deepEqual(outcome, [['CONFLICT', 'ok'], 1, 2]);
});

only('portatile', 'un import concluso non risulta fallito se dopo il server non risponde più sulle escluse', async (env, page) => {
  let committed = false;
  page.on('request', request => { if (request.url().endsWith('/commit')) committed = true; });
  await page.route('**/api/excluded', route => committed ? route.abort() : route.continue());
  const {result, code} = await importFiles(page, sample());
  assert.deepEqual([code, result?.added], [undefined, 2]);
});

const NIGHT = '2026-12-20';
// Le note come le scrive la pagina: gli allegati nuovi sono File, quelli già salvati le voci ricevute.
const save = (page, change, expected = 0) => page.evaluate(([change, expected]) => {
  const media = change.media.map(m => m.data === undefined ? m
    : new File([Uint8Array.from(atob(m.data), c => c.charCodeAt(0))], m.name, {type: m.type}));
  return window.archive.saveAnnotation({...change, media}, expected)
    .then(result => ({result}), ({code, message}) => ({code, message}));
}, [change, expected]);
const notes = (page, key = NIGHT) => page.evaluate(key => window.archive.getAnnotations(key), key);
const bytes = (page, media) => page.evaluate(media => window.archive.loadMedia(media)
  .then(async blob => ({type: blob.type, data: btoa(Array.from(new Uint8Array(await blob.arrayBuffer()), c => String.fromCharCode(c)).join(''))}),
    ({code}) => ({code})), media);
const PHOTO = {name: 'foto.jpg', type: 'image/jpeg', data: markers()[0].media[0].data.toString('base64')};
const note = (extra = {}) => ({id: crypto.randomUUID(), night: NIGHT, start: T0 + 60000, end: T0 + 60000, title: 'Sintetico', text: '', media: [], ...extra});
const sampleNotes = () => markers().map(m => note({start: m.time, end: m.time, title: m.title, text: m.note,
  media: m.media.map(f => ({name: f.name, type: f.type, data: f.data.toString('base64')}))}));

both('le note della notte campione si rileggono uguali, con gli allegati identici byte per byte', async (env, page) => {
  await importFiles(page, sample());
  const written = sampleNotes();
  for (const change of [...written].reverse()) assert.equal((await save(page, change)).code, undefined);
  await page.close();
  await env.restart?.();
  const again = await open(env), read = await notes(again);
  assert.deepEqual(read.map(({id, start, end, title, text, revision}) => ({id, start, end, title, text, revision})),
    written.map(({id, start, end, title, text}) => ({id, start, end, title, text, revision: 1})));
  for (const [i, saved] of read.entries()) {
    assert.deepEqual(saved.media.map(m => m.name), written[i].media.map(m => m.name));
    for (const [j, media] of saved.media.entries())
      assert.deepEqual(await bytes(again, media), {type: written[i].media[j].type, data: written[i].media[j].data});
  }
  assert.deepEqual(await notes(again, '2026-12-19'), []);
});

both('una nota si modifica e si rimuove sulla sua revisione: due schede sulla stessa nota vanno in conflitto', async (env, page) => {
  await importFiles(page, sample());
  const first = (await save(page, note({media: [PHOTO]}))).result, second = (await save(page, note({start: T0, end: T0 + 120000}))).result;
  assert.deepEqual([first.revision, second.revision], [1, 1]);
  const other = await open(env);
  assert.equal((await save(page, {...first, title: 'Qui'}, 1)).result.revision, 2);
  assert.equal((await save(other, {...first, title: 'Là'}, 1)).code, 'CONFLICT');
  assert.equal((await save(other, {...second, title: 'Altra'}, 1)).result.revision, 2);
  assert.equal((await call(other, 'removeAnnotation', first.id, 1)).code, 'CONFLICT');
  assert.equal((await call(other, 'removeAnnotation', first.id, 2)).code, undefined);
  assert.deepEqual((await notes(page)).map(n => n.title), ['Altra']);
  assert.equal((await bytes(page, first.media[0])).code, 'MEDIA_LOST');
});

both('una risposta persa e un nuovo tentativo lasciano una nota sola', async (env, page) => {
  await importFiles(page, sample());
  const change = note({media: [PHOTO]});
  assert.equal((await save(page, change)).result.revision, 1);
  assert.equal((await save(page, change)).result.revision, 1);
  assert.equal((await notes(page)).length, 1);
  // Un contenuto diverso resta un conflitto.
  assert.equal((await save(page, {...change, title: 'Diverso'})).code, 'CONFLICT');
});

both('un allegato condiviso resta finché una nota lo usa', async (env, page) => {
  await importFiles(page, sample());
  const [a, b] = [(await save(page, note({media: [PHOTO]}))).result, (await save(page, note({media: [PHOTO]}))).result];
  await call(page, 'removeAnnotation', a.id, 1);
  assert.equal((await bytes(page, b.media[0])).data, PHOTO.data);
  await save(page, {...b, media: []}, 1);
  assert.equal((await bytes(page, b.media[0])).code, 'MEDIA_LOST');
});

both('note non valide, troppo grandi o di un tipo diverso non si salvano', async (env, page) => {
  await importFiles(page, sample());
  for (const [change, code] of [[note({night: '2027-01-01'}), 'NO_NIGHT'], [note({end: T0}), 'BAD_NOTE'], [note({start: T0 - 86400000}), 'BAD_NOTE'],
    [note({end: T0 + 86400000}), 'BAD_NOTE'], [note({title: ' ', text: ''}), 'BAD_NOTE'],
    [note({media: [{name: 'a.txt', type: 'text/plain', data: 'eA=='}]}), 'BAD_MEDIA'],
    // Un SVG aperto da solo esegue il suo codice con i dati dell'app.
    [note({media: [{name: 'a.svg', type: 'image/svg+xml', data: 'PHN2Zy8+'}]}), 'BAD_MEDIA']])
    assert.equal((await save(page, change)).code, code, code);
  assert.equal(await page.evaluate(change => window.archive.saveAnnotation({...change,
    media: [new File([new Uint8Array(200 * 1024 * 1024 + 1)], 'grande.mp4', {type: 'video/mp4'})]}, 0).then(() => null, e => e.code), note()), 'TOO_LARGE');
  assert.deepEqual(await notes(page), []);
});

both('una nota può finire al mezzogiorno che chiude il giorno, non dopo', async (env, page) => {
  await importFiles(page, sample());
  const noon = Date.UTC(2026, 11, 21, 12);
  assert.equal((await save(page, note({start: noon - 60000, end: noon}))).code, undefined);
  assert.equal((await save(page, note({end: noon + 1}))).code, 'BAD_NOTE');
});

both('una nota non cambia statistiche, Glasgow e revisione, e non fa fallire un import in corso', async (env, page) => {
  await importFiles(page, [brp(20), brp(21)]);
  await analyze(page);
  const read = () => page.evaluate(async () => [await window.archive.getTrend({}, ['usage', 'apnea']), await window.archive.getGlasgow(), await window.archive.getRevision()]);
  const before_ = await read();
  await save(page, note({media: [PHOTO]}));
  assert.deepStrictEqual(await read(), before_);
  const result = await page.evaluate(([files, change]) => window.archive.importSources(window.toFiles(files), {onProgress: async p => {
    if (p.phase === 'nights' && !p.done) await window.archive.saveAnnotation(change, 0);
  }}), [encode([brp(22)]), note({title: 'Durante'})]);
  assert.equal(result.added, 1);
  assert.equal((await notes(page)).length, 2);
});

both('le note restano dopo reimport e import interrotto, e seguono la propria notte esclusa', async (env, page) => {
  const files = [str([240, 180]), pld(20), pld(21)];
  await importFiles(page, files);
  const saved = [(await save(page, note())).result];
  await importFiles(page, [...files, pld(22)]);
  await page.evaluate(list => { window.archive.importSources(window.toFiles(list), {onProgress: p => {
    if (p.phase === 'nights') { window.stuck = true; return new Promise(() => {}); }
  }}); }, encode([pld(23)]));
  await page.waitForFunction(() => window.stuck);
  await page.close();
  await env.restart?.();
  const again = await open(env);
  await importFiles(again, [pld(23)]);
  assert.deepEqual(await notes(again), saved);
  await exclude(again, '2026-12-21');
  assert.deepEqual(await notes(again), saved);
  await exclude(again, NIGHT);
  assert.deepEqual(await notes(again), []);
  assert.equal((await save(again, note())).code, 'NO_NIGHT');
  await restore(again, NIGHT);
  assert.deepEqual(await notes(again), saved);
});

both('salvare un testo non tocca gli allegati; uno perso o alterato si segnala', async (env, page) => {
  await importFiles(page, sample());
  const first = (await save(page, note({media: [PHOTO]}))).result;
  const requests = [];
  env.context.on('request', request => { if (request.url().includes('/api/media/')) requests.push(request.url()); });
  const touched = await page.evaluate(async change => {
    const seen = [];
    for (const method of ['put', 'get', 'delete']) {
      const real = IDBObjectStore.prototype[method];
      IDBObjectStore.prototype[method] = function (...args) { seen.push(this.name); return real.apply(this, args); };
    }
    await window.archive.saveAnnotation({...change, text: 'Solo testo'}, 1);
    return seen.filter(name => name === 'media');
  }, first);
  assert.deepEqual([touched, requests], [[], []]);
  // Stessa lunghezza, byte diversi: solo l'impronta se ne accorge.
  const [{sha256, size}] = first.media;
  if (env.name === 'browser') await page.evaluate(([sha256, size]) => new Promise(resolve => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('media', 'readwrite');
      tx.objectStore('media').put({sha256, blob: new Blob([new Uint8Array(size)])});
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }), [sha256, size]);
  else fs.writeFileSync(path.join(env.server.dir, 'media', sha256), Buffer.alloc(size));
  assert.equal((await bytes(page, first.media[0])).code, 'MEDIA_LOST');
  if (env.name === 'portatile') {
    fs.rmSync(path.join(env.server.dir, 'media', sha256));
    assert.equal((await bytes(page, first.media[0])).code, 'MEDIA_LOST');
  }
});

only('browser', 'un archivio di versione 5 si converte tenendo le notti escluse', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 5);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of [['meta', 'id'], ['sources', ['operation', 'path']], ['glasgow', 'key'], ['polar', 'id']])
          request.result.createObjectStore(name, {keyPath});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        request.result.createObjectStore('excluded', {keyPath: 'key'}).put({key: '2026-12-19'});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual(await excluded(again), ['2026-12-19']);
  assert.deepEqual(await notes(again), []);
});

// Sensori esterni: sulla notte campione, dalle 22 sull'orologio PAP.
const emg = (options = {}) => writeManifest({start: T0 - 3600000, ...options});
const logger = (options = {}) => writeLogger({start: T0 - 3600000, ...options});
const sensor = (page, files, options) => polar(page, 'importSensor', files, {night: '2026-12-20', ...options});
const look = (page, files, options = {}) => polar(page, 'previewSensor', files, options);
const nightOf = (page, key = '2026-12-20') => page.evaluate(key => window.archive.getNight(key), key);
const window_ = (page, label, start = T0, end = T0 + 1000) => page.evaluate(([label, start, end]) => window.archive.getSignalWindow('2026-12-20', label, start, end, 2000)
  .then(w => w.segments.map(s => ({times: Array.from(s.times), values: Array.from(s.values)}))), [label, start, end]);
const LABEL = 'sensor:mV:EMG massetere';
// L'originale com'è conservato, decompresso.
const original = (env, page, source) => env.name === 'portatile'
  ? (() => {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
    const {sha256} = db.prepare('SELECT sha256 FROM sources WHERE path = ?').get(source);
    db.close();
    return zlib.inflateSync(fs.readFileSync(path.join(env.server.dir, 'sources', sha256)));
  })()
  : page.evaluate(async source => {
    const request = indexedDB.open('sleep-guardian');
    const db = await new Promise(resolve => { request.onsuccess = () => resolve(request.result); });
    const all = await new Promise(resolve => { const found = db.transaction('sources').objectStore('sources').getAll(); found.onsuccess = () => resolve(found.result); });
    db.close();
    const blob = all.find(s => s.path === source).blob;
    return Array.from(new Uint8Array(await new Response(blob.stream().pipeThrough(new DecompressionStream('deflate'))).arrayBuffer()));
  }, source).then(a => Buffer.from(a));

both('un sensore si collega alla notte, e i punti riletti sono quelli del file', async (env, page) => {
  await importFiles(page, sample());
  const stored = (await env.dump(page)).sources.length;
  const {result: seen, message} = await look(page, emg());
  assert.equal(message, undefined);
  assert.deepEqual([seen.kind, seen.night, seen.nights.map(n => n.key), seen.needsStart, seen.known], ['manifest', '2026-12-20', ['2026-12-20'], false, null]);
  assert.deepEqual(seen.channels.map(c => [c.column, c.name, c.unit, c.rate, c.summary.count, c.error]), [['masseter', 'EMG massetere', 'mV', 100, 6, undefined]]);
  assert.equal((await env.dump(page)).sources.length, stored);

  const {result: row} = await sensor(page, emg());
  assert.deepEqual([row.night, row.type, row.channels[0].summary.mean], ['2026-12-20', 'sensor', 1382.5]);
  const sources = (await env.dump(page)).sources;
  // manifest, due CSV e l'indice.
  assert.equal(sources.length, stored + 4);
  assert.ok(sources.every(s => s.actual === s.sha256));
  assert.deepEqual(await original(env, page, `SENSOR/${row.id}/masseter.csv`), emg()[1].data);

  await page.close();
  const again = await open(env);
  const night = await nightOf(again);
  assert.deepEqual(night.channels.filter(c => c.label.startsWith('sensor:')), [{label: LABEL, unit: 'mV'}]);
  assert.deepEqual([night.sensors.length, night.polar.length, night.sensors[0].events.map(e => [e.type, e.time - T0])], [1, 0, [['marcatore', 20]]]);
  assert.deepEqual(await window_(again, LABEL), [{times: [0, 10, 20, 30, 40, 50].map(t => T0 + t), values: [1380, 1381, 1382, 1383, 1384, 1385]}]);
  const [sample_] = await again.evaluate(([t, label]) => window.archive.getSamples('2026-12-20', [label], t), [T0 + 31, LABEL]);
  assert.deepEqual([sample_.time - T0, sample_.value], [30, 1383]);
  // Un file del produttore con il nome dell'indice non lo perde.
  const named = writeManifest({start: T0 - 3000000, id: 'altro', change: m => { m.channels[0].files[0].path = 'index.bin'; return m; }});
  named[1].path = 'index.bin';
  const {result: other} = await sensor(again, named);
  assert.deepEqual(await original(env, again, `SENSOR/${other.id}/index.bin`), named[1].data);
  assert.deepEqual(await recordings(again), []);
  assert.deepEqual((await again.evaluate(() => window.archive.getTrend({}, ['polar:hr']))).rows.map(r => r['polar:hr']), [null, null]);
});

both('un reimport non duplica: un file del logger più lungo aggiorna, la notte si sposta e il nascosto torna', async (env, page) => {
  await importFiles(page, sample());
  const stored = (await env.dump(page)).sources.length;
  const {result: first, message} = await sensor(page, logger());
  assert.equal(message, undefined);
  const revision = await revisionOf(page);
  assert.equal((await sensor(page, logger())).result.id, first.id);
  assert.equal((await env.dump(page)).sources.length, stored + 2);

  const {result: longer} = await sensor(page, logger({samples: 12}));
  assert.deepEqual([longer.id, longer.channels[0].summary.count], [first.id, 12]);
  assert.equal((await nightOf(page)).sensors.length, 1);
  assert.ok(await revisionOf(page) > revision);

  await page.evaluate(id => window.archive.hidePolar(id), first.id);
  assert.deepEqual((await nightOf(page)).sensors, []);
  assert.equal((await sensor(page, logger({samples: 12}))).result.id, first.id);
  assert.equal((await nightOf(page)).sensors.length, 1);
  // Lo stesso file con un altro nome è la stessa registrazione; un altro CSV semplice no.
  const renamed = logger({samples: 12}).map(f => ({...f, path: 'copia.csv'}));
  assert.equal((await look(page, renamed)).result.known.night, '2026-12-20');
  // Un'altra accensione, quindi un'altra ora_mac: è un'altra registrazione.
  assert.equal((await look(page, writeLogger({start: T0 - 3000000}))).result.known, null);
});

both('un sensore che non si salva non lascia niente', async (env, page) => {
  await importFiles(page, sample());
  const stored = (await env.dump(page)).sources.length, revision = await revisionOf(page);
  assert.equal((await sensor(page, writeManifest({start: Date.UTC(2026, 6, 1)}))).code, 'NO_OVERLAP');
  assert.equal((await sensor(page, emg(), {night: '2026-12-19'})).code, 'NO_OVERLAP');
  assert.equal((await sensor(page, logger({anchor: null}))).code, 'SENSOR');
  assert.equal((await sensor(page, emg(), {channels: []})).code, 'SENSOR');
  assert.deepEqual((await look(page, logger({anchor: null}))).result.needsStart, true);
  assert.equal((await env.dump(page)).sources.length, stored);
  assert.equal(await revisionOf(page), revision);
  // Con l'ora scritta a mano si salva, e resta segnata.
  const {result: row} = await sensor(page, logger({anchor: null}), {start: T0 + 5000});
  assert.deepEqual([row.anchor.kind, row.start - T0], ['manual', 5000]);
});

both('con un sensore presente la SD si reimporta, anche Philips, e la notte esclusa torna con lui', async (env, page) => {
  await importFiles(page, philipsCard());
  const [{key}] = await nights(page);
  const {message} = await sensor(page, writeManifest({start: Date.UTC(2024, 0, 1, 21)}), {night: key});
  assert.equal(message, undefined);
  const again = await importFiles(page, philipsCard());
  assert.equal(again.code, undefined, again.message);
  assert.equal(again.result.saved, 0);
  await page.evaluate(key => window.archive.excludeNight(key), key);
  assert.equal((await nightOf(page, key).catch(() => null)), null);
  await page.evaluate(key => window.archive.restoreNight(key), key);
  assert.equal((await nightOf(page, key)).sensors.length, 1);
});

only('browser', 'un archivio di versione 6 si converte tenendo note e registrazioni', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 6);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of [['meta', 'id'], ['sources', ['operation', 'path']], ['glasgow', 'key'], ['polar', 'id'], ['excluded', 'key'], ['media', 'sha256']])
          request.result.createObjectStore(name, {keyPath});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        const notes = request.result.createObjectStore('annotations', {keyPath: 'id'});
        notes.createIndex('night', 'night');
        notes.put({id: 'n', night: '2026-12-20', start: 1, end: 1, title: 'x', text: '', media: [], revision: 1});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual(keys(await nights(again)), ['2026-12-20']);
  assert.equal((await notes(again)).length, 1);
});

// Scarto a mano (SG-23).
const run = (page, method, ...args) => page.evaluate(([method, args]) => window.archive[method](...args)
  .then(result => ({result}), ({code, message}) => ({code, message})), [method, args]);
const shifted = (segments, ms) => segments.map(s => ({times: s.times.map(t => t + ms), values: s.values}));
// Tutto ciò che si vede di una notte, per confrontare prima e dopo.
const seenOf = async (page, shift = 0) => {
  const night = await nightOf(page);
  const windows = {};
  for (const label of ['polar:hr', 'polar:rr', 'polar:hrv', 'polar:ecg', LABEL])
    windows[label] = await read(page, label, T0 + shift + 1000, T0 + shift + 3000);
  return {windows, polar: night.polar.map(r => [r.start, r.end]), sensors: night.sensors.map(r => [r.start, r.end, ...r.events.map(e => e.time)])};
};

both('uno scarto si prova, si conferma, si vede in lettura e si annulla', async (env, page) => {
  await importFiles(page, sample());
  const {result: band_} = await attach(page, band());
  const {result: emg_} = await sensor(page, emg());
  const first = await seenOf(page), sources = (await env.dump(page)).sources, revision = await revisionOf(page);
  const {result: seen} = await run(page, 'previewAlignment', band_.id, 30000);
  assert.deepEqual([seen.start - T0, seen.end - T0, seen.offset, seen.zone, seen.night, seen.nights.map(n => n.key)], [30000, 570000, 30000, 'Europe/Rome', '2026-12-20', ['2026-12-20']]);
  assert.equal(await revisionOf(page), revision);

  for (const id of [band_.id, emg_.id]) assert.equal((await run(page, 'alignRecording', id, {offset: 30000, night: '2026-12-20'})).message, undefined);
  const moved = await seenOf(page, 30000);
  for (const [label, segments] of Object.entries(first.windows)) assert.deepEqual(moved.windows[label], shifted(segments, 30000), label);
  assert.deepEqual(moved.polar, first.polar.map(r => r.map(t => t + 30000)));
  assert.deepEqual(moved.sensors, first.sensors.map(r => r.map(t => t + 30000)));
  const [hr_, emg_sample] = (await run(page, 'getSamples', '2026-12-20', ['polar:hr', LABEL], T0 + 30031)).result;
  assert.deepEqual([hr_.time - T0, emg_sample.time - T0, emg_sample.value], [30000, 30030, 1383]);

  for (const id of [band_.id, emg_.id]) await run(page, 'alignRecording', id, {offset: -0, night: '2026-12-20'});
  assert.deepEqual(await seenOf(page), first);
  assert.deepEqual((await env.dump(page)).sources, sources);
});

both('con uno scarto grande l\'ECG legge i blocchi giusti', async (env, page) => {
  await importFiles(page, sample());
  const {result: row} = await attach(page, writePolar({night: 0, start: T0 - 3600000, fragments: 1, fragmentSeconds: 540, timeZone: 'Europe/Rome'}));
  const before_ = await read(page, 'polar:ecg', T0 + 200000, T0 + 320000);
  await run(page, 'alignRecording', row.id, {offset: 300000, night: '2026-12-20'});
  await nightOf(page);
  assert.deepEqual(await read(page, 'polar:ecg', T0 + 500000, T0 + 620000), shifted(before_, 300000));
});

// La stessa sessione riesportata con 19 secondi già applicati dall'esportatore.
const exported = () => band(T0 - 3600000 + 19000).map(f => {
  if (f.path !== 'session.json') return f;
  const session = JSON.parse(String(f.data)), target = session.start_unix_ns;
  return {path: f.path, data: Buffer.from(JSON.stringify({...session, time_shift_applied: true, time_shift_offset_ns: '19000000000',
    time_shift_source_start_unix_ns: String(BigInt(target) - 19000000000n), time_shift_target_start_unix_ns: target}))};
});

both('il reimport tiene la correzione, e la azzera con avviso se i tempi di partenza cambiano', async (env, page) => {
  await importFiles(page, sample());
  const {result: first} = await attach(page, band());
  await run(page, 'alignRecording', first.id, {offset: 19000, night: '2026-12-20'});
  // Identico, e dopo averla nascosta.
  assert.equal((await attach(page, band())).result.offset, 19000);
  await page.evaluate(id => window.archive.hidePolar(id), first.id);
  assert.deepEqual([(await preview(page, band())).result.offset, (await attach(page, band())).result.offset], [19000, 19000]);

  const {result: zone} = await preview(page, band(), 'Europe/London');
  assert.deepEqual([zone.offset, zone.dropped], [0, 19000]);
  // Riesportata con lo stesso errore già corretto: non si somma due volte.
  const {result: again} = await preview(page, exported());
  assert.deepEqual([again.known, again.offset, again.dropped, again.start - T0, again.shift.offsetNs], [{night: '2026-12-20'}, 0, 19000, 19000, '19000000000']);
  const {result: row} = await attach(page, exported());
  assert.deepEqual([row.id, row.offset, row.start - T0], [first.id, 0, 19000]);
  assert.equal((await nightOf(page)).polar[0].start - T0, 19000);
  // Un file del logger più lungo è la stessa registrazione: la correzione resta.
  const {result: log} = await sensor(page, logger());
  await run(page, 'alignRecording', log.id, {offset: 5000, night: '2026-12-20'});
  const {result: longer} = await sensor(page, logger({samples: 12}));
  assert.deepEqual([longer.id, longer.offset], [log.id, 5000]);
  assert.equal((await nightOf(page)).sensors[0].start - T0, 5000);
});

both('lo scarto permette un import, sposta la notte e non salva ciò che non si sovrappone', async (env, page) => {
  await importFiles(page, [...sample(), pld(21, 600)]);
  // In estate le 21 UTC sono le 23 a Roma.
  const far = Date.UTC(2026, 6, 1, 21);
  assert.deepEqual((await preview(page, band(far))).result.nights, []);
  const july = Date.UTC(2026, 6, 1, 23);
  const {result: seen} = await preview(page, band(far), 'Europe/Rome', {offset: T0 - july});
  assert.deepEqual([seen.night, seen.start - T0, seen.offset], ['2026-12-20', 0, T0 - july]);
  const {result: row} = await polar(page, 'importPolar', band(far), {zone: 'Europe/Rome', night: '2026-12-20', offset: T0 - july});
  assert.equal((await nightOf(page)).polar.length, 1);

  const revision = await revisionOf(page);
  assert.equal((await run(page, 'alignRecording', row.id, {offset: 0, night: '2026-12-20'})).code, 'NO_OVERLAP');
  assert.deepEqual((await run(page, 'previewAlignment', row.id, 0)).result.nights, []);
  assert.equal((await run(page, 'alignRecording', row.id, {offset: null, night: '2026-12-20'})).code, 'OFFSET');
  assert.equal((await run(page, 'previewAlignment', row.id, 1e300)).code, 'OFFSET');
  assert.equal((await run(page, 'alignRecording', 'assente', {offset: 0, night: '2026-12-20'})).code, 'NO_RECORDING');
  assert.equal(await revisionOf(page), revision);

  const {result: moved} = await run(page, 'alignRecording', row.id, {offset: T0 - july + 86400000, night: '2026-12-21'});
  assert.deepEqual([moved.night, moved.summary.overlapSeconds], ['2026-12-21', 540]);
  assert.deepEqual([(await nightOf(page)).polar.length, (await nightOf(page, '2026-12-21')).polar.length], [0, 1]);
  const trend = await page.evaluate(() => window.archive.getTrend({}, ['polar:hr']));
  assert.deepEqual(trend.rows.map(r => [r.key, r['polar:hr']]).slice(1), [['2026-12-20', null], ['2026-12-21', 60]]);
});

both('al cambio d\'ora non si salva senza dire come si è comportato l\'orologio', async (env, page) => {
  // La notte del 24 ottobre 2026, con dati del ventilatore fino alle 4.
  const start = Date.UTC(2026, 9, 24, 23);
  await importFiles(page, [{path: `DATALOG/20261024/${stamp(start)}_PLD.edf`, data: therapyFile('PLD', 0, start, 18000)}]);
  const [{key}] = await nights(page);
  const files = band(Date.UTC(2026, 9, 25, 0, 55), 9);
  const {result: asked} = await preview(page, files);
  assert.deepEqual([asked.zone, asked.change.before, asked.change.after, asked.change.choice], ['Europe/Rome', '+02:00', '+01:00', null]);
  assert.equal((await attach(page, files, key)).code, 'CLOCK_CHANGE');
  for (const method of ['previewPolar', 'importPolar'])
    assert.match((await polar(page, method, files, {zone: 'Europe/Rome', night: key, clock: 'follow'})).message, /monotonic/);
  const {result: row} = await polar(page, 'importPolar', files, {zone: 'Europe/Rome', night: key, clock: 'before'});
  assert.deepEqual([row.zone, row.start - Date.UTC(2026, 9, 25, 2, 55)], ['+02:00', 0]);
  assert.equal((await sensor(page, writeManifest({start: Date.UTC(2026, 9, 25, 1, 5)}), {night: key})).code, 'CLOCK_CHANGE');
  const {result: external} = await sensor(page, writeManifest({start: Date.UTC(2026, 9, 25, 1, 5)}), {night: key, clock: 'after'});
  assert.deepEqual([external.zone, external.start - Date.UTC(2026, 9, 25, 2, 5)], ['+01:00', 0]);
});

only('browser', 'un archivio di versione 7 si converte tenendo le registrazioni', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 7);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of [['meta', 'id'], ['sources', ['operation', 'path']], ['glasgow', 'key'], ['excluded', 'key'], ['media', 'sha256'], ['annotations', 'id']])
          request.result.createObjectStore(name, {keyPath});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        request.result.createObjectStore('polar', {keyPath: 'id'}).put({id: 'x', night: '2026-12-20', hidden: false, start: 1, end: 2, files: []});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual((await recordings(again)).map(r => r.id), ['x']);
});

both('una registrazione di prima del formato 8 tiene la correzione reimportandola', async (env, page) => {
  await importFiles(page, sample());
  const ids = [(await attach(page, band())).result, (await sensor(page, emg())).result];
  // Com'erano le righe della versione 7: senza base e senza scarto.
  if (env.name === 'portatile') {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'));
    db.exec("UPDATE polar SET payload = json_remove(payload, '$.base', '$.offset')");
    db.close();
  } else await page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('polar', 'readwrite'), store = tx.objectStore('polar');
      store.getAll().onsuccess = e => { for (const {base, offset, ...row} of e.target.result) store.put(row); };
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }));
  for (const {id} of ids) await run(page, 'alignRecording', id, {offset: 19000, night: '2026-12-20'});
  for (const seen of [(await preview(page, band())).result, (await look(page, emg())).result])
    assert.deepEqual([seen.offset, seen.dropped], [19000, 0]);
  // Con un altro fuso i tempi iniziali cambiano anche per una riga vecchia.
  assert.equal((await preview(page, band(), 'Europe/London')).result.dropped, 19000);
});

both('un sensore riesportato con un altro inizio azzera la correzione', async (env, page) => {
  await importFiles(page, sample());
  const {result: row} = await sensor(page, emg());
  await run(page, 'alignRecording', row.id, {offset: 19000, night: '2026-12-20'});
  const {result: seen} = await look(page, writeManifest({start: T0 - 3600000 + 19000}));
  assert.deepEqual([seen.offset, seen.dropped, seen.start - T0], [0, 19000, 19000]);
});

// Canali regolari binari (SG-24): dieci minuti a 1 kHz dalle 22, il campione i vale i % 1000.
const binary = (options = {}) => writeRegular({start: T0 - 3600000, seconds: 600, ...options});
const windowOfSensor = (page, start = T0, end = T0 + 2000, pixels = 2000) => page.evaluate(([label, start, end, pixels]) => window.archive.getSignalWindow('2026-12-20', label, start, end, pixels)
  .then(w => ({extremes: w.extremes && Array.from(w.extremes), lo: w.lo, hi: w.hi, segments: (w.segments ?? []).map(s => ({start: s.start, values: Array.from(s.values)}))})), [LABEL, start, end, pixels]);
// Quante letture a tratti fa l'archivio mentre gira fn.
const ranges = async (page, fn) => {
  await page.evaluate(() => {
    window.ranges ??= {count: 0, slice: Blob.prototype.slice, fetch: window.fetch};
    window.ranges.count = 0;
    Blob.prototype.slice = function (...a) { window.ranges.count++; return window.ranges.slice.apply(this, a); };
    window.fetch = (url, o) => { if (/[?&]at=/.test(url)) window.ranges.count++; return window.ranges.fetch.call(window, url, o); };
  });
  await fn();
  return page.evaluate(() => { Blob.prototype.slice = window.ranges.slice; window.fetch = window.ranges.fetch; return window.ranges.count; });
};
// I byte del file di una registrazione come sono conservati, senza decomprimerli; write li sostituisce.
const stored = async (env, page, row, name, write) => {
  const source = `SENSOR/${row.id}/${name}`, {operation} = row.files.find(f => f.name === name);
  if (env.name === 'portatile') {
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
    const {sha256} = db.prepare('SELECT sha256 FROM sources WHERE operation = ? AND path = ?').get(operation, source);
    db.close();
    const file = path.join(env.server.dir, 'sources', sha256);
    if (write) fs.writeFileSync(file, write);
    return fs.readFileSync(file);
  }
  return Buffer.from(await page.evaluate(async ([key, write]) => {
    const db = await new Promise(resolve => { const request = indexedDB.open('sleep-guardian'); request.onsuccess = () => resolve(request.result); });
    const store = () => db.transaction('sources', 'readwrite').objectStore('sources');
    const found = await new Promise(resolve => { store().get(key).onsuccess = e => resolve(e.target.result); });
    if (write) store().put({...found, blob: new Blob([new Uint8Array(write)])});
    const bytes = Array.from(new Uint8Array(await found.blob.arrayBuffer()));
    db.close();
    return bytes;
  }, [[operation, source], write && Array.from(write)]));
};
const unpacked = async (env, page, row, name) => {
  const bytes = await stored(env, page, row, name), {blocks} = row.files.find(f => f.name === name);
  return Buffer.concat(blocks.map(b => zlib.inflateSync(bytes.subarray(b.at, b.at + b.length))));
};

both('un canale binario si rilegge uguale al file, e la finestra apre solo i blocchi che tocca', async (env, page) => {
  await importFiles(page, sample());
  const {result: row, message} = await sensor(page, binary());
  assert.equal(message, undefined);
  assert.deepEqual([row.channels[0].rate, row.channels[0].regular.dtype, row.channels[0].summary.count, row.pauses.count], [1000, 'int16', 600000, 0]);
  assert.deepEqual(await unpacked(env, page, row, 'emg-0.bin'), binary()[1].data);
  assert.ok((await env.dump(page)).sources.every(s => s.actual === s.sha256));
  await page.close();
  const again = await open(env);
  // Due minuti: due o tre blocchi da 65 secondi, non i dieci della registrazione.
  let near;
  const opened = await ranges(again, async () => { near = await windowOfSensor(again, T0 + 60000, T0 + 180000); });
  assert.ok(opened >= 2 && opened <= 3, String(opened));
  assert.equal(near.hi, 999);
  // A cavallo di due blocchi la linea resta una.
  const close = await windowOfSensor(again, T0 + 65535, T0 + 65537);
  assert.deepEqual(close.segments.map(s => [s.start - T0, s.values]), [[65534, [534, 535, 536, 537, 538]]]);
  // La notte intera si disegna dal riassunto, senza leggere campioni.
  let far;
  assert.equal(await ranges(again, async () => { far = await windowOfSensor(again, T0, T0 + 600000, 800); }), 0);
  assert.deepEqual([far.lo, far.hi, far.extremes.length], [0, 999, 1600]);
  const [cursor] = await again.evaluate(([t, label]) => window.archive.getSamples('2026-12-20', [label], t), [T0 + 123456, LABEL]);
  assert.deepEqual([cursor.time - T0, cursor.value], [123456, 456]);
});

both('un canale binario reimportato non duplica, anche sopra un originale salvato intero', async (env, page) => {
  await importFiles(page, sample());
  const count = (await env.dump(page)).sources.length;
  // Come in SG-22: il canale binario allora non era letto e il suo file si salvava intero.
  const both_ = change => {
    const data = csv(['timestamp_unix_ns,value', ...[0, 60000].map(ms => `${BigInt(T0 - 3600000 + ms) * 1000000n},1`)]);
    return [...binary({change: m => { m.channels.push({id: 'b', name: 'Altro', unit: 'g', kind: 'series', files: [{path: 'b.csv', sha256: digest(data), rows: 2}]}); change?.(m); return m; }}), {path: 'b.csv', data}];
  };
  const {result: old} = await sensor(page, both_(m => { m.channels[0].kind = 'poi'; }));
  assert.equal(old.files.find(f => f.name === 'emg-0.bin').blocks, undefined);
  const {result: row, message} = await sensor(page, both_());
  assert.deepEqual([message, row.id, row.channels.length], [undefined, old.id, 2]);
  assert.deepEqual(await unpacked(env, page, row, 'emg-0.bin'), binary()[1].data);
  assert.equal((await windowOfSensor(page)).hi, 999);
  const after = (await env.dump(page)).sources.length;
  await sensor(page, both_());
  assert.equal((await env.dump(page)).sources.length, after);
  assert.equal((await nightOf(page)).sensors.length, 1);
  assert.ok(after > count);
});

both('lo scarto sposta campioni, cursore e pause di un canale binario, e si annulla', async (env, page) => {
  await importFiles(page, sample());
  const {result: row} = await sensor(page, binary({pieces: [{at: 0, count: 1000}, {at: 5000, count: 1000}]}));
  const seen = async shift => {
    const [night, w] = [await nightOf(page), await windowOfSensor(page, T0 + shift, T0 + shift + 10)];
    const [cursor] = await page.evaluate(([t, label]) => window.archive.getSamples('2026-12-20', [label], t), [T0 + shift + 5003, LABEL]);
    return [night.sensors[0].pauses.list.map(p => [p.start - T0 - shift, p.end - T0 - shift]), w.segments[0].start - T0 - shift, cursor.value];
  };
  const before = await seen(0);
  assert.deepEqual(before, [[[999, 5000]], 0, 3]);
  for (const offset of [19000, -500]) {
    assert.equal((await run(page, 'alignRecording', row.id, {offset, night: '2026-12-20'})).message, undefined);
    assert.deepEqual(await seen(offset), before);
  }
  await run(page, 'alignRecording', row.id, {offset: 0, night: '2026-12-20'});
  assert.deepEqual(await seen(0), before);
});

both('un blocco alterato dice perché, e gli altri restano leggibili', async (env, page) => {
  await importFiles(page, sample());
  const {result: row} = await sensor(page, binary());
  const bytes = Buffer.from(await stored(env, page, row, 'emg-0.bin'));
  bytes[10] ^= 255;
  await stored(env, page, row, 'emg-0.bin', bytes);
  await page.close();
  const again = await open(env);
  await nightOf(again);
  await assert.rejects(windowOfSensor(again), /alterato/);
  assert.equal((await windowOfSensor(again, T0 + 70100, T0 + 70110)).hi, 110);
  assert.notEqual(await again.evaluate(() => window.archive.getSignalWindow('2026-12-20', 'Press.2s', 0, 1e14, 800).then(w => w.lo)), null);
});

only('browser', 'un archivio di versione 8 si converte tenendo le registrazioni', async (env, page) => {
  await page.evaluate(async () => {
    window.archive.close();
    await new Promise(resolve => { indexedDB.deleteDatabase('sleep-guardian').onsuccess = resolve; });
    await new Promise(resolve => {
      const request = indexedDB.open('sleep-guardian', 8);
      request.onupgradeneeded = () => {
        for (const [name, keyPath] of [['meta', 'id'], ['sources', ['operation', 'path']], ['glasgow', 'key'], ['excluded', 'key'], ['media', 'sha256'], ['annotations', 'id']])
          request.result.createObjectStore(name, {keyPath});
        request.result.createObjectStore('catalog', {keyPath: 'key'}).put({key: '2026-12-20', usage: 3, intervals: [], channels: {}});
        request.result.createObjectStore('polar', {keyPath: 'id'}).put({id: 'x', night: '2026-12-20', hidden: false, start: 1, end: 2, files: []});
      };
      request.onsuccess = () => { request.result.close(); resolve(); };
    });
  });
  const again = await open(env);
  assert.deepEqual((await recordings(again)).map(r => r.id), ['x']);
});

both('correggere il tipo e reimportare rifà i blocchi', async (env, page) => {
  await importFiles(page, sample());
  const right = () => binary({seconds: 200, dtype: 'int32', value: i => i});
  // Il produttore dichiara int16 un file int32, con il doppio dei campioni.
  const wrong = () => {
    const files = right(), manifest = JSON.parse(files[0].data);
    manifest.channels[0].dtype = 'int16';
    manifest.channels[0].files[0].count *= 2;
    return [{path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest))}, files[1]];
  };
  assert.equal((await sensor(page, wrong())).message, undefined);
  assert.equal((await sensor(page, right())).message, undefined);
  await nightOf(page);
  for (const at of [40000, 70000, 150000]) assert.equal((await windowOfSensor(page, T0 + at, T0 + at + 2)).segments[0].values[1], at);
});

both('due registrazioni sovrapposte con lo stesso canale restano due linee', async (env, page) => {
  await importFiles(page, sample());
  const of = (id, at) => writeRegular({start: T0 - 3600000 + at, seconds: 100, change: m => ({...m, id})});
  await sensor(page, of('prima', 0));
  await sensor(page, of('dopo', 60000));
  await nightOf(page);
  const got = await page.evaluate(([label, start]) => window.archive.getSignalWindow('2026-12-20', label, start, start + 6100, 8000)
    .then(w => w.segments.map(s => [s.start, s.values.length])), [LABEL, T0 + 59900]);
  // I due blocchi della prima restano un tratto solo, poi la seconda.
  assert.deepEqual(got.map(([at, n]) => [at - T0, n]), [[59899, 6103], [60000, 6002]]);
});

// Esportazione CSV (SG-25). Il file passa da un destinatario a pezzi, che qui li conta e li riunisce.
const csvExport = (page, label, from = null, to = null, key = '2026-12-20') => page.evaluate(async ([key, label, from, to]) => {
  const parts = [], steps = [];
  let closed = 0, aborted = 0;
  const sink = {write: async text => { parts.push(text); }, close: async () => { closed++; }, abort: async () => { aborted++; }};
  const {rows} = await window.archive.exportSignal(key, label, from, to, sink, done => steps.push(done));
  const lines = parts.join('').split('\n');
  return {rows, closed, aborted, steps, pieces: parts.length, longest: Math.max(...parts.map(p => p.split('\n').length)), lines: lines.slice(1, -1).map(l => l.split(','))};
}, [key, label, from, to]);

both('l\'esportazione del flusso ha ogni campione originale, intera o della finestra', async (env, page) => {
  await importFiles(page, sample());
  const night = await openNight(page, '2026-12-20');
  const whole = await csvExport(page, 'Flow.40ms');
  const counts = night.stats['Flow.40ms'].all.count;
  assert.equal(whole.rows, counts);
  assert.equal(whole.lines.length, counts);
  assert.equal(new Set(whole.lines.map(l => l[0])).size, counts);
  assert.equal(whole.closed, 1);
  assert.equal(whole.steps.at(-1), 1);
  // Un pezzo per minuto al più: 1.500 campioni a 25 Hz.
  assert.ok(whole.longest <= 1502, String(whole.longest));
  const seen = await windowOf(page, 'Flow.40ms', 0, 1, 1000);
  const second = await csvExport(page, 'Flow.40ms', T0, T0 + 1000);
  assert.equal(second.rows, 25);
  assert.deepEqual(second.lines.map(l => Number(l[2])), seen.segments[0].values.slice(0, 25));
  assert.deepEqual(second.lines[1].slice(0, 2), ['2026-12-20T22:00:00.040000', '0.040000']);
  assert.deepEqual(second.lines[1].slice(3), ['"L/min"', '"Flow.40ms"', '', '', '0']);
});

both('l\'esportazione di un sensore binario ha pause, scarto e anche ciò che va oltre il ventilatore', async (env, page) => {
  await importFiles(page, sample());
  // Due tratti di 100 s con una pausa di 50 s, spostati di 2 s.
  await sensor(page, binary({pieces: [{at: 0, count: 100000}, {at: 150000, count: 100000}]}), {offset: 2000});
  await nightOf(page);
  const {rows, lines} = await csvExport(page, LABEL);
  assert.equal(rows, 200000);
  assert.deepEqual(lines.map(l => Number(l[2])), Array.from({length: 200000}, (_, i) => i % 1000));
  assert.deepEqual([lines[0], lines[100000]].map(l => [l[0], l[7], l[4]]), [['2026-12-20T22:00:02.000000', '2', '"EMG massetere"'], ['2026-12-20T22:02:32.000000', '2', '"EMG massetere"']]);
  // Una registrazione che comincia a fine notte: il grafico si ferma, il file no.
  const night = await openNight(page, '2026-12-20');
  await sensor(page, writeRegular({start: T0 - 3600000 + (night.end - T0) - 1000, seconds: 10, change: m => ({...m, id: 'oltre'})}));
  assert.equal((await csvExport(page, LABEL)).rows, 210000);
});

both('l\'esportazione dell\'ECG ha gli stessi campioni e tempi della vista, anche oltre dieci minuti di richiesta', async (env, page) => {
  await importFiles(page, sample());
  await attach(page, writePolar({night: 0, start: T0 - 3600000, fragments: 1, fragmentSeconds: 540, timeZone: 'Europe/Rome'}));
  const {rows, lines} = await csvExport(page, 'polar:ecg');
  assert.equal(rows, 70200);
  assert.deepEqual(lines.map(l => Number(l[2])), Array.from({length: 70200}, (_, i) => S.sample(0, 'ecg', i)));
  assert.equal(new Set(lines.map(l => l[0])).size, 70200);
});

both('un\'esportazione annullata o fallita non chiude il file', async (env, page) => {
  await importFiles(page, sample());
  const result = await page.evaluate(async () => {
    const state = {writes: 0, closed: 0, aborted: 0};
    const controller = new AbortController();
    const sink = {write: async () => { if (++state.writes === 3) controller.abort(); }, close: async () => { state.closed++; }, abort: async () => { state.aborted++; }};
    const cancelled = await window.archive.exportSignal('2026-12-20', 'Flow.40ms', null, null, sink, () => {}, controller.signal).then(() => false, e => e.name);
    const full = await window.archive.exportSignal('2026-12-20', 'Flow.40ms', null, null, {...sink, write: async () => { throw Error('disco pieno'); }}, () => {}).then(() => false, e => e.message);
    return {...state, cancelled, full};
  });
  assert.deepEqual(result, {writes: 3, closed: 0, aborted: 2, cancelled: 'AbortError', full: 'disco pieno'});
});

both('l\'esportazione tiene tutto l\'ECG anche se la sessione dichiara una fine troppo presto', async (env, page) => {
  await importFiles(page, sample());
  const night = await openNight(page, '2026-12-20');
  const files = writePolar({night: 0, start: night.end - 3600000 - 60000, fragments: 1, fragmentSeconds: 540, timeZone: 'Europe/Rome'}).map(f => {
    if (f.path !== 'session.json') return f;
    const session = JSON.parse(f.data);
    session.end_unix_ns = String(BigInt(session.start_unix_ns) + 120n * 1000000000n);
    return {path: f.path, data: Buffer.from(JSON.stringify(session))};
  });
  await attach(page, files);
  assert.equal((await csvExport(page, 'polar:ecg')).rows, 70200);
});

both('l\'esportazione dice se al segnale esportato mancano campioni, non agli altri', async (env, page) => {
  await importFiles(page, sample());
  const partial = (tab, label) => tab.evaluate(label => window.archive.exportSignal('2026-12-20', label, null, null, {write() {}, close() {}, abort() {}}, () => {}).then(r => r.partial), label);
  assert.equal(await partial(page, 'Press.2s'), false);
  await lose(env, page, `DATALOG/20261220/${stamp(moment(4500))}_PLD.EDF`);
  // Una pagina nuova: quella di prima ha ancora la notte in memoria.
  await page.close();
  const again = await open(env);
  assert.equal(await partial(again, 'Press.2s'), true);
  assert.equal(await partial(again, 'Flow.40ms'), false);
});
