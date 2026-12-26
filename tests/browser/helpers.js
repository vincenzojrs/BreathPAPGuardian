// SPDX-License-Identifier: GPL-3.0-or-later
// Chromium di Playwright. L'archivio del browser si prova con i file serviti dal disco, quello portatile col server vero.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {startServer, tempDir, PICKER} = require('../server-helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {writeRegular} = require('../synthetic/sensor.js');
const {markers} = require('../synthetic/media.js');

const ROOT = path.resolve(__dirname, '../..');
const ORIGIN = 'http://localhost:8766';
const TYPES = {'.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css'};

async function newContext(browser, options) {
  const context = await browser.newContext(options);
  await context.route(ORIGIN + '/**', route => {
    const {pathname} = new URL(route.request().url());
    if (pathname === '/blank') return route.fulfill({contentType: 'text/html', body: '<!doctype html><title>prova</title>'});
    const file = path.join(ROOT, pathname.endsWith('/') ? pathname + 'index.html' : pathname);
    if (!fs.existsSync(file)) return route.fulfill({status: 404, body: ''});
    return route.fulfill({contentType: TYPES[path.extname(file)], body: fs.readFileSync(file)});
  });
  return context;
}

// I file sintetici passano alla pagina in base64 e lì diventano File.
const encode = files => files.map(f => ({path: f.path, data: Buffer.from(f.data).toString('base64')}));

// I due archivi, ciascuno con un contesto nuovo e il modo di guardare cosa ha salvato.
const BACKENDS = {
  browser: async browser => {
    const context = await newContext(browser);
    return {context, origin: ORIGIN, blank: '/blank', module: '/archive/browser.js',
      dump: page => page.evaluate(async () => {
        const all = store => new Promise((resolve, reject) => {
          const request = indexedDB.open('sleep-guardian');
          request.onsuccess = () => {
            const found = request.result.transaction(store).objectStore(store).getAll();
            found.onsuccess = () => { request.result.close(); resolve(found.result); };
            found.onerror = () => reject(found.error);
          };
        });
        const sources = await Promise.all((await all('sources')).map(async s => {
          const bytes = await s.blob.arrayBuffer();
          return {path: s.path, size: s.size, sha256: s.sha256, reader: s.reader,
            actual: Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), x => x.toString(16).padStart(2, '0')).join('')};
        }));
        return {meta: await all('meta'), catalog: await all('catalog'), sources};
      }),
      close: () => context.close()};
  },
  portatile: async browser => {
    // La finestra del Mac sostituita: la pagina fa le stesse richieste su ogni sistema, anche nella CI su Linux.
    const pick = path.join(tempDir(), 'scelta'), picker = {SG_PICK: pick};
    const server = await startServer({wrapper: PICKER, env: picker});
    const context = await browser.newContext();
    const env = {context, origin: server.origin, server, pick, blank: '/app/style.css', module: '/archive/open.js',
      async dump() {
        const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
        const rows = sql => db.prepare(sql).all().map(row => ({...row}));
        const result = {meta: rows('SELECT * FROM meta'),
          catalog: rows('SELECT payload FROM catalog ORDER BY key').map(row => JSON.parse(row.payload)),
          sources: rows('SELECT path, size, sha256, reader FROM sources').map(s => ({...s,
            actual: createHash('sha256').update(fs.readFileSync(path.join(env.server.dir, 'sources', s.sha256))).digest('hex')}))};
        db.close();
        return result;
      },
      // Chiude a forza il server e lo riavvia sugli stessi dati.
      async restart() {
        await env.server.stop('SIGKILL');
        env.server = await startServer({dir: env.server.dir, wrapper: PICKER, env: picker});
        env.origin = env.server.origin;
      },
      async close() { await context.close(); await env.server.stop(); }};
    return env;
  },
};

const T0 = Date.UTC(2026, 11, 20, 22), NIGHT = '2026-12-20';

// Ciò che si vede dell'archivio aperto in window.archive.
const look = page => page.evaluate(async ([T0, N]) => {
  const a = window.archive, [note] = await a.getAnnotations(N);
  const window_ = label => a.getSignalWindow(N, label, T0, T0 + 20000, 100000);
  return JSON.stringify({
    nights: await a.listNights(), trend: await a.getTrend({}, ['usage', 'apnea', 'mean:Press.2s', 'polar:hr']),
    night: await a.getNight(N), settings: await a.getSettings(N), glasgow: await a.getGlasgow(),
    flow: await window_('Flow.40ms'), ecg: await window_('polar:ecg'), emg: await window_('sensor:mV:EMG massetere'),
    excluded: await a.getExcluded(), note,
    media: Array.from(new Uint8Array(await (await a.loadMedia(note.media[0])).arrayBuffer())),
  });
}, [T0, NIGHT]);

// Apre l'archivio in window.archive e importa la notte campione con fascia, sensore, nota e una notte esclusa.
async function seed(env) {
  const page = await env.context.newPage();
  await page.goto(env.origin + env.blank);
  const photo = markers()[0].media[0];
  const data = {
    sd: encode(sampleNight().filter(f => f.path.endsWith('.edf'))),
    band: encode(writePolar({night: 0, start: T0 - 3600000, fragments: 2, fragmentSeconds: 60, timeZone: 'Europe/Rome'})),
    emg: encode(writeRegular({start: T0 - 3600000, seconds: 30})),
    photo: {name: photo.name, type: photo.type, data: photo.data.toString('base64')},
  };
  await page.evaluate(async ([module, data, T0, N]) => {
    const {openArchive} = await import(module);
    const bytes = text => Uint8Array.from(atob(text), c => c.charCodeAt(0));
    const files = list => list.map(f => new File([bytes(f.data)], f.path.split('/').at(-1)));
    const a = window.archive = await openArchive();
    await a.importSources(data.sd.map(f => ({path: f.path, file: new File([bytes(f.data)], f.path.split('/').at(-1))})));
    await a.importPolar(files(data.band), {zone: 'Europe/Rome', night: N});
    await a.importSensor(files(data.emg), {night: N});
    await a.analyzeGlasgow(() => {});
    await a.saveAnnotation({id: crypto.randomUUID(), night: N, start: T0 + 60000, end: T0 + 90000, title: 'Sintetico', text: 'Nota.',
      media: [new File([bytes(data.photo.data)], data.photo.name, {type: data.photo.type})]}, 0);
    await a.excludeNight('2026-12-19');
  }, [env.module, data, T0, NIGHT]);
  return page;
}

module.exports = {ORIGIN, newContext, encode, BACKENDS, NIGHT, look, seed};
