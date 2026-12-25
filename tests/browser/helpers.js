// SPDX-License-Identifier: GPL-3.0-or-later
// Chromium di Playwright con i file della repository serviti dal disco: nessun server.
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '../..');
const ORIGIN = 'http://localhost:8766';
const TYPES = {'.js': 'text/javascript', '.html': 'text/html', '.css': 'text/css'};

async function newContext(browser) {
  const context = await browser.newContext();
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

module.exports = {ORIGIN, newContext, encode};
