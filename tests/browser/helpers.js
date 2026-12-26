// SPDX-License-Identifier: GPL-3.0-or-later
// Chromium di Playwright. L'archivio del browser si prova con i file serviti dal disco, quello portatile col server vero.
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const {createHash} = require('node:crypto');
const {DatabaseSync} = require('node:sqlite');
const {startServer, PICKER} = require('../server-helpers.js');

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

// Le domande al worker della notte ancora senza risposta. Una risposta trattenuta da una prova conta come arrivata.
const trackNight = () => {
  window.unanswered = new Set();
  window.Worker = class extends window.Worker {
    constructor(url, options) {
      super(url, options);
      this.night = String(url).endsWith('/night-worker.js');
      this.addEventListener('message', ({data}) => { if (this.night && data.progress === undefined) window.unanswered.delete(data.id); });
      this.addEventListener('error', () => { if (this.night) window.unanswered.clear(); });
    }
    postMessage(message, ...rest) {
      if (this.night) { if (message.cancel) window.unanswered.delete(message.cancel); else window.unanswered.add(message.id); }
      super.postMessage(message, ...rest);
    }
  };
};
// Ogni domanda partita ha avuto risposta, poi passano dodici fotogrammi senza altre domande: i disegni sono fatti.
const settle = page => page.evaluate(async () => {
  const limit = performance.now() + 20000;
  for (let quiet = 0; quiet < 12; quiet = window.unanswered.size ? 0 : quiet + 1) {
    if (performance.now() > limit) throw Error('Il worker della notte non ha risposto in 20 secondi.');
    await new Promise(requestAnimationFrame);
  }
});

// I file sintetici passano alla pagina in base64 e lì diventano File.
const encode = files => files.map(f => ({path: f.path, data: Buffer.from(f.data).toString('base64')}));

// I due archivi, ciascuno con un contesto nuovo e il modo di guardare cosa ha salvato.
const BACKENDS = {
  browser: async browser => {
    const context = await newContext(browser);
    await context.addInitScript(trackNight);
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
    const server = await startServer({wrapper: PICKER});
    const context = await browser.newContext();
    await context.addInitScript(trackNight);
    const env = {context, origin: server.origin, server, blank: '/app/style.css', module: '/archive/open.js',
      async dump() {
        const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true, timeout: 5000});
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
        env.server = await startServer({dir: env.server.dir, wrapper: PICKER});
        env.origin = env.server.origin;
      },
      async close() { await context.close(); await env.server.stop(); }};
    return env;
  },
};

module.exports = {ORIGIN, newContext, encode, settle, BACKENDS};
