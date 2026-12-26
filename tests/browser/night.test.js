// SPDX-License-Identifier: GPL-3.0-or-later
// La vista della notte provata dalla pagina, sui due archivi.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {chromium} = require('playwright');
const {encode, settle, BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile, stamp} = require('../synthetic/sample-night.js');
const {writeEDF} = require('../synthetic/edf.js');
const {writeRegular} = require('../synthetic/sensor.js');
const {philipsCard, flow, events: philipsEvents, later, laterSummary} = require('../synthetic/philips-card.js');
const {brp, expected} = require('../synthetic/flow.js');

const START = Date.UTC(2026, 11, 20, 22);
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// save apre ogni disegno di un grafico della notte. Le risposte del worker si possono trattenere.
const spy = () => {
  window.draws = 0;
  const save = CanvasRenderingContext2D.prototype.save;
  CanvasRenderingContext2D.prototype.save = function () { window.draws++; return save.call(this); };
  window.posted = [];
  window.held = [];
  const Original = window.Worker;
  window.Worker = class extends Original {
    postMessage(message, ...rest) { window.posted.push(message); super.postMessage(message, ...rest); }
    set onmessage(handler) {
      this.addEventListener('message', e => {
        const asked = window.posted.find(m => m.id && m.id === e.data.id);
        if (asked && window.hold?.(asked)) window.held.push(() => handler(e)); else handler(e);
      });
    }
  };
};
const sample = () => sampleNight().filter(f => f.path.endsWith('.edf'));
// La sera del 21: solo un file PLD, pressione 9.
const other = () => {
  const start = START + 86400000;
  return {path: `DATALOG/20261221/${stamp(start)}_PLD.edf`, data: therapyFile('PLD', 0, start, 600, {'Press.2s': 9})};
};
const store = (page, module, files) => page.evaluate(async ([module, files]) => {
  const archive = await (await import(module)).openArchive();
  await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
  archive.close();
}, [module, encode(files)]);

async function withNights(name, run, {files = [...sample(), other()], ...options} = {}) {
  const env = await BACKENDS[name](browser);
  try {
    await env.context.addInitScript(spy);
    const page = await env.context.newPage(), errors = [];
    await page.setViewportSize({width: 1200, height: 900});
    if (options.scale) await (await env.context.newCDPSession(page)).send('Emulation.setDeviceMetricsOverride', {width: 1200, height: 900, deviceScaleFactor: options.scale, mobile: false});
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(env.origin + env.blank);
    await store(page, env.module, files);
    await openApp(page, env);
    await run(page, env);
    assert.deepEqual(errors, []);
  } finally { await env.close(); }
}
const both = (title, run, options) => { for (const name of Object.keys(BACKENDS)) test(`${name}: ${title}`, () => withNights(name, run, options)); };
async function openApp(page, env) {
  await page.goto(env.origin + '/app/');
  await page.locator('#folder:enabled').waitFor();
}
const text = (page, id) => page.locator('#' + id).textContent();
async function openNight(page, key) {
  const steps = {'2026-12-21': 0, '2026-12-20': 1, '2026-12-19': 2}[key];
  await page.locator('#chart').press('End');
  for (let i = 0; i < steps; i++) await page.locator('#chart').press('ArrowLeft');
  await page.locator('#open-night').click();
  await page.waitForFunction(() => document.getElementById('night-summary').textContent);
  await settle(page);
}
const plot = (page, signal) => page.locator(`.signal[data-signal="${signal}"] .plot`);
const signals = page => page.locator('.signal').evaluateAll(list => list.map(e => e.dataset.signal));
// Il grafico va da 60 a larghezza-12 e da 10 a 150 px.
const xAt = async (page, signal, fraction) => { await plot(page, signal).scrollIntoViewIfNeeded(); const box = await plot(page, signal).boundingBox(); return {x: box.x + 60 + fraction * (box.width - 72), y: box.y + 80}; };
async function hover(page, signal, fraction) {
  const {x, y} = await xAt(page, signal, fraction);
  await page.mouse.move(x, y);
  await settle(page);
  return page.locator('.signal').evaluateAll(list => Object.fromEntries(list.map(e => {
    const line = e.querySelector('.cursor');
    return [e.dataset.signal, line.hidden ? null : line.textContent];
  })));
}
async function drag(page, signal, from, to, shift) {
  const a = await xAt(page, signal, from), b = await xAt(page, signal, to);
  if (shift) await page.keyboard.down('Shift');
  await page.mouse.move(a.x, a.y);
  await page.mouse.down();
  await page.mouse.move((a.x + b.x) / 2, a.y);
  await page.mouse.move(b.x, b.y);
  await page.mouse.up();
  if (shift) await page.keyboard.up('Shift');
  await settle(page);
}
// Le altezze (px dall'alto) in cui c'è la curva, in una frazione dell'intervallo.
const curve = (page, signal, fraction, color = '--curve') => plot(page, signal).evaluate((host, [fraction, color]) => {
  const canvas = host.querySelector('canvas'), dpr = devicePixelRatio, x = Math.round((60 + fraction * (host.clientWidth - 72)) * dpr);
  const probe = document.createElement('i');
  probe.style.color = `var(${color})`;
  host.append(probe);
  const [r, g, b] = getComputedStyle(probe).color.match(/\d+/g).map(Number);
  probe.remove();
  const {data} = canvas.getContext('2d').getImageData(x, 0, 1, canvas.height), found = [];
  for (let y = 0; y < canvas.height; y++) if (Math.abs(data[4 * y] - r) + Math.abs(data[4 * y + 1] - g) + Math.abs(data[4 * y + 2] - b) < 60) found.push(y / dpr);
  return found.length ? [Math.round(found[0]), Math.round(found.at(-1))] : null;
}, [fraction, color]);
const near = (actual, expected, what) => assert.ok(actual && actual.every((v, i) => Math.abs(v - expected[i]) <= 2), `${what}: ${actual} invece di ${expected}`);
const DEFAULTS = ['Flow.40ms', 'Press.2s', 'Leak.2s', 'FlowLim.2s', 'glasgow'];

for (const scale of [1, 2]) both(`dalla barra al flusso, poi fino ai campioni, a densità ${scale}×`, async page => {
  assert.ok(await page.locator('#open-night').isDisabled());
  await openNight(page, '2026-12-20');
  assert.equal(await page.locator('#home').isVisible(), false);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'night-title');
  assert.equal(await text(page, 'night-title'), 'Notte del 2026-12-20');
  assert.equal(await text(page, 'night-summary'), '3 h 00 min di uso · 3 tratti · dalle 22:00:00 alle 01:30:00, ora dell\'apparecchio');
  assert.equal(await text(page, 'range'), '22:00:00 - 01:30:00');
  assert.deepEqual(await signals(page), DEFAULTS);
  // Canvas largo quanto la vista, con i pixel dello schermo.
  assert.deepEqual(await plot(page, 'Flow.40ms').evaluate(e => { const c = e.querySelector('canvas'); return [c.getBoundingClientRect().width, c.width]; }),
    await plot(page, 'Flow.40ms').evaluate((e, scale) => [e.clientWidth, Math.round(e.clientWidth * scale)], scale));
  // Flusso da -30 a 30 con un margine dell'8%: da 19,7 a 140,3 px. Vuoto tra 1:00 e 1:15 di registrazione.
  near(await curve(page, 'Flow.40ms', 0.1), [20, 140], 'flusso intero');
  assert.equal(await curve(page, 'Flow.40ms', 4000 / 12600), null);
  // Una scala sola per EPAP 4 e IPAP 6, 8 e 10: da 3,52 a 10,48.
  near(await curve(page, 'Press.2s', 0.1), [100, 100], 'pressione 6');
  near(await curve(page, 'Press.2s', 0.5), [60, 60], 'pressione 8');
  for (const fraction of [0.1, 0.5, 0.95]) near(await curve(page, 'Press.2s', fraction, '--epap'), [140, 140], 'EPAP 4');
  assert.equal(await curve(page, 'Press.2s', 4000 / 12600, '--epap'), null);
  assert.equal(await curve(page, 'Flow.40ms', 0.1, '--epap'), null);
  assert.equal(await page.locator('.signal[data-signal="Press.2s"] .legend').textContent(), 'IPAPEPAP');
  assert.equal(await page.locator('.signal[data-signal="Flow.40ms"] .legend').count(), 0);
  near(await curve(page, 'Press.2s', 0.95), [20, 20], 'pressione 10');

  // La linea dell'evento a 600 s sta sopra il flusso.
  assert.ok((await Promise.all([-1, 0, 1].map(px => curve(page, 'Flow.40ms', 600 / 12600 + px / 1100, '--event')))).some(Boolean));

  // Dieci secondi dall'inizio: onda quadra, 2 s su e 2 s giù.
  await page.locator('#span').selectOption('10');
  await settle(page);
  assert.equal(await text(page, 'range'), '22:00:00 - 22:00:10');
  near(await curve(page, 'Flow.40ms', 0.1), [20, 20], 'flusso su');
  near(await curve(page, 'Flow.40ms', 0.3), [140, 140], 'flusso giù');
}, {scale});

test('zoom: trascinare, spostare, frecce, annulla, Esc ed eventi', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    const range = () => text(page, 'range');
    const span = () => page.locator('#span').inputValue();
    // Un clic non cambia nulla.
    await drag(page, 'Flow.40ms', 0.5, 0.501);
    assert.equal(await range(), '22:00:00 - 01:30:00');
    assert.ok(await page.locator('#undo-zoom').isDisabled());
    // Da destra a sinistra vale come da sinistra a destra: un quarto della notte.
    await drag(page, 'Press.2s', 0.5, 0.25);
    const seconds = async () => (await range()).split(' - ').map(t => { const [h, m, s] = t.replace(',', '.').split(':').map(Number); return (h < 12 ? h + 24 : h) * 3600 + m * 60 + s - 22 * 3600; });
    let [from, to] = await seconds();
    assert.ok(Math.abs(from - 3150) < 15 && Math.abs(to - 6300) < 15, await range());
    assert.equal(await span(), 'custom');
    // Maiusc e trascinare verso sinistra: si va avanti di mezzo intervallo.
    await drag(page, 'Flow.40ms', 0.75, 0.25, true);
    [from, to] = await seconds();
    assert.ok(Math.abs(from - 4725) < 25 && Math.abs(to - 7875) < 25, await range());
    await page.locator('#undo-zoom').click();
    assert.equal(await range(), '22:00:00 - 01:30:00');
    assert.equal(await span(), 'all');

    await page.locator('#span').selectOption('600');
    await page.locator('#later').click();
    assert.equal(await range(), '22:08:00 - 22:18:00');
    await page.locator('#night-title').press('ArrowRight');
    assert.equal(await range(), '22:16:00 - 22:26:00');
    for (let i = 0; i < 3; i++) await page.locator('#night-title').press('ArrowLeft');
    assert.equal(await range(), '22:00:00 - 22:10:00');
    assert.ok(await page.locator('#earlier').isDisabled());
    await page.locator('#night-title').press('Escape');
    assert.equal(await range(), '22:00:00 - 01:30:00');

    // Dieci eventi. Quello alle 23:23:20 (5.000 s) si vede in due minuti, al centro.
    const events = await page.locator('#events button').allTextContents();
    assert.equal(events.length, 10);
    assert.deepEqual([events[0], events[1], events[5]], ['22:10:00 · Apnea ostruttiva · 12 s', '22:15:00 · Ipopnea · 15 s', '23:23:20 · Apnea ostruttiva · 12 s']);
    await page.locator('#events button').nth(5).click();
    await settle(page);
    assert.equal(await range(), '23:22:20 - 23:24:20');
    assert.equal(await span(), '120');
    // Lo zoom massimo è 0,2 s.
    for (let i = 0; i < 6; i++) await drag(page, 'Flow.40ms', 0.5, 0.52);
    [from, to] = (await range()).split(' - ').map(t => Number(t.slice(-6).replace(',', '.')));
    assert.ok(Math.abs(to - from - 0.2) < 0.0015, await range());
  });
});

test('il cursore dice il campione, le curve non si ridisegnano, nelle lacune restano linea e ora', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    // Notte intera, dove si disegnano gli estremi: il valore è un campione, +30 o -30 secondo l'istante.
    for (const fraction of [0.0501, 0.0713, 0.1007, 0.4999, 0.9203]) {
      const shown = await hover(page, 'Flow.40ms', fraction);
      const [clock, value] = shown['Flow.40ms'].split(' · ');
      const {x} = await xAt(page, 'Flow.40ms', fraction), box = await plot(page, 'Flow.40ms').boundingBox();
      // Il puntatore arriva alla pagina con la sua posizione, da cui si ricava l'istante.
      const seconds = (x - box.x - 60) / (box.width - 72) * 12600, tract = seconds < 3600 ? 0 : seconds < 9900 ? 4500 : 10800;
      const index = Math.round((seconds - tract) / 0.04);
      assert.equal(value, index % 100 < 50 ? '30 L/min' : '-30 L/min', `${fraction} ${clock}`);
      assert.equal(shown['Press.2s'], `${clock} · IPAP ${{0: 6, 4500: 8, 10800: 10}[tract]} cmH2O · EPAP 4 cmH2O`);
      assert.match(shown['FlowLim.2s'], /· 0(,2)?$/);
    }
    // Lacuna tra le 23:00 e le 23:15.
    const gap = await hover(page, 'Press.2s', 4050 / 12600);
    for (const signal of DEFAULTS) assert.match(gap[signal], signal === 'Press.2s' ? /^23:07:[23]\d · IPAP nessun dato · EPAP nessun dato$/ : signal === 'glasgow' ? /^23:07:[23]\d · nessuna inspirazione$/ : /^23:07:[23]\d · nessun dato$/);
    const lines = await page.locator('.cursor').evaluateAll(list => new Set(list.map(e => e.style.left)).size);
    assert.equal(lines, 1);

    const before_ = await page.evaluate(() => window.draws);
    const {x, y} = await xAt(page, 'Flow.40ms', 0), seen = new Set();
    for (let i = 0; i < 100; i++) { await page.mouse.move(x + i * 5, y); seen.add(await page.locator('.cursor').first().textContent()); }
    await settle(page);
    assert.equal(await page.evaluate(() => window.draws), before_);
    assert.ok(seen.size > 20);
    await page.mouse.move(5, 5);
    await settle(page);
    assert.equal(await page.locator('.cursor:visible').count(), 0);
  });
});

test('una risposta in ritardo del cursore non mette il valore di prima nel punto nuovo', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    await hover(page, 'Press.2s', 0.1);
    await page.evaluate(() => { window.hold = m => m.method === 'getSamples'; });
    await hover(page, 'Press.2s', 0.5);
    for (const fraction of [0.6, 0.7, 0.95]) await hover(page, 'Press.2s', fraction);
    // Finché non risponde, linea e valore restano insieme dov'erano.
    const state = () => plot(page, 'Press.2s').locator('.cursor').evaluate(e => [parseFloat(e.style.left), e.textContent.split(' · ')[1]]);
    const width = (await plot(page, 'Press.2s').boundingBox()).width - 72;
    let [left, value] = await state();
    assert.ok(Math.abs(left - 60 - 0.1 * width) < 1);
    assert.equal(value, 'IPAP 6 cmH2O');
    // Una sola domanda in corso, poi solo l'ultima posizione.
    const asked = await page.evaluate(() => { window.hold = null; const n = window.held.length; window.held.splice(0).forEach(f => f()); return n; });
    assert.equal(asked, 1);
    await settle(page);
    [left, value] = await state();
    assert.ok(Math.abs(left - 60 - 0.95 * width) < 1);
    assert.equal(value, 'IPAP 10 cmH2O');
  });
});

both('cambiando notte i grafici si svuotano e la risposta di prima non entra', async page => {
  await openNight(page, '2026-12-20');
  // La finestra della notte del 20 resta in viaggio mentre si apre quella del 21.
  await page.evaluate(() => { window.hold = m => m.args?.[0] === '2026-12-20'; });
  await page.locator('#span').selectOption('3600');
  await settle(page);
  await page.locator('#night-next').click();
  await page.waitForFunction(() => /0 h 10 min/.test(document.getElementById('night-summary').textContent));
  await settle(page);
  assert.equal(await text(page, 'night-title'), 'Notte del 2026-12-21');
  const cancelled = await page.evaluate(() => window.posted.filter(m => m.cancel).map(m => window.posted.find(p => p.id === m.cancel).method));
  assert.ok(cancelled.includes('getSignalWindow'));
  const drawn = await page.evaluate(() => window.draws);
  assert.ok(await page.evaluate(() => { const n = window.held.length; window.held.splice(0).forEach(f => f()); return n; }) > 0);
  await settle(page);
  assert.equal(await page.evaluate(() => window.draws), drawn);
  assert.equal(await text(page, 'range'), '22:00:00 - 22:10:00');
  assert.match((await hover(page, 'Press.2s', 0.5))['Press.2s'], / · IPAP 9 cmH2O · EPAP 4 cmH2O$/);
  // Nella notte del 21 il flusso non c'è, quindi nemmeno Glasgow, e tornando indietro ricompare al suo posto.
  assert.deepEqual(await signals(page), DEFAULTS.slice(1, -1));
  assert.equal(await text(page, 'events-note'), 'Eventi non disponibili.');
  assert.ok(await page.locator('#night-next').isDisabled());

  // Anche l'apertura stessa: si passa oltre prima che la notte sia arrivata.
  await page.evaluate(() => { window.hold = m => m.method === 'getNight' && m.args[0] === '2026-12-20'; });
  await page.locator('#night-previous').click();
  await settle(page);
  assert.equal(await page.locator('#night-body').isVisible(), false);
  await page.locator('#night-previous').click();
  await page.waitForFunction(() => /4 h 00 min/.test(document.getElementById('night-summary').textContent));
  await page.evaluate(() => { window.held.splice(0).forEach(f => f()); });
  await settle(page);
  assert.equal(await text(page, 'night-title'), 'Notte del 2026-12-19');
  assert.equal(await text(page, 'night-summary'), '4 h 00 min di uso');
  assert.match(await text(page, 'night-status'), /solo il riepilogo/);
  assert.equal(await page.locator('#night-body').isVisible(), false);
  await page.locator('#night-close').click();
  assert.equal(await page.locator('#home').isVisible(), true);
  assert.equal(await page.evaluate(() => document.activeElement.id), 'open-night');
});

both('segnali scelti e riordinati si ritrovano alla riapertura', async (page, env) => {
  // Il trascinamento di prova vuole i due grafici nello schermo insieme.
  await page.setViewportSize({width: 1200, height: 1500});
  await openNight(page, '2026-12-20');
  // Trascinando la maniglia: la limitazione di flusso prende il posto del flusso.
  await page.locator('.signal[data-signal="FlowLim.2s"] .handle').dragTo(page.locator('.signal[data-signal="Flow.40ms"]'));
  assert.deepEqual(await signals(page), ['FlowLim.2s', 'Flow.40ms', 'Press.2s', 'Leak.2s', 'glasgow']);
  // Con i pulsanti, senza perdere il fuoco.
  const down = page.getByRole('button', {name: 'Sposta giù: Flusso', exact: true});
  await down.press('Enter');
  assert.deepEqual(await signals(page), ['FlowLim.2s', 'Press.2s', 'Flow.40ms', 'Leak.2s', 'glasgow']);
  assert.ok(await down.evaluate(e => e === document.activeElement));
  await page.locator('#signals input[value="Leak.2s"]').uncheck();
  await page.locator('#signals input[value="RespRate.2s"]').check();
  await settle(page);
  const chosen = ['FlowLim.2s', 'Press.2s', 'Flow.40ms', 'glasgow', 'RespRate.2s'];
  assert.deepEqual(await signals(page), chosen);
  assert.match((await hover(page, 'RespRate.2s', 0.1))['RespRate.2s'], / · 15 bpm$/);
  // Un segnale tolto e rimesso dopo uno zoom mostra l'intervallo di adesso.
  await page.locator('#signals input[value="Press.2s"]').uncheck();
  await page.locator('#night-title').press('Escape');
  await drag(page, 'Flow.40ms', 0.9, 1);
  await page.locator('#signals input[value="Press.2s"]').check();
  await settle(page);
  near(await curve(page, 'Press.2s', 0.5), [20, 20], 'solo pressione 10');

  // Una notte senza flusso non ne perde il posto.
  await page.locator('#night-next').click();
  await settle(page);
  assert.deepEqual(await signals(page), ['FlowLim.2s', 'Press.2s', 'RespRate.2s']);
  await page.getByRole('button', {name: 'Sposta su: Frequenza respiratoria'}).click();
  await openApp(page, env);
  await openNight(page, '2026-12-20');
  assert.deepEqual(await signals(page), ['FlowLim.2s', 'RespRate.2s', 'Press.2s', 'Flow.40ms', 'glasgow']);

  for (const broken of ['{', 'null', '{"shown":3}']) {
    await page.evaluate(value => localStorage.setItem('sleep-guardian:night', value), broken);
    await openApp(page, env);
    await openNight(page, '2026-12-20');
    assert.deepEqual(await signals(page), DEFAULTS, broken);
  }
  for (const signal of DEFAULTS) await page.locator(`#signals input[value="${signal}"]`).uncheck();
  assert.equal(await text(page, 'plots'), 'Scegli almeno un segnale.');
});

test('un originale perso è nominato e il resto si vede', async () => {
  await withNights('portatile', async (page, env) => {
    const {DatabaseSync} = require('node:sqlite');
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true, timeout: 5000});
    for (const {sha256} of db.prepare("SELECT sha256 FROM sources WHERE path LIKE '%20261220_231500_BRP.EDF' OR path LIKE '%20261220%_EVE.EDF'").all())
      fs.rmSync(path.join(env.server.dir, 'sources', sha256));
    db.close();
    await openNight(page, '2026-12-20');
    const problems = await page.locator('#night-problems li').allTextContents();
    assert.equal(problems.length, 3);
    assert.match(problems[0], /^Originale non letto: DATALOG\/20261220\/20261220_220000_EVE\.EDF\./);
    assert.match(problems[1], /^Originale non letto: DATALOG\/20261220\/20261220_231500_BRP\.EDF\./);
    assert.equal(problems[2], 'Dati mancanti dalle 23:15:00 alle 00:45:00: all\'import c\'erano.');
    assert.equal(await text(page, 'events-note'), 'Eventi non disponibili.');
    assert.equal(await curve(page, 'Flow.40ms', 0.5), null);
    near(await curve(page, 'Flow.40ms', 0.1), [20, 140], 'flusso rimasto');
    near(await curve(page, 'Press.2s', 0.5), [60, 60], 'pressione');
  });
});

test('se il server si ferma si dice, e quando torna la notte si apre', async () => {
  await withNights('portatile', async (page, env) => {
    await env.context.route('**/api/**', route => route.abort());
    await page.locator('#chart').press('End');
    await page.locator('#open-night').click();
    await page.waitForFunction(() => /non risponde/.test(document.getElementById('night-status').textContent));
    await env.context.unroute('**/api/**');
    await page.locator('#night-previous').click();
    await page.waitForFunction(() => /3 h 00 min/.test(document.getElementById('night-summary').textContent));
  });
});

both('dopo un import la notte aperta si rilegge', async page => {
  await openNight(page, '2026-12-21');
  await page.locator('#span').selectOption('120');
  assert.match((await hover(page, 'Press.2s', 0.5))['Press.2s'], / · IPAP 9 cmH2O · EPAP 4 cmH2O$/);
  const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-')), file = path.join(card, other().path);
  fs.mkdirSync(path.dirname(file), {recursive: true});
  fs.writeFileSync(file, therapyFile('PLD', 0, START + 86400000, 1200, {'Press.2s': 11}));
  try {
    await page.locator('#folder').setInputFiles(card);
    await page.waitForFunction(() => /aggiornate 1/.test(document.getElementById('status').textContent));
    await page.waitForFunction(() => /0 h 20 min/.test(document.getElementById('night-summary').textContent));
    await settle(page);
    assert.equal(await text(page, 'range'), '22:00:00 - 22:20:00');
    assert.match((await hover(page, 'Press.2s', 0.5))['Press.2s'], / · IPAP 11 cmH2O · EPAP 4 cmH2O$/);
  } finally { fs.rmSync(card, {recursive: true, force: true}); }
});

test('uscito il puntatore, una risposta in ritardo non lascia la linea sul grafico', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    await hover(page, 'Flow.40ms', 0.05);
    await page.evaluate(() => { window.hold = m => m.method === 'getSamples'; });
    await hover(page, 'Flow.40ms', 0.1);
    await page.mouse.move(5, 5);
    await page.locator('#span').selectOption('3600');
    await settle(page);
    assert.equal(await page.evaluate(() => { window.hold = null; const n = window.held.length; window.held.splice(0).forEach(f => f()); return n; }), 1);
    await settle(page);
    assert.equal(await page.locator('.cursor:visible').count(), 0);
  });
});

test('dopo uno zoom la linea resta sul suo istante anche prima della risposta', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    await hover(page, 'Flow.40ms', 0.1);
    await page.evaluate(() => { window.hold = m => m.method === 'getSamples'; });
    await page.locator('#span').selectOption('3600');
    await settle(page);
    // 1.260 s su 3.600.
    const width = (await plot(page, 'Flow.40ms').boundingBox()).width - 72;
    const left = await plot(page, 'Flow.40ms').locator('.cursor').evaluate(e => parseFloat(e.style.left));
    assert.ok(Math.abs(left - 60 - 0.35 * width) < 4, `${left}`);
  });
});

test('due zoom di fila: vale il secondo, e in vista a linee la lacuna resta vuota', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    await page.evaluate(() => { window.hold = m => m.method === 'getSignalWindow'; });
    await page.locator('#span').selectOption('600');
    await settle(page);
    await page.evaluate(() => { window.hold = null; });
    await page.locator('#span').selectOption('3600');
    await settle(page);
    const drawn = await page.evaluate(() => window.draws);
    assert.equal(await page.evaluate(() => { const n = window.held.length; window.held.splice(0).forEach(f => f()); return n; }), 5);
    await settle(page);
    assert.equal(await page.evaluate(() => window.draws), drawn);

    await page.locator('#later').click();
    await settle(page);
    assert.equal(await text(page, 'range'), '22:48:00 - 23:48:00');
    near(await curve(page, 'Press.2s', 0.1), [80, 80], 'pressione 6');
    near(await curve(page, 'Press.2s', 0.6), [20, 20], 'pressione 8');
    // Le 23:07:30, a metà della lacuna.
    assert.equal(await curve(page, 'Press.2s', 0.325), null);

    // Ridimensionando, il canvas segue la vista.
    await page.setViewportSize({width: 700, height: 900});
    await settle(page);
    const [css, pixels] = await plot(page, 'Press.2s').evaluate(e => [e.clientWidth, e.querySelector('canvas').width]);
    assert.ok(css < 700);
    assert.equal(pixels, css);
  });
});

test('un import senza novità non sposta il fuoco, Esc vale anche dai comandi', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-21');
    await page.locator('#span').selectOption('120');
    await page.locator('#span').press('Escape');
    assert.equal(await text(page, 'range'), '22:00:00 - 22:10:00');
    const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-')), file = path.join(card, other().path);
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, other().data);
    try {
      await page.locator('#span').focus();
      await page.locator('#folder').setInputFiles(card);
      await page.waitForFunction(() => /Importate 0/.test(document.getElementById('status').textContent));
      await settle(page);
      assert.equal(await page.evaluate(() => document.activeElement.id), 'span');
      // Una casella viene ricreata e il pulsante si disattiva: il fuoco va al titolo, non si perde.
      for (const control of ['#signals input[value="Press.2s"]', '#later']) {
        await page.locator('#span').selectOption('120');
        await page.locator(control).focus();
        await page.evaluate(() => { document.getElementById('status').textContent = ''; });
        await page.locator('#folder:enabled').setInputFiles(card);
        await page.waitForFunction(() => /Importate 0/.test(document.getElementById('status').textContent));
        await settle(page);
        assert.equal(await page.evaluate(() => document.activeElement.id), 'night-title', control);
      }
    } finally { fs.rmSync(card, {recursive: true, force: true}); }
  });
});

const rows = (page, id) => page.locator(`#${id} tbody tr`).evaluateAll(list => list.map(tr => [...tr.cells].map(c => c.textContent)));
const show = (page, id) => page.locator(`#${id}`).evaluate(e => { e.open = true; });

test('senza EPAP la pressione resta sola, e l\'EPAP ha anche il suo grafico', async () => {
  const start = START + 2 * 86400000;
  const alone = {path: `DATALOG/20261222/${stamp(start)}_PLD.edf`, data: writeEDF({start, recordSeconds: 60, signals: [{label: 'Press.2s', unit: 'cmH2O', samples: 30, values: new Float64Array(300).fill(9)}]})};
  await withNights('browser', async page => {
    await page.locator('#chart').press('End');
    await page.locator('#open-night').click();
    await page.waitForFunction(() => document.getElementById('night-summary').textContent);
    await settle(page);
    near(await curve(page, 'Press.2s', 0.5), [80, 80], 'solo IPAP');
    assert.equal(await page.locator('.legend').count(), 0);
    assert.match((await hover(page, 'Press.2s', 0.5))['Press.2s'], /^\S+ · 9 cmH2O$/);
    await page.locator('#night-previous').click();
    await page.waitForFunction(() => /2026-12-21/.test(document.getElementById('night-title').textContent) && document.querySelector('.legend'));
    await page.locator('#signals input[value="EprPress.2s"]').check();
    await settle(page);
    near(await curve(page, 'EprPress.2s', 0.5), [80, 80], 'EPAP da sola');
    near(await curve(page, 'Press.2s', 0.5, '--epap'), [140, 140], 'EPAP sovrapposta');
    assert.match((await hover(page, 'Press.2s', 0.5))['EprPress.2s'], / · 4 cmH2O$/);
  }, {files: [...sample(), other(), alone]});
});

async function jump(page, time) {
  await page.locator('#goto-time').fill(time);
  await page.locator('#goto-time').press('Enter');
  await settle(page);
}
both('"Vai all\'ora" porta i grafici sull\'orario scritto', async page => {
  await openNight(page, '2026-12-20');
  await jump(page, '23:23:20');
  assert.equal(await text(page, 'range'), '23:18:20 - 23:28:20');
  await page.locator('#undo-zoom').click();
  assert.equal(await text(page, 'range'), '22:00:00 - 01:30:00');
  await page.locator('#span').selectOption('120');
  // Dopo mezzanotte, senza secondi.
  await jump(page, '00:30');
  assert.equal(await text(page, 'range'), '00:29:00 - 00:31:00');
  await jump(page, '22:00:00');
  assert.equal(await text(page, 'range'), '22:00:00 - 22:02:00');
  await jump(page, '01:30:00');
  assert.equal(await text(page, 'range'), '01:28:00 - 01:30:00');
});

test('un orario fuori dalla notte non sposta la vista e lo dice', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2026-12-20');
    await page.locator('#span').selectOption('120');
    // Il messaggio sta accanto al campo e un disegno in ritardo non lo toglie.
    await page.evaluate(() => { window.hold = ({method}) => method === 'getSignalWindow'; });
    await page.locator('#span').selectOption('300');
    await jump(page, '12:00');
    await page.evaluate(() => { window.hold = null; window.held.splice(0).forEach(run => run()); });
    await settle(page);
    assert.match(await text(page, 'goto-note'), /non rientra/);
    await page.locator('#undo-zoom').click();
    assert.equal(await text(page, 'goto-note'), '');
    for (const time of ['12:00', '01:30:01']) {
      await jump(page, time);
      assert.equal(await text(page, 'range'), '22:00:00 - 22:02:00');
      assert.equal(await text(page, 'goto-note'), 'L\'orario non rientra in questa notte: va dalle 22:00:00 alle 01:30:00.');
    }
    await jump(page, '23:00');
    assert.equal(await text(page, 'range'), '22:59:00 - 23:01:00');
    assert.equal(await text(page, 'goto-note'), '');
    // Nella pausa tra le 23:00 e le 23:15 ci si va lo stesso.
    await jump(page, '23:05');
    assert.equal(await text(page, 'range'), '23:04:00 - 23:06:00');
    assert.equal(await curve(page, 'Flow.40ms', 0.5), null);
    // Nel campo le frecce restano sue, Esc vale come dagli altri comandi.
    await page.locator('#goto-time').press('ArrowLeft');
    assert.equal(await text(page, 'range'), '23:04:00 - 23:06:00');
    await page.locator('#goto-time').press('Escape');
    assert.equal(await text(page, 'range'), '22:00:00 - 01:30:00');
  });
});

both('statistiche della notte intera, con gli zeri esclusi solo a richiesta', async page => {
  await openNight(page, '2026-12-20');
  await show(page, 'night-stats');
  const table = async () => Object.fromEntries((await rows(page, 'night-stats')).map(([name, ...rest]) => [name, rest]));
  const whole = await table();
  assert.deepEqual(whole['Pressione IPAP'], ['cmH2O', '6', '8', '10', '10', '7,67']);
  assert.deepEqual(whole['Pressione EPAP'], ['cmH2O', '4', '4', '4', '4', '4']);
  assert.deepEqual(whole['Flusso'], ['L/min', '-30', '0', '30', '30', '0']);
  assert.deepEqual(whole['Perdite'], ['L/min', '6', '6', '6', '6', '6']);
  assert.equal(whole['Volume corrente'][0], 'mL');
  assert.equal(whole['Limitazione di flusso'][0], 'indice');
  assert.equal(Object.keys(whole).length, 11);
  await page.locator('#span').selectOption('120');
  await settle(page);
  assert.deepEqual(await table(), whole);
  // Il solo riepilogo non ha statistiche.
  await page.locator('#night-previous').click();
  await page.waitForFunction(() => /4 h 00 min/.test(document.getElementById('night-summary').textContent));
  assert.equal(await page.locator('#night-stats').isVisible(), false);
});

test('gli zeri si escludono da frequenza respiratoria, volume e ventilazione', async () => {
  const start = START + 86400000, values = v => Float64Array.from({length: 300}, (_, i) => i < 150 ? 0 : v);
  const file = {path: `DATALOG/20261221/${stamp(start)}_PLD.edf`, data: writeEDF({start, recordSeconds: 60, signals: [
    {label: 'RespRate.2s', unit: 'bpm', samples: 30, values: values(16)}, {label: 'Snore.2s', unit: '', samples: 30, values: values(2)}]})};
  await withNights('browser', async page => {
    await openNight(page, '2026-12-21');
    await show(page, 'night-stats');
    const means = async () => (await rows(page, 'night-stats')).map(r => r.at(-1));
    assert.deepEqual(await means(), ['8', '1']);
    await page.locator('#stats-zeros').check();
    assert.deepEqual(await means(), ['16', '1']);
  }, {files: [file]});
});

both('impostazioni dell\'apparecchio, e mai quelle di un\'altra notte', async page => {
  await openNight(page, '2026-12-19');
  await show(page, 'night-settings');
  await page.waitForFunction(() => document.querySelector('#settings tr'));
  assert.deepEqual(await rows(page, 'settings'), [['Modalità', 'ASV'], ['EPAP', '6 cmH2O'], ['PS minima', '3 cmH2O'], ['PS massima', '12 cmH2O'], ['IPAP massima (calcolata)', '18 cmH2O']]);
  assert.deepEqual((await rows(page, 'raw-settings')).find(([field]) => field === 'Duration'), ['Duration', '240']);
  // La risposta della notte del 20 arriva quando si guarda già quella del 21, che non è nello STR.
  await page.evaluate(() => { window.hold = m => m.method === 'getSettings' && m.args[0] === '2026-12-20'; });
  await page.locator('#night-next').click();
  await page.waitForFunction(() => window.held.length);
  assert.deepEqual(await rows(page, 'settings'), []);
  await page.locator('#night-next').click();
  await page.waitForFunction(() => /non disponibili/.test(document.getElementById('settings-note').textContent));
  await page.evaluate(() => { window.held.splice(0).forEach(f => f()); });
  await settle(page);
  assert.deepEqual([await rows(page, 'settings'), await rows(page, 'raw-settings')], [[], []]);
  assert.equal(await page.locator('#raw-settings').isVisible(), false);
});

both('una notte Philips: intervalli, eventi, statistiche e impostazioni', async page => {
  await page.locator('#chart').press('End');
  await page.locator('#open-night').click();
  await page.waitForFunction(() => document.getElementById('night-summary').textContent);
  await settle(page);
  assert.equal(await text(page, 'night-summary'), '0 h 04 min di uso · 2 tratti · dalle 22:00:00 alle 23:02:00, ora dell\'apparecchio');
  assert.deepEqual(await signals(page), ['PRS1.Flow', 'PRS1.Pressure', 'PRS1.TotalLeak']);
  assert.equal(await text(page, 'events-note'), 'Elenco incompleto: mancano gli eventi di una parte della notte.');
  assert.deepEqual(await page.locator('#events button').allTextContents(), ['22:00:23 · Apnea ostruttiva', '22:01:27 · Ipopnea', '22:01:40 · Respiro periodico · 8 s']);
  assert.equal(await page.locator('#night-problems li').count(), 0);

  await page.locator('#span').selectOption('120');
  await settle(page);
  // Pressione 8 per un minuto, poi 10: due tratti orizzontali, niente che li unisca.
  near(await curve(page, 'PRS1.Pressure', 0.25), [140, 140], 'pressione 8');
  near(await curve(page, 'PRS1.Pressure', 0.75), [20, 20], 'pressione 10');
  assert.ok((await Promise.all([-2, -1, 0, 1, 2].map(px => curve(page, 'PRS1.Pressure', 0.5 + px / 1100)))).every(c => !c || c[1] - c[0] < 5));
  // Dentro un solo intervallo si vede ancora.
  await page.locator('#span').selectOption('10');
  await page.locator('#later').click();
  await settle(page);
  near(await curve(page, 'PRS1.TotalLeak', 0.5), [80, 80], 'perdite 20');
  assert.match((await hover(page, 'PRS1.TotalLeak', 0.9))['PRS1.TotalLeak'], / · 20 L\/min$/);

  await show(page, 'night-stats');
  assert.deepEqual((await rows(page, 'night-stats')).find(([name]) => /^Perdite totali/.test(name)).slice(1), ['L/min', '20', '20', '40', '40', '30']);
  await show(page, 'night-settings');
  assert.deepEqual(await rows(page, 'settings'), [['Modalità', 'AutoCPAP'], ['Pressione minima', '6 cmH2O'], ['Pressione massima', '14 cmH2O']]);
  assert.match(await text(page, 'settings-note'), /sfiato/);
  const raw = await rows(page, 'raw-settings');
  assert.deepEqual(raw[0], ['22:00:00 · sessione 42', 'Mode', 'CPAP']);
  assert.deepEqual(raw.at(-1), ['23:00:00 · sessione 43', '0x0d', '60, 140']);
}, {files: philipsCard({more: [['0000002B', '001', laterSummary]]})});

test('Philips: la sessione senza riepilogo è segnalata e i suoi eventi si raggiungono, anche con scelte fatte per ResMed', async () => {
  await withNights('browser', async (page, env) => {
    await page.evaluate(() => localStorage.setItem('sleep-guardian:night', '{"shown":["Flow.40ms"],"order":["Flow.40ms","Press.2s"]}'));
    await openApp(page, env);
    await page.locator('#chart').press('End');
    await page.locator('#open-night').click();
    await page.waitForFunction(() => document.getElementById('night-summary').textContent);
    await settle(page);
    assert.deepEqual(await signals(page), ['PRS1.Flow', 'PRS1.Pressure', 'PRS1.TotalLeak']);
    assert.deepEqual(await page.locator('#night-problems li').allTextContents(), ['Registrazione senza riepilogo dalle 23:00:00 alle 23:02:00: non conta nell\'uso.']);
    await page.locator('#events button').nth(3).click();
    await settle(page);
    assert.equal(await text(page, 'range'), '22:59:23 - 23:01:23');
    near(await curve(page, 'PRS1.Pressure', 0.6), [140, 140], 'pressione 8');
    // Aperta prima una notte con il solo flusso, le altre mostrano comunque pressione e perdite.
    await page.evaluate(() => localStorage.setItem('sleep-guardian:night', '{"shown":["Flow.40ms"],"order":["Flow.40ms","Press.2s"]}'));
    await openApp(page, env);
    await page.locator('#chart').press('Home');
    await page.locator('#open-night').click();
    await page.waitForFunction(() => document.querySelector('.signal'));
    await page.locator('#night-next').click();
    await page.waitForFunction(() => document.querySelectorAll('.signal').length > 1);
    assert.deepEqual(await signals(page), ['PRS1.Flow', 'PRS1.Pressure', 'PRS1.TotalLeak']);
  }, {files: philipsCard({more: [['0000002B', '002', philipsEvents(later)], ['00000001', '005', flow(60, {start: later.start - 90000, id: 1})]]})});
});

const itNumber = v => v.toLocaleString('it-IT', {maximumFractionDigits: 2});
const glasgowDone = page => page.waitForFunction(() => document.getElementById('glasgow-status').textContent === '');

both('la notte mostra il totale, le nove componenti e quanto è stato analizzato', async page => {
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  const row = expected(brp(21, 1));
  assert.match(await text(page, 'glasgow-note'), new RegExp(`^Glasgow ${itNumber(row.overall)} su 9 · ${row.inspirations} inspirazioni · analizzate 0 h 05 min di 0 h 05 min di uso\\.`));
  assert.deepEqual(await rows(page, 'glasgow'), Object.values(row.components).map((v, i) => [
    ['Skew', 'Spike', 'Flat Top', 'Top Heavy', 'Multi Peak', 'No Pause', 'Inspir Rate', 'Multi Breath', 'Variable Amp'][i], itNumber(v)]));
  // Una notte di solo PLD non ha flusso.
  await page.locator('#night-close').click();
  await openNight(page, '2026-12-20');
  assert.equal(await text(page, 'glasgow-note'), 'Glasgow non disponibile: manca il flusso ad alta risoluzione (file BRP).');
  assert.deepEqual(await rows(page, 'glasgow'), []);
}, {files: [brp(21, 1), {path: `DATALOG/20261220/${stamp(START)}_PLD.edf`, data: therapyFile('PLD', 0, START, 600)}]});

// Trattiene le risposte del calcolo Glasgow finché la prova non le lascia andare.
const holdGlasgow = () => {
  const Original = window.Worker;
  window.held = [];
  window.hold = true;
  window.Worker = class extends Original {
    constructor(url, options) { super(url, options); this.glasgow = String(url).includes('glasgow'); }
    set onmessage(handler) {
      this.addEventListener('message', e => { if (this.glasgow && window.hold) window.held.push(() => handler(e)); else handler(e); });
    }
  };
};

test('i numeri di Glasgow compaiono nella notte aperta quando arrivano, mai quelli di un\'altra', async () => {
  const env = await BACKENDS.browser(browser);
  try {
    await env.context.addInitScript(holdGlasgow);
    const page = await env.context.newPage();
    await page.goto(env.origin + env.blank);
    await store(page, env.module, [brp(20), brp(21, 1)]);
    await openApp(page, env);
    await page.waitForFunction(() => window.held.length >= 3);
    await openNight(page, '2026-12-21');
    assert.equal(await text(page, 'glasgow-note'), 'Glasgow in calcolo.');
    await page.evaluate(() => { window.hold = false; window.held.splice(0).forEach(run => run()); });
    await glasgowDone(page);
    assert.ok((await text(page, 'glasgow-note')).startsWith(`Glasgow ${itNumber(expected(brp(21, 1)).overall)} su 9`));
    await page.locator('#night-previous').click();
    await page.waitForFunction(() => document.getElementById('night-title').textContent.endsWith('2026-12-20') && document.getElementById('night-summary').textContent);
    assert.ok((await text(page, 'glasgow-note')).startsWith(`Glasgow ${itNumber(expected(brp(20)).overall)} su 9`));
  } finally { await env.close(); }
});

test('Philips: la notte dice perché non c\'è Glasgow', async () => {
  await withNights('browser', async page => {
    await openNight(page, '2024-01-01');
    assert.equal(await text(page, 'glasgow-note'), 'Glasgow non disponibile: richiede il flusso ResMed a 25 Hz, quello Philips è a 5 Hz.');
    assert.equal(await page.locator('#signals input[value="glasgow"]').count(), 0);
  }, {files: philipsCard()});
});

both('dopo un import in un\'altra scheda non mostra il Glasgow di prima', async (page, env) => {
  await glasgowDone(page);
  const other = await env.context.newPage();
  await other.goto(env.origin + env.blank);
  await store(other, env.module, [brp(20, 2)]);
  await openNight(page, '2026-12-20');
  assert.equal(await text(page, 'glasgow-note'), 'L\'archivio è cambiato in un\'altra scheda: ricarica la pagina per vedere Glasgow.');
  assert.deepEqual(await rows(page, 'glasgow'), []);
  await openApp(page, env);
  await glasgowDone(page);
  await openNight(page, '2026-12-20');
  assert.ok((await text(page, 'glasgow-note')).startsWith(`Glasgow ${itNumber(expected(brp(20, 2)).overall)} su 9`));
}, {files: [brp(20), brp(21, 1)]});

// Il colore al centro della striscia di una riga (0 il totale, poi le componenti), in una frazione dell'intervallo.
const cell = (page, row, fraction) => plot(page, 'glasgow').evaluate((host, [row, fraction]) => {
  const canvas = host.querySelector('canvas'), dpr = devicePixelRatio;
  return [...canvas.getContext('2d').getImageData(Math.round((60 + fraction * (host.clientWidth - 72)) * dpr), Math.round((10 + row * 26 + 19) * dpr), 1, 1).data].slice(0, 3);
}, [row, fraction]);
const EMPTY = [230, 238, 242];
const glasgowHint = page => page.locator('.signal[data-signal="glasgow"] [role=status]').textContent();
const mapped = page => page.waitForFunction(() => /^Più scuro/.test(document.querySelector('.signal[data-signal="glasgow"] [role=status]')?.textContent));

both('la mappa Glasgow: componenti colorate, pausa vuota, stesso intervallo e cursore dei segnali', async page => {
  await glasgowDone(page);
  await openNight(page, '2026-12-20');
  await mapped(page);
  // Prima ora: respiri a cima piatta. Poi una pausa, e un secondo tratto senza quel difetto. In ordine: totale, Skew, Spike, Flat Top.
  assert.equal(await text(page, 'range'), '22:00:00 - 23:05:00');
  const [flat, spike] = [await cell(page, 3, 0.03), await cell(page, 2, 0.03)];
  assert.ok(flat[1] < 80, `Flat Top pieno: ${flat}`);
  assert.ok(spike[1] > 235 && spike[1] < 250, `Spike a zero: ${spike}`);
  assert.deepEqual(await cell(page, 3, 0.5), EMPTY);
  assert.ok((await cell(page, 3, 0.96))[1] > 235, 'nel secondo tratto Flat Top è a zero');

  // Stessa linea, senza ridisegni.
  const draws = await page.evaluate(() => window.draws);
  let labels = await hover(page, 'Flow.40ms', 0.03);
  assert.match(labels.glasgow, /^22:01:5\d · Glasgow medio (2,\d+|3)$/);
  labels = await hover(page, 'glasgow', 0.5);
  assert.match(labels.glasgow, /nessuna inspirazione$/);
  assert.match(labels['Flow.40ms'], /nessun dato$/);
  const x = signal => plot(page, signal).evaluate(e => e.querySelector('.cursor').style.left);
  assert.equal(await x('glasgow'), await x('Flow.40ms'));
  assert.equal(await page.evaluate(() => window.draws), draws);

  // Si ingrandisce dall'uno e dall'altro.
  await drag(page, 'glasgow', 0, 0.05);
  const range = await text(page, 'range');
  assert.match(range, /^22:00:00 - 22:03:1\d$/);
  assert.ok((await cell(page, 3, 0.5))[1] < 255 && await curve(page, 'Flow.40ms', 0.5));
  // Da vicino, tra un respiro e l'altro non compaiono pause che non ci sono.
  for (let i = 1; i < 20; i++) assert.notDeepEqual(await cell(page, 3, i / 20), EMPTY);
  await page.locator('#span').selectOption('10');
  await settle(page);
  // Pochi decimi di secondo: può non iniziare nessuna inspirazione, e la pagina continua a funzionare.
  for (let i = 0; i < 3; i++) await drag(page, 'Flow.40ms', 0.5, 0.55);
  assert.equal(await glasgowHint(page), 'Nessuna inspirazione inizia in questo intervallo.');
  await page.locator('#night-title').press('Escape');
  await mapped(page);
}, {files: [brp(20, 1), brp(20, 0, 1)]});

both('il grafico Glasgow si nasconde, si sposta e si ritrova; chi aveva già scelto lo vede una volta', async (page, env) => {
  await page.evaluate(() => localStorage.setItem('sleep-guardian:night', '{"shown":["Flow.40ms"],"order":["Flow.40ms","Press.2s","Leak.2s","FlowLim.2s"]}'));
  await openApp(page, env);
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  assert.deepEqual(await signals(page), ['Flow.40ms', 'glasgow']);
  assert.equal(await page.locator('.signal[data-signal="glasgow"] .export').count(), 0);
  await page.getByRole('button', {name: 'Sposta su: Glasgow'}).click();
  assert.deepEqual(await signals(page), ['glasgow', 'Flow.40ms']);
  await openApp(page, env);
  await openNight(page, '2026-12-21');
  await mapped(page);
  assert.deepEqual(await signals(page), ['glasgow', 'Flow.40ms']);
  assert.ok(await curve(page, 'Flow.40ms', 0.5));
  // Da solo: il cursore si vede lo stesso.
  await page.locator('#signals input[value="Flow.40ms"]').uncheck();
  await settle(page);
  assert.match((await hover(page, 'glasgow', 0.5)).glasgow, /Glasgow medio/);
  await page.locator('#signals input[value="Flow.40ms"]').check();
  await page.locator('#signals input[value="glasgow"]').uncheck();
  await openApp(page, env);
  await openNight(page, '2026-12-21');
  assert.deepEqual(await signals(page), ['Flow.40ms']);
}, {files: [brp(21, 1)]});

both('le curve Glasgow si scelgono e si ritrovano, e si interrompono nella pausa', async (page, env) => {
  await glasgowDone(page);
  await openNight(page, '2026-12-20');
  await mapped(page);
  const kind = page.getByLabel('Tipo di grafico Glasgow'), series = () => page.locator('.signal[data-signal="glasgow"] input:checked').evaluateAll(list => list.map(e => e.value));
  await kind.selectOption('curves');
  await settle(page);
  assert.deepEqual(await series(), ['overall', 'flatTop', 'topHeavy']);
  // Top Heavy a 1 e il totale a 3 su 9, da 270 px (zero) a 10 px (massimo). Nella pausa niente.
  const at = (fraction, color) => curve(page, 'glasgow', fraction, color);
  const reached = async (color, y, from, to) => { for (let f = from; f < to; f += 0.001) { const found = await at(f, color); if (found && Math.abs(found[0] - y) <= 4) return true; } return false; };
  assert.ok(await reached('--glasgow-4', 10, 0.02, 0.04), 'Top Heavy');
  assert.equal(await reached('--glasgow-3', 10, 0.02, 0.04), false, 'Flat Top ha gli stessi valori: sta sotto');
  assert.ok(await reached('--glasgow-0', 183, 0.02, 0.04), 'totale');
  for (const f of [0.2, 0.5, 0.8]) for (const color of ['--glasgow-0', '--glasgow-3', '--glasgow-4']) assert.equal(await at(f, color), null);
  await page.getByLabel('Top Heavy').uncheck();
  await settle(page);
  assert.ok(await reached('--glasgow-3', 10, 0.02, 0.04), 'Flat Top');
  await page.getByLabel('No Pause').check();
  await openApp(page, env);
  await openNight(page, '2026-12-20');
  await page.waitForFunction(() => /^Ogni punto/.test(document.querySelector('.signal[data-signal="glasgow"] [role=status]')?.textContent));
  assert.equal(await kind.inputValue(), 'curves');
  assert.deepEqual(await series(), ['overall', 'flatTop', 'noPause']);
  for (const name of ['Totale', 'Flat Top', 'No Pause']) await page.getByLabel(name).uncheck();
  await settle(page);
  assert.equal(await glasgowHint(page), 'Scegli almeno una curva.');
  // Scelte salvate rovinate: si torna alla mappa.
  await page.evaluate(() => localStorage.setItem('sleep-guardian:night', '{"shown":["glasgow"],"order":["glasgow"],"glasgow":{"mode":"x","series":["constructor"]}}'));
  await openApp(page, env);
  await openNight(page, '2026-12-20');
  await mapped(page);
}, {files: [brp(20, 1), brp(20, 0, 1)]});

both('le statistiche per respiro sono della notte intera, anche con il grafico nascosto', async page => {
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  const filled = () => page.waitForFunction(() => !document.getElementById('glasgow-breaths').hidden);
  await filled();
  // Onda a cima piatta: tre difetti in ogni inspirazione.
  assert.deepEqual(await rows(page, 'glasgow-breaths'), [['Difetti per inspirazione', '3', '3', '3', '3', '3']]);
  await page.locator('#span').selectOption('120');
  await page.locator('#signals input[value="glasgow"]').uncheck();
  await settle(page);
  assert.deepEqual(await rows(page, 'glasgow-breaths'), [['Difetti per inspirazione', '3', '3', '3', '3', '3']]);
  // Una notte di solo PLD non le ha.
  await page.locator('#night-previous').click();
  await page.waitForFunction(() => /0 h 10 min/.test(document.getElementById('night-summary').textContent));
  await settle(page);
  assert.equal(await page.locator('#glasgow-breaths').isVisible(), false);
  assert.equal(await text(page, 'glasgow-breaths-note'), '');
}, {files: [brp(21, 1), {path: `DATALOG/20261220/${stamp(START)}_PLD.edf`, data: therapyFile('PLD', 0, START, 600)}]});

test('la mappa di uno zoom o di una notte di prima non entra in quella scelta dopo', async () => {
  await withNights('browser', async page => {
    await glasgowDone(page);
    await openNight(page, '2026-12-21');
    await mapped(page);
    await page.evaluate(() => { window.hold = ({method}) => method === 'getGlasgowBins'; });
    await page.locator('#night-previous').click();
    await page.waitForFunction(() => window.held.length === 1);
    // I segnali non aspettano Glasgow, che intanto è vuoto.
    assert.ok(await curve(page, 'Flow.40ms', 0.5));
    assert.deepEqual(await cell(page, 3, 0.5), [0, 0, 0]);
    await page.locator('#night-next').click();
    await page.waitForFunction(() => window.held.length === 2);
    const draws = await page.evaluate(() => window.draws);
    await page.evaluate(() => window.held.shift()());
    await settle(page);
    assert.equal(await page.evaluate(() => window.draws), draws);
    await page.evaluate(() => { window.hold = null; window.held.shift()(); });
    await mapped(page);
    assert.ok((await cell(page, 3, 0.5))[1] < 80);
  }, {files: [brp(20), brp(21, 1)]});
});

test('a densità 1,25 una notte uniforme ha una striscia di un colore solo', () => withNights('browser', async page => {
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  await mapped(page);
  const colors = await plot(page, 'glasgow').evaluate(host => {
    const canvas = host.querySelector('canvas'), d = devicePixelRatio, from = Math.ceil(62 * d), to = Math.floor((host.clientWidth - 14) * d);
    const {data} = canvas.getContext('2d').getImageData(from, Math.round((10 + 3 * 26 + 19) * d), to - from, 1);
    return [...new Set(Array.from({length: to - from}, (_, i) => data.slice(4 * i, 4 * i + 3).join()))];
  });
  assert.deepEqual(colors, ['105,56,170']);
}, {files: [brp(21, 1)], scale: 1.25}));

test('a 390 px la pagina della notte non scorre di lato', () => withNights('browser', async page => {
  await page.setViewportSize({width: 390, height: 844});
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  await page.waitForFunction(() => !document.getElementById('glasgow-breaths').hidden);
  assert.ok(await page.evaluate(() => document.documentElement.scrollWidth) <= 390);
}, {files: [brp(21, 1)]}));

test('cambiando tipo due volte di fila vale l\'ultima scelta, non l\'ultima risposta', () => withNights('browser', async page => {
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  await mapped(page);
  await page.evaluate(() => { window.hold = ({method}) => method === 'getGlasgowBins'; });
  const kind = page.getByLabel('Tipo di grafico Glasgow');
  await kind.selectOption('curves');
  await kind.selectOption('map');
  await page.waitForFunction(() => window.held.length === 2);
  const draws = await page.evaluate(() => { window.held.pop()(); return window.draws; });
  await settle(page);
  const after = await page.evaluate(() => { const n = window.draws; window.held.pop()(); return n; });
  await settle(page);
  assert.equal(after, draws + 1);
  assert.equal(await page.evaluate(() => window.draws), after);
}, {files: [brp(21, 1)]}));

both('dopo un import in un\'altra scheda, a notte aperta, uno zoom lo dice invece di mescolare i dati', async (page, env) => {
  await glasgowDone(page);
  await openNight(page, '2026-12-21');
  await mapped(page);
  const other = await env.context.newPage();
  await other.goto(env.origin + env.blank);
  await store(other, env.module, [brp(21, 0)]);
  await page.locator('#span').selectOption('120');
  await page.waitForFunction(() => /altra scheda/.test(document.querySelector('.signal[data-signal="glasgow"] [role=status]').textContent));
  assert.equal(await glasgowHint(page), 'L\'archivio è cambiato in un\'altra scheda: ricarica la pagina per vedere Glasgow.');
}, {files: [brp(21, 1)]});

test('la mappa si riempie da sola quando arriva il calcolo della notte', async () => {
  const env = await BACKENDS.browser(browser);
  try {
    await env.context.addInitScript(holdGlasgow);
    const page = await env.context.newPage();
    await page.goto(env.origin + env.blank);
    await store(page, env.module, [brp(21, 1)]);
    await openApp(page, env);
    await page.waitForFunction(() => window.held.length >= 2);
    await openNight(page, '2026-12-21');
    assert.equal(await glasgowHint(page), 'Glasgow in calcolo.');
    await page.evaluate(() => { window.hold = false; window.held.splice(0).forEach(run => run()); });
    await mapped(page);
    assert.ok((await cell(page, 3, 0.5))[1] < 80);
    await page.waitForFunction(() => !document.getElementById('glasgow-breaths').hidden);
  } finally { await env.close(); }
});

test('un flusso perso dopo il calcolo: il totale resta, la mappa dice perché manca', async () => {
  await withNights('portatile', async (page, env) => {
    await glasgowDone(page);
    const db = new DatabaseSync(path.join(env.server.dir, 'archive.sqlite'), {readOnly: true});
    const {sha256} = db.prepare('SELECT sha256 FROM sources WHERE path = ?').get(brp(20, 0, 1).path.toUpperCase());
    db.close();
    fs.rmSync(path.join(env.server.dir, 'sources', sha256));
    await openApp(page, env);
    await openNight(page, '2026-12-20');
    assert.match(await text(page, 'glasgow-note'), /^Glasgow \d/);
    await page.waitForFunction(() => /manca/.test(document.querySelector('.signal[data-signal="glasgow"] [role=status]').textContent));
    assert.equal(await glasgowHint(page), 'Glasgow non disponibile: manca una parte del flusso.');
    assert.ok(await curve(page, 'Flow.40ms', 0.03));
    assert.equal(await text(page, 'glasgow-breaths-note'), 'Statistiche per respiro non disponibili: manca una parte del flusso.');
    assert.equal(await page.locator('#glasgow-breaths').isVisible(), false);
  }, {files: [brp(20, 1), brp(20, 0, 1)]});
});

test('a calcolo in corso la media mobile di Glasgow è detta provvisoria', async () => {
  const env = await BACKENDS.browser(browser);
  try {
    await env.context.addInitScript(holdGlasgow);
    const page = await env.context.newPage();
    await page.goto(env.origin + env.blank);
    await store(page, env.module, [brp(20), brp(21, 1)]);
    await openApp(page, env);
    await page.waitForFunction(() => window.held.length >= 3);
    assert.equal(await text(page, 'glasgow-status'), 'Calcolo di Glasgow: mancano 2 notti.');
    await page.locator('#smoothing').selectOption('7');
    assert.equal(await text(page, 'glasgow-status'), 'Calcolo di Glasgow: mancano 2 notti. Le medie mobili sono provvisorie.');
  } finally { await env.close(); }
});

// Nove minuti di fascia dalle 22 sulla notte del 20, importati dalla pagina.
const band = sampleNight().filter(f => f.path.startsWith('polar/'));
async function attachBand(page, env) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-polar-'));
  for (const f of band) fs.writeFileSync(path.join(dir, path.basename(f.path)), f.data);
  await page.locator('#polar-files').setInputFiles(band.map(f => path.join(dir, path.basename(f.path))));
  await page.locator('#polar-confirm:enabled').waitFor();
  // I file restano finché la pagina li rilegge: per il fuso e per l'import.
  return () => fs.rmSync(dir, {recursive: true, force: true});
}
const linked = page => page.waitForFunction(() => /collegata/.test(document.getElementById('status').textContent));

both('la fascia si collega dalla pagina, si vede nella notte e si nasconde', async (page, env) => {
  const remove = await attachBand(page, env);
  assert.equal(await text(page, 'polar-times'), 'Orologio del ventilatore: dalle 22:00:00 alle 22:09:00 · nessuno scarto applicato dall\'esportatore');
  assert.equal(await page.locator('#polar-zone').inputValue(), 'Europe/Rome');
  assert.equal(await page.locator('#polar-night').inputValue(), '2026-12-20');
  await page.locator('#polar-zone').fill('Nessuno/Qui');
  await page.locator('#polar-zone').blur();
  await page.waitForFunction(() => /fuso non valido/.test(document.getElementById('status').textContent));
  assert.ok(await page.locator('#polar-confirm').isDisabled());
  await page.locator('#polar-zone').fill('Europe/Rome');
  await page.locator('#polar-zone').blur();
  await page.locator('#polar-confirm:enabled').click();
  await linked(page);
  remove();
  assert.equal(await page.locator('#polar-preview').isVisible(), false);

  await openNight(page, '2026-12-20');
  assert.deepEqual(await signals(page), [...DEFAULTS, 'polar:ecg', 'polar:hr', 'polar:rr', 'polar:hrv']);
  assert.match(await page.locator('#polar-list li').textContent(), /^22:00:00 - 22:09:00 · fuso Europe\/Rome · .*FC media 60 bpm · RMSSD media 32 ms · in comune con il ventilatore circa 0 h 09 min Correggi l\'orario Nascondi$/);
  // Notte intera: l'ECG non si legge e lo dice, il battito c'è.
  assert.ok(await curve(page, 'polar:hr', 0.02));
  assert.equal(await curve(page, 'polar:ecg', 0.02), null);
  assert.match((await hover(page, 'polar:hr', 0.02))['polar:ecg'], /ingrandisci per leggere$/);
  await page.locator('#span').selectOption('120');
  await settle(page);
  assert.ok(await curve(page, 'polar:ecg', 0.5));
  const shown = await hover(page, 'polar:hr', 0.5);
  assert.match(shown['polar:hr'], /^22:01:00 · 60 bpm$/);
  assert.match(shown['polar:rr'], /· 1000 ms$|· 1\.000 ms$/);
  assert.match(shown['polar:hrv'], /· 32 ms$/);
  assert.match(shown['polar:ecg'], /· -?[\d.]+ µV$/);

  page.once('dialog', dialog => dialog.accept());
  await page.getByRole('button', {name: /^Nascondi la registrazione/}).click();
  await page.waitForFunction(() => /nascosta/.test(document.getElementById('status').textContent));
  await settle(page);
  assert.deepEqual(await signals(page), DEFAULTS);
  assert.equal(await page.locator('#night-polar').isVisible(), false);
});

// La fascia messa direttamente nell'archivio, senza passare dalla pagina.
const storeBand = (page, module) => page.evaluate(async ([module, files]) => {
  const archive = await (await import(module)).openArchive();
  await archive.importPolar(files.map(({path, data}) => new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))), {zone: 'Europe/Rome', night: '2026-12-20'});
  archive.close();
}, [module, encode(band)]);

test('un originale della fascia perso si dice nel suo grafico, gli altri restano', async () => {
  await withNights('portatile', async (page, env) => {
    await storeBand(page, env.module);
    const ecg = band.find(f => f.path.endsWith('000_ecg.csv'));
    const rows = await page.evaluate(() => fetch('/api/polar', {headers: {'X-Sleep-Guardian': '1'}}).then(r => r.json()));
    const file = rows[0].files.find(f => f.name === path.basename(ecg.path));
    const sources = await page.evaluate(() => fetch('/api/sources', {headers: {'X-Sleep-Guardian': '1'}}).then(r => r.json()));
    fs.rmSync(path.join(env.server.dir, 'sources', sources.find(s => s.operation === file.operation && s.path.endsWith('/000_ecg.csv')).sha256));
    await openApp(page, env);
    await openNight(page, '2026-12-20');
    await page.locator('#span').selectOption('120');
    await settle(page);
    assert.ok(await curve(page, 'Press.2s', 0.5));
    assert.equal(await curve(page, 'polar:ecg', 0.2), null);
    // Il cursore degli altri segnali funziona ancora.
    const shown = await hover(page, 'Press.2s', 0.5);
    assert.match(shown['Press.2s'], /IPAP 6 cmH2O/);
    assert.match(shown['polar:hr'], /60 bpm$/);
    assert.match(shown['polar:ecg'], /nessun dato$/);
    assert.equal(await text(page, 'night-status'), '');
  });
});

// Una macchina carica legge l'originale in più tempo di quanto dura l'attesa dei disegni.
test('una lettura lenta dell\'ECG si aspetta, poi la curva c\'è', async () => {
  await withNights('portatile', async (page, env) => {
    await storeBand(page, env.module);
    await openApp(page, env);
    await openNight(page, '2026-12-20');
    let slow = 0;
    await env.context.route(/\/source\?/, async route => { slow++; await new Promise(r => setTimeout(r, 600)); await route.continue(); });
    await page.locator('#span').selectOption('120');
    await settle(page);
    assert.ok(await curve(page, 'polar:ecg', 0.5));
    assert.ok(slow);
  });
});

test('durante l\'import della fascia non si annulla e il fuso non cambia', async () => {
  await withNights('browser', async (page, env) => {
    const remove = await attachBand(page, env);
    const during = await page.evaluate(() => {
      document.getElementById('polar-confirm').click();
      return ['polar-confirm', 'polar-cancel', 'polar-zone', 'polar-night'].map(id => document.getElementById(id).disabled);
    });
    assert.deepEqual(during, [true, true, true, true]);
    await linked(page);
    remove();
    const again = await attachBand(page, env);
    for (const id of ['polar-cancel', 'polar-zone', 'polar-night']) assert.ok(await page.locator('#' + id).isEnabled(), id);
    again();
  });
});

test('una finestra ECG in ritardo non compare sulla notte scelta dopo', async () => {
  await withNights('browser', async (page, env) => {
    await storeBand(page, env.module);
    await openApp(page, env);
    await openNight(page, '2026-12-20');
    await page.evaluate(() => { window.hold = m => m.method === 'getSignalWindow' && m.args[1] === 'polar:ecg'; });
    await page.locator('#span').selectOption('120');
    await page.waitForFunction(() => window.held.length);
    await page.locator('#night-next').click();
    await page.waitForFunction(() => document.getElementById('night-title').textContent.endsWith('2026-12-21') && document.getElementById('night-summary').textContent);
    await page.evaluate(() => { window.hold = null; window.held.splice(0).forEach(run => run()); });
    await settle(page);
    assert.deepEqual(await signals(page), ['Press.2s', 'Leak.2s', 'FlowLim.2s']);
    assert.equal(await page.locator('#night-polar').isVisible(), false);
  });
});

// Esportazione CSV (SG-25). La finestra "Salva con nome" non si può pilotare: al suo posto un file nello spazio privato del browser.
const fakePicker = page => page.evaluate(() => {
  window.showSaveFilePicker = async ({suggestedName}) => {
    window.suggested = suggestedName;
    const handle = await (await navigator.storage.getDirectory()).getFileHandle('uscita.csv', {create: true});
    await (await handle.createWritable()).close();
    return handle;
  };
});
const written = page => page.evaluate(async () => (await (await (await navigator.storage.getDirectory()).getFileHandle('uscita.csv')).getFile()).text());
const card = page => page.locator('.signal[data-signal="Flow.40ms"]');
const exportNote = (page, pattern) => page.waitForFunction(source => new RegExp(source).test(document.querySelector('.signal[data-signal="Flow.40ms"] .export [role=status]').textContent), pattern.source);

both('da ogni grafico si scarica il CSV della finestra o del segnale intero', async page => {
  await openNight(page, '2026-12-20');
  await fakePicker(page);
  await page.locator('#span').selectOption('30');
  await card(page).getByRole('button', {name: 'CSV della finestra: Flusso'}).click();
  await exportNote(page, /CSV salvato/);
  assert.equal((await written(page)).split('\n').length, 750 + 2);
  assert.equal(await page.evaluate(() => window.suggested), '2026-12-20_Flusso_finestra.csv');
  await card(page).getByRole('button', {name: 'CSV del segnale intero: Flusso'}).click();
  await exportNote(page, /CSV salvato: [\d.]{6,} righe/);
  assert.ok((await written(page)).split('\n').length > 100000);
  assert.equal(await page.evaluate(() => window.suggested), '2026-12-20_Flusso_intero.csv');
});

both('senza "Salva con nome" il file si scarica dal browser', async page => {
  await openNight(page, '2026-12-20');
  await page.evaluate(() => { delete window.showSaveFilePicker; });
  await page.locator('#span').selectOption('30');
  const [download] = await Promise.all([page.waitForEvent('download'), card(page).getByRole('button', {name: 'CSV della finestra: Flusso'}).click()]);
  assert.equal(download.suggestedFilename(), '2026-12-20_Flusso_finestra.csv');
  assert.equal(fs.readFileSync(await download.path(), 'utf8').split('\n').length, 750 + 2);
});

both('l\'esportazione si annulla e non resta un file vuoto', async page => {
  await openNight(page, '2026-12-20');
  await fakePicker(page);
  // La risposta del worker resta trattenuta: l'annullamento arriva a esportazione in corso.
  await page.evaluate(() => { window.hold = m => m.method === 'exportSignal'; });
  const cancel = card(page).getByRole('button', {name: 'Annulla l\'esportazione: Flusso'});
  assert.equal(await cancel.isVisible(), false);
  await card(page).getByRole('button', {name: 'CSV del segnale intero: Flusso'}).click();
  await cancel.click();
  await exportNote(page, /Esportazione annullata/);
  assert.ok((await page.evaluate(() => window.posted)).some(m => m.cancel));
  assert.equal(await cancel.isVisible(), false);
  assert.ok(await card(page).getByRole('button', {name: 'CSV della finestra: Flusso'}).isEnabled());
  // La risposta è trattenuta, il worker va avanti per conto suo: si aspetta che il file sparisca.
  const there = () => page.evaluate(async () => (await navigator.storage.getDirectory()).getFileHandle('uscita.csv').then(() => true, () => false));
  for (let i = 0; i < 100 && await there(); i++) await page.waitForTimeout(50);
  assert.equal(await there(), false);
});

test('senza "Salva con nome" oltre due milioni di righe non si scarica', () => withNights('portatile', async (page, env) => {
  await page.evaluate(async ([module, files]) => {
    const archive = await (await import(module)).openArchive();
    await archive.importSensor(files.map(({path, data}) => new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path)), {night: '2026-12-20'});
    archive.close();
  }, [env.module, encode(writeRegular({start: START, seconds: 2100}))]);
  await openApp(page, env);
  await openNight(page, '2026-12-20');
  await page.evaluate(() => { delete window.showSaveFilePicker; });
  const sensor = page.locator('.signal[data-signal="sensor:mV:EMG massetere"]');
  await sensor.getByRole('button', {name: 'CSV del segnale intero: EMG massetere'}).click();
  await sensor.locator('.export [role=status]').filter({hasText: 'Chrome o Edge'}).waitFor();
}));
