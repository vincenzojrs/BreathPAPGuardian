// SPDX-License-Identifier: GPL-3.0-or-later
// Un archivio sintetico, cifrato su un dispositivo, si riapre su un altro, offline, con la sola chiave di recupero.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {ORIGIN, newContext, BACKENDS, NIGHT, look, seed} = require('./helpers.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// Cifra l'archivio di partenza. Torna i file e la chiave.
async function first(env) {
  const page = await seed(env);
  const published = await page.evaluate(async () => {
    const {createKeys} = await import('/archive/seal.js');
    const stored = new Map(), keys = await createKeys();
    await window.archive.exportArchive({write: async (path, b) => { stored.set(path, b); }, read: async path => stored.get(path) ?? null}, keys);
    return {recovery: keys.recovery, id: keys.header.id,
      files: [...stored].map(([path, b]) => [path, btoa(Array.from(b, c => String.fromCharCode(c)).join(''))])};
  });
  return {...published, seen: await look(page)};
}

// Un secondo dispositivo: un profilo vuoto che ha solo i file cifrati. Offline appena il codice è caricato.
async function device(context, files) {
  const page = await context.newPage();
  await context.setOffline(false);
  await page.goto(ORIGIN + '/blank');
  await page.evaluate(async files => {
    window.M = {...await import('/archive/seal.js'), ...await import('/archive/keys.js'), ...await import('/archive/published.js')};
    const map = new Map(files);
    window.source = {read: async path => map.has(path) ? Uint8Array.from(atob(map.get(path)), c => c.charCodeAt(0)) : null};
    window.header = JSON.parse(atob(map.get('archive.json')));
  }, files);
  await context.setOffline(true);
  return page;
}

for (const name of Object.keys(BACKENDS)) test(`${name}: il secondo dispositivo ritrova offline ciò che c'era, con la sola chiave di recupero`, async () => {
  const env = Object.assign(await BACKENDS[name](browser), {name});
  const second = await newContext(browser);
  try {
    const {files, recovery, id, seen} = await first(env);
    assert.equal(JSON.parse(seen).night.sensors.length, 1);
    assert.equal(JSON.parse(seen).night.polar.length, 1);
    assert.deepEqual(JSON.parse(seen).excluded, ['2026-12-19']);
    // Il confronto non deve essere tra due viste vuote.
    const {flow, ecg, emg, glasgow, settings} = JSON.parse(seen);
    for (const [label, found] of Object.entries({flow, ecg, emg})) assert.ok(found.segments.length, label);
    assert.ok(glasgow.length && settings);

    const page = await device(second, files);
    await page.evaluate(async recovery => {
      const master = await M.unlock(header, recovery);
      await M.saveKey(header.id, master);
      window.archive = await M.openPublished(source, master);
    }, recovery);
    assert.deepStrictEqual(JSON.parse(await look(page)), JSON.parse(seen));
    await page.close();

    // Riaperto: basta la chiave conservata, che non esce dal dispositivo, e la copia resta in sola lettura.
    const again = await device(second, files);
    const state = await again.evaluate(async id => {
      const master = await M.loadKey(id);
      window.archive = await M.openPublished(source, master);
      return {extractable: master.extractable,
        exported: await crypto.subtle.exportKey('raw', master).then(() => 'uscita', () => 'rifiutata'),
        written: await window.archive.exportArchive().then(() => 'scritta', e => e.code),
        nights: (await window.archive.listNights()).map(n => n.key)};
    }, id);
    assert.deepEqual(state, {extractable: false, exported: 'rifiutata', written: 'READ_ONLY', nights: [NIGHT]});
  } finally {
    await second.close();
    await env.close();
  }
});

test('una chiave sbagliata non apre nulla e non lascia chiavi sul dispositivo', async () => {
  const env = Object.assign(await BACKENDS.browser(browser), {name: 'browser'});
  const second = await newContext(browser);
  try {
    const {files} = await first(env);
    const page = await device(second, files);
    const found = await page.evaluate(async () => {
      const other = await M.createKeys();
      const refused = await M.unlock(header, other.recovery).then(() => 'aperta', e => e.code);
      // Anche con la chiave madre di un altro archivio non si legge nulla.
      const forced = await M.openPublished(source, other.master).then(() => 'aperta', e => e.code);
      return {refused, forced, kept: await M.loadKey(header.id) ?? null};
    });
    assert.deepEqual(found, {refused: 'WRONG_KEY', forced: 'DAMAGED', kept: null});
  } finally {
    await second.close();
    await env.close();
  }
});
