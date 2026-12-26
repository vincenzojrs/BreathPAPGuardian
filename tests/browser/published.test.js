// SPDX-License-Identifier: GPL-3.0-or-later
// Un archivio sintetico, cifrato su un dispositivo, si riapre su un altro, offline, con la sola chiave di recupero.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const {chromium} = require('playwright');
const {ORIGIN, newContext, encode, BACKENDS} = require('./helpers.js');
const {sampleNight} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {writeRegular} = require('../synthetic/sensor.js');
const {markers} = require('../synthetic/media.js');

let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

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

// Importa la notte campione con fascia, sensore, nota e una notte esclusa, e la cifra. Torna i file e la chiave.
async function first(env) {
  const page = await env.context.newPage();
  await page.goto(env.origin + env.blank);
  const photo = markers()[0].media[0];
  const data = {
    sd: encode(sampleNight().filter(f => f.path.endsWith('.edf'))),
    band: encode(writePolar({night: 0, start: T0 - 3600000, fragments: 2, fragmentSeconds: 60, timeZone: 'Europe/Rome'})),
    emg: encode(writeRegular({start: T0 - 3600000, seconds: 30})),
    photo: {name: photo.name, type: photo.type, data: photo.data.toString('base64')},
  };
  const published = await page.evaluate(async ([module, data, T0, N]) => {
    const {openArchive} = await import(module), {createKeys} = await import('/archive/seal.js');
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
    const stored = new Map(), keys = await createKeys();
    await a.exportArchive({write: async (path, b) => { stored.set(path, b); }, read: async path => stored.get(path) ?? null}, keys);
    return {recovery: keys.recovery, id: keys.header.id,
      files: [...stored].map(([path, b]) => [path, btoa(Array.from(b, c => String.fromCharCode(c)).join(''))])};
  }, [env.module, data, T0, NIGHT]);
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
