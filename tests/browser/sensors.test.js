// SPDX-License-Identifier: GPL-3.0-or-later
// I sensori provati dalla pagina, sui due archivi.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');
const {encode, BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile, stamp} = require('../synthetic/sample-night.js');
const {writeManifest, writeLogger, writeRegular, csv} = require('../synthetic/sensor.js');
const {writePolar} = require('../synthetic/polar.js');

const NIGHT = '2026-12-20', T0 = Date.UTC(2026, 11, 20, 22), UTC = T0 - 3600000;
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// La notte campione e la sera dopo, con soli PLD.
const sample = () => [...sampleNight().filter(f => f.path.endsWith('.edf')),
  {path: `DATALOG/20261221/${stamp(T0 + 86400000)}_PLD.edf`, data: therapyFile('PLD', 0, T0 + 86400000, 600, {'Press.2s': 9})}];
// Nove minuti di logger a 100 Hz sulla notte del 20: il campione i vale 1000 + i % 100.
const emg = (options = {}) => writeLogger({start: UTC, samples: 54000, value: i => [1000 + i % 100], ...options});

async function withPage(name, run, night = sample()) {
  const env = Object.assign(await BACKENDS[name](browser), {name});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sensor-'));
  try {
    const page = await env.context.newPage(), errors = [];
    await page.setViewportSize({width: 1200, height: 900});
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(env.origin + env.blank);
    await page.evaluate(async ([module, files]) => {
      const archive = await (await import(module)).openArchive();
      await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
      archive.close();
    }, [env.module, encode(night)]);
    await page.goto(env.origin + '/app/');
    await page.locator('#folder:enabled').waitFor();
    // I file scelti restano sul disco: la pagina li rilegge a ogni modifica.
    let count = 0;
    const choose = async files => {
      const folder = path.join(dir, String(count++));
      fs.mkdirSync(folder);
      for (const f of files) fs.writeFileSync(path.join(folder, f.path), f.data);
      await page.locator('#sensor-files').setInputFiles(files.map(f => path.join(folder, f.path)));
    };
    await run(page, choose, env);
    assert.deepEqual(errors, []);
  } finally { fs.rmSync(dir, {recursive: true, force: true}); await env.close(); }
}
const both = (title, run, night) => { for (const name of Object.keys(BACKENDS)) test(`${name}: ${title}`, () => withPage(name, run, night)); };

const settle = page => page.evaluate(async () => { for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame); });
const text = (page, id) => page.locator('#' + id).textContent();
const ready = page => page.locator('#sensor-confirm:enabled').waitFor();
const status = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.getElementById('status').textContent), pattern.source);
async function confirm(page) {
  await ready(page);
  await page.locator('#sensor-confirm').click();
  await status(page, /collegati/);
}
async function openNight(page, key = NIGHT) {
  if (await page.locator('#night').isVisible()) await page.locator('#night-close').click();
  await page.locator('#chart').press('End');
  if (key === NIGHT) await page.locator('#chart').press('ArrowLeft');
  await page.locator('#open-night').click();
  await page.waitForFunction(() => document.getElementById('night-summary').textContent);
  await settle(page);
}
const plot = (page, signal) => page.locator(`.signal[data-signal="${signal}"] .plot`);
async function hover(page, signal, fraction) {
  await plot(page, signal).scrollIntoViewIfNeeded();
  const box = await plot(page, signal).boundingBox();
  await page.mouse.move(box.x + 60 + fraction * (box.width - 72), box.y + 80);
  await settle(page);
  return page.locator(`.signal[data-signal="${signal}"] .cursor`).textContent();
}
const signals = page => page.locator('.signal').evaluateAll(list => list.map(e => e.dataset.signal));
const BINARY = 'sensor:mV:EMG massetere';

both('un manifest passa dall\'anteprima al grafico, con nome e unità scelti, eventi e cursore', async (page, choose) => {
  await choose(writeManifest({start: UTC}));
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /Registrazione con manifest · orologio del ventilatore: dalle 22:00:00 alle 22:00:00 · nessuno scarto.* eventi: 1/);
  assert.equal(await page.locator('#sensor-night').inputValue(), NIGHT);
  assert.equal(await page.locator('#sensor-rate-field').isVisible(), false);
  await page.getByLabel('Nome del canale masseter').fill('Massetere <b>');
  await confirm(page);
  await openNight(page);
  assert.ok((await signals(page)).includes('sensor:mV:Massetere <b>'));
  // Il nome viene da un file esterno: resta testo.
  assert.equal(await page.locator('#night b').count(), 0);
  assert.match(await text(page, 'sensor-list'), /Logger sintetico · 22:00:00 - 22:00:00 · fuso Europe\/Rome/);
  await page.locator('.sensor-events button').click();
  await settle(page);
  assert.equal(await page.locator('#span').inputValue(), '120');
  // All'inizio dell'intervallo c'è il primo campione; a metà non c'è nulla.
  assert.match(await hover(page, 'sensor:mV:Massetere <b>', 0), /^22:00:00 · 1\.?380 mV$/);
  assert.match(await hover(page, 'sensor:mV:Massetere <b>', 0.5), /nessun dato$/);
});

both('il logger senza ora_mac chiede l\'inizio; la scelta del segnale resta tra le notti', async (page, choose) => {
  await choose(emg({anchor: null}));
  await page.waitForFunction(() => /manca l'ora/.test(document.getElementById('sensor-times').textContent));
  assert.ok(await page.locator('#sensor-confirm').isDisabled());
  assert.equal(await page.locator('#sensor-zone-field').isVisible(), false);
  await page.locator('#sensor-start').fill('2026-12-20T22:00:00');
  await page.locator('#sensor-start').blur();
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /dalle 22:00:00 alle 22:08:59 · .*ora inserita a mano/);
  await confirm(page);
  await openNight(page);
  const label = 'sensor:mV:EMG massetere - logger sintetico';
  assert.ok((await signals(page)).includes(label));
  assert.match(await text(page, 'sensor-list'), /ora inserita a mano/);
  await page.locator('#span').selectOption('120');
  await settle(page);
  assert.match(await hover(page, label, 0.5), /^22:0\d:\d\d,\d{3} · 1\.?0\d\d mV$|^22:0\d:\d\d · 1\.?0\d\d mV$/);
  await page.locator(`#signals input[value="${label}"]`).uncheck();
  await openNight(page, '2026-12-21');
  await openNight(page);
  assert.equal((await signals(page)).includes(label), false);
});

both('un CSV semplice si mappa a mano; righe guaste visibili, canale illeggibile non selezionabile', async (page, choose) => {
  const rows = Array.from({length: 600}, (_, i) => `${i},${97 - (i % 2)},x`);
  rows[5] = 'abc,97,x';
  await choose([{path: 'spo2.csv', data: csv(['secondi,spo2,rotto', ...rows])}]);
  await page.waitForFunction(() => /manca l'ora/.test(document.getElementById('sensor-times').textContent));
  assert.equal(await page.locator('#sensor-time').inputValue(), 'secondi');
  assert.equal(await page.locator('#sensor-time-unit').inputValue(), 'rel-s');
  assert.equal(await page.getByRole('checkbox', {name: 'rotto'}).isDisabled(), true);
  assert.match(await text(page, 'sensor-channels'), /riga 7: il tempo non è un numero/);
  await page.locator('#sensor-start').fill('2026-12-20T22:00:00');
  await page.locator('#sensor-rate').fill('1');
  await page.locator('#sensor-rate').blur();
  await ready(page);
  await page.getByLabel('Unità del canale spo2').fill('%');
  await confirm(page);
  await openNight(page);
  assert.deepEqual((await signals(page)).filter(s => s.startsWith('sensor:')), ['sensor:%:spo2']);
});

both('due ora_mac che non concordano si segnalano, e i campioni a fondo scala si contano come esclusi', async (page, choose) => {
  await choose(emg({value: i => [i === 100 ? 3300 : 1000 + i % 100], header: ['# minimo_valido,mV,0', '# massimo_valido,mV,3100'],
    events: [{after: 53999, text: `# evento,ora_mac,53999,${UTC + 539990 + 40}`}]}));
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /differiscono di 40 ms/);
  assert.match(await text(page, 'sensor-channels'), /da 1\.?000 a 1\.?099, 1 esclusi/);
  await confirm(page);
  await openNight(page);
  assert.match(await text(page, 'sensor-list'), /differiscono di 40 ms.*1 campioni esclusi/);
});

both('cambiando i campi conta solo l\'ultima anteprima, e annullare non salva', async (page, choose) => {
  await choose(emg({anchor: null}));
  await page.waitForFunction(() => /manca l'ora/.test(document.getElementById('sensor-times').textContent));
  // Due richieste una dopo l'altra: la prima risposta, superata, si ignora.
  await page.evaluate(() => {
    const start = document.getElementById('sensor-start');
    for (const value of ['2026-07-01T22:00:00', '2026-12-20T22:00:00']) { start.value = value; start.dispatchEvent(new Event('change')); }
  });
  await ready(page);
  assert.equal(await page.locator('#sensor-night').inputValue(), NIGHT);
  // Finché la nuova anteprima non è sullo schermo non si conferma, nemmeno toccando un nome.
  assert.equal(await page.evaluate(() => {
    const start = document.getElementById('sensor-start');
    start.value = '2026-12-20T22:05:00';
    start.dispatchEvent(new Event('change'));
    document.querySelector('#sensor-channels input[aria-label^="Nome"]').dispatchEvent(new Event('input'));
    return document.getElementById('sensor-confirm').disabled;
  }), true);
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /dalle 22:05:00/);
  await page.locator('#sensor-cancel').click();
  assert.equal(await page.locator('#sensor-preview').isVisible(), false);
  // Dopo un file senza ora, un fuso sbagliato nel manifest si può ancora correggere.
  await choose(writeManifest({start: UTC, change: m => { m.time_zone = 'Europe/Roma'; return m; }}));
  await status(page, /Fuso non valido/);
  await page.locator('#sensor-zone').fill('Europe/Rome');
  await page.locator('#sensor-zone').blur();
  await ready(page);
  await page.locator('#sensor-cancel').click();
  await openNight(page);
  assert.equal(await page.locator('#night-sensors').isVisible(), false);
});

test('portatile: un sensore illeggibile non toglie gli altri grafici', async () => {
  await withPage('portatile', async (page, choose, env) => {
    await choose(emg());
    await confirm(page);
    const sources = await page.evaluate(() => fetch('/api/sources', {headers: {'X-Sleep-Guardian': '1'}}).then(r => r.json()));
    fs.rmSync(path.join(env.server.dir, 'sources', sources.find(s => s.path.endsWith('/index.bin')).sha256));
    await openNight(page);
    const label = 'sensor:mV:EMG massetere - logger sintetico';
    assert.ok((await signals(page)).includes(label));
    assert.equal(await page.locator('#night-status').textContent(), '');
    assert.equal(await page.locator('.signal[data-signal="Press.2s"] canvas').count(), 1);
  });
});

// Scarto a mano e cambio d'ora (SG-23).
const type = async (page, id, value) => { await page.locator('#' + id).fill(value); await page.locator('#' + id).blur(); };
const shows = (page, id, pattern) => page.waitForFunction(([id, source]) => new RegExp(source).test(document.getElementById(id).textContent), [id, pattern.source]);

both('lo scarto si vede nell\'anteprima, si corregge dalla notte senza perdere lo zoom e si annulla', async (page, choose) => {
  await choose(writeManifest({start: UTC}));
  await ready(page);
  // Due modifiche di fila: vale l'ultima, anche se la prima risposta arriva dopo.
  await page.evaluate(() => { const input = document.getElementById('sensor-offset'); for (const value of ['5', '30']) { input.value = value; input.dispatchEvent(new Event('change')); } });
  await ready(page);
  await settle(page);
  assert.match(await text(page, 'sensor-times'), /dalle 22:00:30 alle 22:00:30 · .*scarto a mano di 30 s/);
  await confirm(page);
  await openNight(page);
  assert.match(await text(page, 'sensor-list'), /22:00:30 - 22:00:30 · .*scarto a mano di 30 s/);
  await page.locator('#span').selectOption('120');
  await settle(page);
  const range = await text(page, 'range');
  await page.getByRole('button', {name: /^Correggi l'orario di Logger/}).press('Enter');
  assert.equal(await page.locator('#align-offset').inputValue(), '30');
  await type(page, 'align-offset', '10');
  await shows(page, 'align-times', /22:00:10/);
  await page.locator('#align-confirm').click();
  await status(page, /Scarto salvato/);
  await settle(page);
  assert.equal(await text(page, 'range'), range);
  assert.match(await text(page, 'sensor-list'), /scarto a mano di 10 s/);
  assert.equal(await page.locator('#align').isVisible(), false);

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name: /^Ripristina i tempi iniziali di Logger/}).click();
  await status(page, /Tempi iniziali ripristinati/);
  await settle(page);
  assert.doesNotMatch(await text(page, 'sensor-list'), /scarto a mano/);
  assert.equal(await page.getByRole('button', {name: /^Ripristina i tempi/}).count(), 0);

  await page.getByRole('button', {name: /^Correggi l'orario di Logger/}).click();
  await type(page, 'align-offset', '999999999');
  await shows(page, 'align-times', /nessuna notte si sovrappone/);
  assert.ok(await page.locator('#align-confirm').isDisabled());
  await type(page, 'align-offset', '86400');
  await page.locator('#align-confirm:enabled').waitFor();
  assert.equal(await page.locator('#align-night').inputValue(), '2026-12-21');
  await page.locator('#align-confirm').click();
  await status(page, /nella notte del 2026-12-21/);
  await settle(page);
  assert.equal(await page.locator('#night-sensors').isVisible(), false);
});

const START = Date.UTC(2026, 9, 24, 23);
const autumn = [{path: `DATALOG/20261024/${stamp(START)}_PLD.edf`, data: therapyFile('PLD', 0, START, 18000, {'Press.2s': 9})}];

both('al cambio d\'ora le due anteprime chiedono prima di collegare', async (page, choose) => {
  await choose(writeManifest({start: Date.UTC(2026, 9, 25, 1, 5)}));
  await shows(page, 'sensor-times', /l'ora cambia/);
  assert.ok(await page.locator('#sensor-confirm').isDisabled());
  await page.locator('#sensor-clock').selectOption('before');
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /dalle 03:05:00/);
  assert.doesNotMatch(await text(page, 'sensor-times'), /l'ora cambia/);
  await page.locator('#sensor-cancel').click();

  const band = writePolar({night: 0, start: Date.UTC(2026, 9, 25, 0, 55), fragments: 9, fragmentSeconds: 60, timeZone: 'Europe/Rome'});
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-polar-'));
  try {
    for (const f of band) fs.writeFileSync(path.join(dir, f.path), f.data);
    await page.locator('#polar-files').setInputFiles(band.map(f => path.join(dir, f.path)));
    await shows(page, 'polar-times', /l'ora cambia/);
    assert.ok(await page.locator('#polar-confirm').isDisabled());
    await page.locator('#polar-clock').selectOption('follow');
    await status(page, /tornano indietro/);
    assert.ok(await page.locator('#polar-confirm').isDisabled());
    await page.locator('#polar-clock').selectOption('after');
    await page.locator('#polar-confirm:enabled').waitFor();
    await page.locator('#polar-confirm').click();
    await status(page, /collegata/);
    // Reimportando con un altro fuso la correzione di prima si azzera e lo si legge.
    await page.locator('#polar-files').setInputFiles(band.map(f => path.join(dir, f.path)));
    await shows(page, 'polar-times', /l'ora cambia/);
    await type(page, 'polar-offset', '19');
    await page.locator('#polar-clock').selectOption('after');
    await page.locator('#polar-confirm:enabled').click();
    await status(page, /collegata/);
    await page.locator('#polar-files').setInputFiles(band.map(f => path.join(dir, f.path)));
    await page.locator('#polar-clock').selectOption('before');
    await shows(page, 'polar-times', /correzione di 19 s è azzerata/);
    assert.equal(await page.locator('#polar-offset').inputValue(), '0');
  } finally { fs.rmSync(dir, {recursive: true, force: true}); }
}, autumn);

both('uno scarto scritto mentre l\'anteprima legge resta, e due clic sulla conferma non tolgono lo zoom', async (page, choose) => {
  await choose(writeManifest({start: UTC}));
  await ready(page);
  // Si scrive senza uscire dal campo; intanto arriva un'altra anteprima.
  await page.evaluate(() => {
    const input = document.getElementById('sensor-offset');
    input.value = '30'; input.dispatchEvent(new Event('input'));
    document.getElementById('sensor-zone').dispatchEvent(new Event('change'));
  });
  await ready(page);
  await settle(page);
  assert.equal(await page.locator('#sensor-offset').inputValue(), '30');
  assert.match(await text(page, 'sensor-times'), /scarto a mano di 30 s/);
  await confirm(page);
  await openNight(page);
  await page.locator('#span').selectOption('120');
  await settle(page);
  const range = await text(page, 'range');
  await page.getByRole('button', {name: /^Correggi l'orario di Logger/}).click();
  await type(page, 'align-offset', '10');
  await shows(page, 'align-times', /22:00:10/);
  await page.evaluate(() => { const button = document.getElementById('align-confirm'); button.click(); button.click(); });
  await status(page, /Scarto salvato/);
  await settle(page);
  assert.equal(await text(page, 'range'), range);
});

// Canale binario a 1 kHz (SG-24): due tratti di due minuti, con due secondi di buco.
const binary = at => writeRegular({start: UTC, pieces: [{at: 0, count: 120000}, {at, count: 120000}]});

both('un canale binario si importa, mostra panorama e dettaglio e porta alla pausa', async (page, choose) => {
  // I file binari si scelgono anche dalla finestra del sistema.
  assert.equal(await page.locator('#sensor-files').getAttribute('accept'), null);
  await choose(binary(122000));
  await ready(page);
  assert.match(await text(page, 'sensor-times'), /pause: 1/);
  await confirm(page);
  await openNight(page);
  assert.ok((await signals(page)).includes(BINARY) && (await signals(page)).includes('Press.2s'));
  const pause = page.getByRole('button', {name: /pausa di 2 s/});
  assert.match(await pause.textContent(), /^22:01:59/);
  await page.locator('#span').selectOption('all');
  await settle(page);
  assert.match(await hover(page, BINARY, 0), /\d mV/);
  await pause.press('Enter');
  await settle(page);
  assert.equal(await text(page, 'range'), '22:00:59 - 22:02:59');
  assert.match(await hover(page, BINARY, .5), /nessun dato|mV/);
  assert.equal(await page.locator('#night-status').textContent(), '');
});

both('il confine tra due file contigui non è una pausa', async (page, choose) => {
  await choose(binary(120000));
  await ready(page);
  assert.doesNotMatch(await text(page, 'sensor-times'), /pause/);
  await confirm(page);
  await openNight(page);
  assert.equal(await page.getByRole('button', {name: /pausa/}).count(), 0);
});

test('il grafico non stacca la linea tra un tratto e quello che lo prosegue', async () => {
  await withPage('browser', async page => {
    // Quante volte la penna si posa, disegnando due tratti di due campioni.
    const moves = joined => page.evaluate(async joined => {
      const {createPlot} = await import('/app/plot.js');
      const plot = createPlot({onZoom() {}, onPan() {}, onCursor() {}, onNote() {}});
      document.body.append(plot.element);
      let count = 0;
      const moveTo = CanvasRenderingContext2D.prototype.moveTo;
      CanvasRenderingContext2D.prototype.moveTo = function (...a) { count++; return moveTo.apply(this, a); };
      const part = (start, more) => ({start, dt: .001, values: Float64Array.of(1, 2), ...more});
      plot.show({start: 0, end: 10, overlay: null, events: [], notes: [], window: {lo: 1, hi: 2, segments: [part(0), part(5, joined && {joined: true})]}});
      CanvasRenderingContext2D.prototype.moveTo = moveTo;
      plot.element.remove();
      return count;
    }, joined);
    assert.deepEqual([await moves(true), await moves(false)], [1, 2]);
  });
});
