// SPDX-License-Identifier: GPL-3.0-or-later
// Misure sulla v1 guidata da Chromium: node tools/bench-v1.js <cartella dati> <risultati.json> [ripetizioni]
// Solo in locale: serve il ramo legacy/portable e npm install.
'use strict';
const {execFileSync, spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');
const {markers} = require('../tests/synthetic/media.js');
const {extractV1, revision} = require('./v1.js');
const {isDrawn, percentile, mergeCharts} = require('./measure.js');

const IMPORT_LIMIT = 2 * 3600000; // tempo massimo per un import
const SCENARIO_LIMIT = 15 * 60000; // oltre, lo scenario si chiude con le ripetizioni fatte
const PORT = 18911;
const URL_V1 = `http://127.0.0.1:${PORT}`;
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));

const [dataArg, outArg, repArg] = process.argv.slice(2);
if (!dataArg || !outArg) throw Error('Uso: node tools/bench-v1.js <cartella dati> <risultati.json> [ripetizioni]');
const data = path.resolve(dataArg), out = path.resolve(outArg), reps = Number(repArg || 30);

// Senza questo il Mac va in stop durante le prove lunghe e falsa i tempi.
spawn('caffeinate', ['-dis', '-w', String(process.pid)], {stdio: 'ignore'}).unref();

const app = extractV1();
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-bench-'));
const report = {v1: revision(), ripetizioni: reps, notti: fs.readdirSync(path.join(data, 'pap/DATALOG')).length, scenari: [], limiti: []};
const save = () => fs.writeFileSync(out, JSON.stringify(report, null, 1) + '\n');

// Memoria residente, in byte, di server e browser: tutti i discendenti di questo processo.
function memory() {
  const rows = execFileSync('ps', ['-axo', 'pid=,ppid=,rss=,comm='], {encoding: 'utf8'}).trim().split('\n')
    .map(line => line.trim().split(/\s+/));
  const mine = new Set([String(process.pid)]);
  for (let added = true; added;) {
    added = false;
    for (const [pid, ppid] of rows) if (mine.has(ppid) && !mine.has(pid)) { mine.add(pid); added = true; }
  }
  const total = {server: 0, browser: 0};
  for (const [pid, , rss, ...comm] of rows) {
    if (!mine.has(pid) || pid === String(process.pid) || /\b(ps|caffeinate)$/.test(comm.join(' '))) continue;
    total[/python/i.test(comm.join(' ')) ? 'server' : 'browser'] += Number(rss) * 1024;
  }
  return total;
}
let peak = {server: 0, browser: 0};
const sampler = setInterval(() => {
  const now = memory();
  for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], now[key]);
}, 500);

// La v1 lega la cartella di lavoro al percorso di quella condivisa: il server usa sempre lo stesso posto.
const work = path.join(tmp, 'lavoro');
let running;
async function startServer(snapshot) {
  if (running) await stopServer(running); // una prova fallita non deve lasciare il server vecchio in ascolto
  if (snapshot) copy(snapshot, work);
  const server = spawn('python3', ['server.py', '--port', String(PORT), '--data-dir', path.join(work, 'local'),
    '--shared-dir', path.join(work, 'shared')], {cwd: app, stdio: ['ignore', 'ignore', 'inherit']});
  running = server;
  for (let i = 0; i < 100 && server.exitCode === null; i++) {
    if (await fetch(URL_V1 + '/api/mode').then(r => r.ok, () => false)) return server;
    await sleep(100);
  }
  server.kill();
  throw Error('Il server della v1 non parte');
}
const stopServer = server => new Promise(resolve => {
  if (server.exitCode !== null || server.signalCode !== null) return resolve();
  server.once('exit', resolve);
  server.kill();
});

// Una pagina nuova, senza cache del browser. writable: conferma la sincronizzazione.
async function open(browser, {writable = true} = {}) {
  const context = await browser.newContext({viewport: {width: 1500, height: 1000}, deviceScaleFactor: 2});
  await context.addInitScript(`window.sgIsDrawn = ${isDrawn}`);
  const page = await context.newPage();
  page.setDefaultTimeout(IMPORT_LIMIT);
  page.net = {richieste: 0, byte: 0};
  page.pending = [];
  page.on('dialog', dialog => dialog.accept());
  page.on('pageerror', error => report.limiti.push('errore nella pagina: ' + error.message.slice(0, 200)));
  page.on('requestfinished', request => page.pending.push(request.sizes().then(size => {
    page.net.richieste++;
    page.net.byte += size.responseBodySize + size.requestBodySize;
  }, () => {})));
  const started = Date.now();
  await page.goto(URL_V1);
  await page.waitForFunction(() => /Ready|No saved data|unavailable/.test(document.getElementById('status').textContent), null, {polling: 20});
  page.startMs = Date.now() - started;
  const status = await page.locator('#status').textContent();
  if (/unavailable/.test(status)) throw Error('Archivio non apribile: ' + status);
  if (writable) {
    // La conferma rilegge tutto l'archivio (refresh) dopo aver abilitato la scrittura: va aspettata.
    await page.evaluate(() => {
      const original = refresh;
      refresh = async () => { await original(); window.sgRefreshed = true; };
    });
    await page.click('#confirmSync');
    await page.waitForFunction(() => Portable.writable && window.sgRefreshed, null, {polling: 50});
  }
  return page;
}

// Fermo quando import, analisi e pubblicazione sono conclusi.
const idle = page => page.waitForFunction(() => !busy && !Portable.analysisBusy && !Portable.summaryBusy && !Portable.saving
  && !Portable.writing && !Portable.state.dirty && !Portable.state.pending && !Portable.state.operation, null, {polling: 250, timeout: IMPORT_LIMIT});

// Canvas visibili: larghezza e se hanno davvero qualcosa all'inizio e alla fine.
const charts = page => page.evaluate(() => [...document.querySelectorAll('canvas')].filter(c => c.offsetParent).map(c => {
  const drawn = x => {
    try { return window.sgIsDrawn(c.getContext('2d').getImageData(x, 0, Math.min(c.width, 2000), c.height).data); } catch { return false; }
  };
  return {grafico: c.id || c.closest('section')?.dataset.signal || 'altro', larghezza: c.width,
    inizio: drawn(0), fine: drawn(Math.max(0, c.width - 2000))};
}));

const copy = (from, to) => {
  fs.rmSync(to, {recursive: true, force: true});
  execFileSync('cp', ['-cR', from, to]); // clone APFS: immediato anche per archivi grandi
};

// step() restituisce {ms, page}; raccoglie tempi, letture, memoria e grafici.
async function scenario(name, cache, step) {
  const times = [], net = {richieste: [], byte: []};
  let drawn = [], error;
  peak = {server: 0, browser: 0};
  const started = Date.now();
  try {
    while (times.length < reps && Date.now() - started < SCENARIO_LIMIT) {
      const {ms, page, done} = await step(times.length);
      await Promise.all(page.pending.splice(0));
      times.push(ms);
      const now = memory(); // gli scenari brevi finiscono prima del campionamento periodico
      for (const key of Object.keys(peak)) peak[key] = Math.max(peak[key], now[key]);
      for (const key of Object.keys(net)) { net[key].push(page.net[key]); page.net[key] = 0; }
      drawn = mergeCharts(drawn, await charts(page));
      if (done) await done();
    }
  } catch (e) {
    error = e.message.split('\n')[0];
  }
  const row = {scenario: name, cache, n: times.length, memoriaPicco: {...peak}, grafici: drawn};
  if (times.length) Object.assign(row, {mediana: percentile(times, 0.5), p95: percentile(times, 0.95),
    richieste: percentile(net.richieste, 0.5), byte: percentile(net.byte, 0.5)});
  if (error) row.limite = error;
  report.scenari.push(row);
  save();
  console.log(name, cache, row.n, row.mediana?.toFixed(1), row.limite || '');
}

async function importData(browser) {
  const server = await startServer();
  try {
    const page = await open(browser);
    peak = {server: 0, browser: 0};
    let started = Date.now();
    await page.locator('#folder').setInputFiles(path.join(data, 'pap'));
    await page.waitForFunction(() => !busy && /visible nights|paused|unavailable/.test(document.getElementById('status').textContent), null, {polling: 250});
    const status = await page.locator('#status').textContent();
    report.importPap = {secondi: (Date.now() - started) / 1000, memoriaPicco: {...peak}, esito: status.slice(0, 200)};
    save();
    if (!/visible nights/.test(status)) throw Error('Import PAP: ' + status);
    await idle(page);
    report.importPap.conAnalisiSecondi = (Date.now() - started) / 1000;

    started = Date.now();
    for (const key of fs.readdirSync(path.join(data, 'polar')).sort()) {
      await page.evaluate(k => openNight(k), key);
      await page.locator('#polarFolder').setInputFiles(path.join(data, 'polar', key));
      await page.waitForFunction(() => !busy && /imported|failed|loaded/.test(document.getElementById('polarStatus').textContent), null, {polling: 250});
      const polar = await page.locator('#polarStatus').textContent();
      if (/failed/.test(polar)) throw Error(`Import Polar ${key}: ${polar}`);
      await idle(page);
    }
    report.importPolarSecondi = (Date.now() - started) / 1000;

    // Marcatori con allegati sull'ultima notte: il salvataggio di un testo parte da qui.
    await page.evaluate(() => openNight(nights.at(-1).key));
    for (const marker of markers()) {
      await page.evaluate(time => editMarker(time), marker.time);
      await page.fill('#markerTitle', marker.title);
      await page.fill('#markerNote', marker.note);
      await page.locator('#markerMedia').setInputFiles(marker.media.map(a => ({name: a.name, mimeType: a.type, buffer: a.data})));
      await page.click('#markerForm button[type=submit]');
      await page.locator('#markerDialog').waitFor({state: 'hidden'});
    }
    await idle(page);
    await page.context().close();
  } finally {
    await stopServer(server);
  }
}

// Senza i risultati di analisi: la pagina non li ricalcola finché non ricarica.
async function makeCold(browser, warm) {
  const server = await startServer(warm);
  try {
    const page = await open(browser);
    await idle(page);
    await page.evaluate(async () => { await Portable.api('batch', {clear: ['analysis']}); await Portable.flush(); });
    await idle(page);
    await page.context().close();
  } finally {
    await stopServer(server);
  }
}

const painted = `new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))`;

async function main() {
  const browser = await chromium.launch({channel: 'chromium'});
  const warm = path.join(tmp, 'calda'), cold = path.join(tmp, 'fredda');
  report.chromium = browser.version();
  try {
    await importData(browser);
    copy(work, warm);
    report.archivioByte = Number(execFileSync('du', ['-sk', warm], {encoding: 'utf8'}).split('\t')[0]) * 1024;
    await makeCold(browser, warm);
    copy(work, cold);
    save();

    let server;
    for (const [cache, source] of [['vuota', cold], ['calda', warm]]) {
      await scenario('avvio fino ai trend', cache, async () => {
        server = await startServer(source);
        const page = await open(browser, {writable: false});
        await page.locator('#trendCanvas').waitFor({state: 'attached'});
        return {ms: page.startMs, page, done: async () => { await page.context().close(); await stopServer(server); }};
      });
      if (server) await stopServer(server);
    }

    server = await startServer(warm);
    try {
      let page = await open(browser);
      await idle(page);
      const keys = await page.evaluate(() => nights.map(n => n.key));
      const show = key => page.evaluate(`(async () => { const t = performance.now(); openNight(${JSON.stringify(key)}); await ${painted}; return performance.now() - t; })()`);
      // Cache vuota: prima apertura della notte nella sessione. Calda: la stessa notte riaperta.
      await scenario('cambio notte', 'vuota', async i => ({ms: await show(keys[keys.length - 1 - i % keys.length]), page}));
      await scenario('cambio notte', 'calda', async i => ({ms: await show(keys[keys.length - 1 - i % 2]), page}));
      await show(keys.at(-1));
      await page.waitForTimeout(2000);

      await scenario('movimento del cursore (solo JavaScript)', 'calda', async i => ({page, ms: await page.evaluate(i => {
        const canvas = document.querySelector('#charts canvas'), box = canvas.getBoundingClientRect();
        const t = performance.now();
        canvas.dispatchEvent(new PointerEvent('pointermove', {clientX: box.left + 100 + i * 13 % 900, clientY: box.top + 50}));
        return performance.now() - t;
      }, i)}));

      await page.evaluate(() => showHome());
      await scenario('aggiornamento del trend', 'calda', async i => ({page, ms: await page.evaluate(`(async () => {
        const select = document.getElementById('giSmooth'), t = performance.now();
        select.selectedIndex = ${i} % 2 ? 0 : Math.min(1, select.options.length - 1); select.onchange();
        await ${painted}; return performance.now() - t; })()`)}));

      await show(keys.at(-1));
      await scenario('salvataggio di un testo', 'calda', async i => {
        const id = await page.evaluate(() => annotations.find(m => m.night === night.key).id);
        await page.evaluate(id => editMarker(0, id), id);
        await page.fill('#markerTitle', 'Sintetico: modifica ' + i);
        const t = Date.now();
        await page.click('#markerForm button[type=submit]');
        await page.locator('#markerDialog').waitFor({state: 'hidden'});
        return {ms: Date.now() - t, page, done: () => idle(page)};
      });
      await page.context().close();
    } finally {
      await stopServer(server);
    }

    // Due minuti di ECG. Vuota: archivio senza indice, pagina nuova. Calda: stessa richiesta ripetuta.
    const loadECG = page => page.evaluate(`(async () => {
      const window_ = document.getElementById('window'); window_.value = '120'; window_.onchange({target: window_});
      const status = document.getElementById('polarStatus'), button = document.getElementById('loadPolarECGWindow');
      status.textContent = ''; const t = performance.now(); button.click();
      while (!/ECG window loaded|failed/.test(status.textContent)) {
        if (performance.now() - t > 120000) throw Error('ECG non caricato in 120 s: "' + status.textContent + '", pulsante ' + (button.disabled ? 'disattivato' : 'attivo') + ', in vista ' + span + ' s, riaperture ' + JSON.stringify(window.sgReopened));
        await new Promise(r => setTimeout(r, 5));
      }
      if (/failed/.test(status.textContent)) throw Error(status.textContent);
      await ${painted}; return performance.now() - t; })()`);
    const ecgPage = async source => {
      const server = await startServer(source);
      const page = await open(browser);
      await idle(page);
      await page.evaluate(() => openNight(nights.at(-1).key));
      // Prima di chiedere l'ECG la pagina deve aver finito di caricare gli altri segnali Polar.
      await page.waitForFunction(() => /R–R and HRV loaded|failed/.test(document.getElementById('polarStatus').textContent), null, {polling: 100});
      await idle(page);
      await page.evaluate(() => { window.sgReopened = []; const f = openNight; openNight = key => { window.sgReopened.push(new Error().stack.split('\n')[2]?.trim()); return f(key); }; });
      return {page, server};
    };
    await scenario('due minuti di ECG', 'vuota', async () => {
      const {page, server} = await ecgPage(cold);
      page.net = {richieste: 0, byte: 0};
      return {ms: await loadECG(page), page, done: async () => { await page.context().close(); await stopServer(server); }};
    });
    let current;
    await scenario('due minuti di ECG', 'calda', async () => {
      if (!current) { current = await ecgPage(warm); await loadECG(current.page); current.page.net = {richieste: 0, byte: 0}; }
      return {ms: await loadECG(current.page), page: current.page};
    });
    if (current) { await current.page.context().close(); await stopServer(current.server); }
  } catch (error) {
    report.limiti.push(error.message.split('\n')[0]);
    process.exitCode = 1;
  } finally {
    save();
    await browser.close();
  }
}

main().finally(async () => {
  if (running) await stopServer(running); // un guasto nell'ultima prova non deve lasciare il server acceso
  clearInterval(sampler);
  fs.rmSync(app, {recursive: true, force: true});
  fs.rmSync(tmp, {recursive: true, force: true});
});
