// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {encode, BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile, summaryFile, stamp} = require('../synthetic/sample-night.js');
const {writeEVE} = require('../synthetic/edf.js');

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
  assert.deepEqual(result, {added: 2, updated: 0, saved: sample().length, replaced: 0, present: 0, ignored: 0, empty: 0, errors: []});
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
      {added: 0, updated: 0, saved: 0, replaced: 0, present: files.length, ignored: 0, empty: 0, errors: []});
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
  assert.equal((await importFiles(page, [...sample(), text('P-SERIES/PROP.TXT', 'x')])).code, 'PHILIPS');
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
    const request = indexedDB.open('sleep-guardian', 3);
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
