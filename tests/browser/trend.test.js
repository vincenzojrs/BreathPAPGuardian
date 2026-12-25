// SPDX-License-Identifier: GPL-3.0-or-later
// Il grafico dei trend provato dalla pagina. I disegni si contano spiando il canvas.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {chromium} = require('playwright');
const {ORIGIN, newContext, encode, BACKENDS} = require('./helpers.js');
const {therapyFile, stamp} = require('../synthetic/sample-night.js');

const DAY = 86400000;
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

// clearRect apre ogni disegno completo.
const spy = () => {
  window.draws = 0;
  const clear = CanvasRenderingContext2D.prototype.clearRect;
  CanvasRenderingContext2D.prototype.clearRect = function (...args) { window.draws++; return clear.apply(this, args); };
};
const channel = (mean, unit, withoutZeros) => ({unit, all: {mean}, ...(withoutZeros !== undefined && {withoutZeros: withoutZeros && {mean: withoutZeros}})});
const night = (key, usage, {events = null, channels = {}} = {}) => ({key, usage, intervals: [], events, channels});
const keyOf = i => new Date(Date.UTC(2026, 11, 20) - i * DAY).toISOString().slice(0, 10);

// Un archivio del browser con il solo catalogo dato.
async function withCatalog(nights, run, options = {}) {
  const context = await newContext(browser, options);
  try {
    await context.addInitScript(spy);
    const page = await context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(ORIGIN + '/blank');
    await page.evaluate(async nights => {
      const {openArchive} = await import('/archive/browser.js');
      (await openArchive()).close();
      await new Promise((resolve, reject) => {
        const request = indexedDB.open('sleep-guardian');
        request.onsuccess = () => {
          const tx = request.result.transaction(['meta', 'catalog'], 'readwrite');
          tx.objectStore('meta').put({id: 'archive', revision: 1, operation: 'prova', device: 'PAP', serial: '', imported: 0});
          for (const n of nights) tx.objectStore('catalog').put(n);
          tx.oncomplete = () => { request.result.close(); resolve(); };
          tx.onerror = () => reject(tx.error);
        };
      });
    }, nights);
    await openApp(page, ORIGIN);
    await run(page, context);
    assert.deepEqual(errors, []);
  } finally { await context.close(); }
}
async function openApp(page, origin) {
  await page.goto(origin + '/app/');
  await page.locator('#folder:enabled').waitFor();
  await settle(page);
}
// Il tempo di ogni disegno già chiesto.
const settle = page => page.evaluate(async () => { for (let i = 0; i < 5; i++) await new Promise(requestAnimationFrame); });
const draws = page => page.evaluate(() => window.draws);
const readout = page => page.locator('#readout').textContent();
const pick = (page, metric, on = true) => page.locator(`#metrics input[value="${metric}"]`).setChecked(on);
async function press(page, key) { await page.locator('#chart').press(key); await settle(page); return readout(page); }
// Le notti nel grafico, dalla prima, scorse con la tastiera.
async function shown(page) {
  const list = [await press(page, 'Home')];
  for (;;) {
    const next = await press(page, 'ArrowRight');
    if (next === list.at(-1)) return list;
    list.push(next);
  }
}

const YEARS = Array.from({length: 1825}, (_, i) => night(keyOf(1824 - i), 4 + i % 5,
  {events: {apnea: i % 3, hypopnea: 1}, channels: {'Press.2s': channel(6 + i % 4, 'cmH2O'), 'Leak.2s': channel(i % 7, 'L/min')}}));

for (const deviceScaleFactor of [1, 2]) test(`cinque anni a densità ${deviceScaleFactor}×: canvas entro la vista, prima e ultima barra selezionabili`, async () => {
  await withCatalog(YEARS, async page => {
    // Canvas largo quanto la vista e, alla notte scelta, la barra della prima metrica del colore giusto.
    const check = async () => {
      const size = await page.evaluate(() => {
        const canvas = document.querySelector('#chart canvas'), host = document.getElementById('chart'), dpr = devicePixelRatio;
        return {css: canvas.getBoundingClientRect().width, view: host.clientWidth, pixels: canvas.width, expected: Math.round(host.clientWidth * dpr),
          offset: canvas.getBoundingClientRect().left - host.getBoundingClientRect().left};
      });
      assert.equal(size.css, size.view);
      assert.equal(size.pixels, size.expected);
      assert.equal(size.offset, 0);
    };
    const colours = () => page.evaluate(() => {
      const canvas = document.querySelector('#chart canvas'), {data} = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height), found = new Set();
      for (let i = 0; i < data.length; i += 4) found.add(`rgb(${data[i]}, ${data[i + 1]}, ${data[i + 2]})`);
      return [...document.querySelectorAll('#metrics label')].filter(l => found.has(getComputedStyle(l.querySelector('.swatch')).backgroundColor)).map(l => l.querySelector('input').value);
    });
    const ends = async metrics => {
      await check();
      assert.deepEqual(await colours(), metrics);
      for (const [key, i, side] of [['Home', 0, 'left'], ['End', 1824, 'right']]) {
        assert.ok((await press(page, key)).startsWith(YEARS[i].key), key);
        assert.deepEqual(await colours(), metrics);
        // Con il puntatore: si sceglie una notte vicina, poi quella sul bordo.
        await press(page, side === 'left' ? 'ArrowRight' : 'ArrowLeft');
        const box = await page.locator('#chart canvas').boundingBox();
        await page.mouse.click(side === 'left' ? box.x + 3 : box.x + box.width - 3, box.y + 100);
        await page.mouse.move(0, 0);
        assert.ok((await readout(page)).startsWith(YEARS[i].key), side);
      }
    };
    // Si apre sulle notti più recenti.
    assert.ok(await page.evaluate(() => { const c = document.getElementById('chart'); return c.scrollWidth - c.clientWidth - c.scrollLeft < 1; }));
    await ends(['usage']);
    for (const metric of ['hypopnea', 'mean:Press.2s', 'mean:Leak.2s']) await pick(page, metric);
    await settle(page);
    await ends(['usage', 'hypopnea', 'mean:Press.2s', 'mean:Leak.2s']);
    await pick(page, 'usage', false);
    await page.setViewportSize({width: 600, height: 900});
    await settle(page);
    await ends(['hypopnea', 'mean:Press.2s', 'mean:Leak.2s']);

    // Il cursore cambia solo il testo.
    const box = await page.locator('#chart canvas').boundingBox(), before_ = await draws(page);
    const text = new Set();
    for (let x = 10; x < box.width; x += 60) { await page.mouse.move(box.x + x, box.y + 50); text.add(await readout(page)); }
    await settle(page);
    assert.ok(text.size > 3);
    assert.equal(await draws(page), before_);
  }, {deviceScaleFactor, viewport: {width: 1200, height: 900}});
});

test('scorrere e cambiare metrica conservano la posizione, con un disegno per fotogramma', async () => {
  await withCatalog(YEARS, async page => {
    const last = () => page.evaluate(() => { const c = document.getElementById('chart'); return (c.scrollLeft + c.clientWidth) / c.scrollWidth; });
    await page.evaluate(() => { document.getElementById('chart').scrollLeft = 40000; });
    await settle(page);
    const at = await last(), count = await draws(page);
    await pick(page, 'apnea');
    await settle(page);
    assert.equal(await draws(page) - count, 1);
    // Tre scelte nello stesso istante: un disegno solo.
    await page.evaluate(() => { for (const m of ['hypopnea', 'mean:Press.2s', 'mean:Leak.2s']) document.querySelector(`#metrics input[value="${m}"]`).click(); });
    await settle(page);
    assert.equal(await draws(page) - count, 2);
    assert.ok(Math.abs(await last() - at) < 0.0002);
  });
});

test('i filtri della v1 cambiano notti e valori', async () => {
  const resp = (mean, without) => ({channels: {'RespRate.2s': channel(mean, 'bpm', without)}});
  await withCatalog([night('2026-12-10', 6, resp(10, 12)), night('2026-12-11', 3, resp(0, null)), night('2026-12-13', 9),
    night('2026-12-20', 5, resp(20, 20))], async page => {
    await pick(page, 'mean:RespRate.2s');
    const rate = v => 'Frequenza respiratoria - media: ' + (v ? v + ' bpm' : 'non disponibile');
    assert.deepEqual(await shown(page), [`2026-12-10 · Uso: 6 h 00 min · ${rate(10)}`, `2026-12-11 · Uso: 3 h 00 min · ${rate('0')}`,
      `2026-12-13 · Uso: 9 h 00 min · ${rate()}`, `2026-12-20 · Uso: 5 h 00 min · ${rate(20)}`]);
    assert.deepEqual(await page.locator('#ranges li').allTextContents(), ['Uso: da 0 h 00 min a 9 h 00 min', 'Frequenza respiratoria - media: da 0 bpm a 20 bpm']);

    await press(page, 'Home');
    await page.locator('#exclude-zeros').check();
    await page.waitForFunction(() => /12 bpm/.test(document.getElementById('readout').textContent));
    assert.deepEqual((await shown(page)).map(t => t.split(' · ')[2]), [rate(12), rate(), rate(), rate(20)]);
    await page.locator('#exclude-zeros').uncheck();
    await pick(page, 'mean:RespRate.2s', false);

    // Tre giorni di calendario: il 13 vede l'11 ma non il 10, il 20 nessun altro.
    await page.locator('#smoothing').selectOption('3');
    assert.deepEqual(await shown(page), ['2026-12-10 · Uso: 6 h 00 min', '2026-12-11 · Uso: 4 h 30 min', '2026-12-13 · Uso: 6 h 00 min', '2026-12-20 · Uso: 5 h 00 min']);
    // La media si calcola dopo i filtri.
    await page.locator('#hide-short').check();
    assert.deepEqual(await shown(page), ['2026-12-10 · Uso: 6 h 00 min', '2026-12-13 · Uso: 9 h 00 min', '2026-12-20 · Uso: 5 h 00 min']);
    await page.locator('#from').fill('2026-12-11');
    await page.locator('#to').fill('2026-12-19');
    // La notte scelta, il 20, è uscita dai filtri.
    assert.equal(await readout(page), '');
    assert.deepEqual(await shown(page), ['2026-12-13 · Uso: 9 h 00 min']);

    await page.locator('#to').fill('2026-12-01');
    assert.equal(await page.locator('#empty').textContent(), 'Nessuna notte con questi filtri.');
    assert.equal(await page.locator('#chart').isVisible(), false);
    assert.equal(await page.locator('#ranges li').count(), 0);
    assert.equal(await readout(page), '');
    await page.locator('#from').fill('');
    await page.locator('#to').fill('');
    assert.equal(await page.locator('#chart').isVisible(), true);
    await settle(page);
    assert.equal(await readout(page), '');
    // La tabella non segue i filtri.
    assert.equal(await page.locator('#nights tbody tr').count(), 4);
  });
});

test('le metriche scelte si ritrovano alla riapertura', async () => {
  await withCatalog(YEARS.slice(-3), async page => {
    const chosen = () => page.locator('#metrics input:checked').evaluateAll(list => list.map(i => i.value));
    assert.deepEqual(await chosen(), ['usage']);
    await pick(page, 'usage', false);
    assert.equal(await page.locator('#empty').textContent(), 'Scegli almeno una metrica.');
    await pick(page, 'apnea');
    await pick(page, 'mean:Leak.2s');
    await openApp(page, ORIGIN);
    assert.deepEqual(await chosen(), ['apnea', 'mean:Leak.2s']);
    for (const broken of ['{', 'null', '{"metrics":3}']) {
      await page.evaluate(value => localStorage.setItem('sleep-guardian:trend', value), broken);
      await openApp(page, ORIGIN);
      assert.deepEqual(await chosen(), ['usage'], broken);
    }
  });
});

// 90 notti da un minuto: la limitazione di flusso sta a 0,2 per i primi 20 s, cioè un episodio.
const pld = i => {
  const start = Date.UTC(2026, 11, 20, 22) - i * DAY;
  return {path: `DATALOG/${keyOf(i).replaceAll('-', '')}/${stamp(start)}_PLD.edf`, data: therapyFile('PLD', 0, start, 60)};
};
async function withNights(name, run) {
  const env = await BACKENDS[name](browser);
  try {
    await env.context.addInitScript(spy);
    const page = await env.context.newPage(), errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.goto(env.origin + env.blank);
    await page.evaluate(async ([module, files]) => {
      const archive = await (await import(module)).openArchive();
      await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
      archive.close();
    }, [env.module, encode(Array.from({length: 90}, (_, i) => pld(i)))]);
    await openApp(page, env.origin);
    await run(page, env);
    assert.deepEqual(errors, []);
  } finally { await env.close(); }
}
const threshold = (page, value) => page.locator('#flow-threshold').evaluate((input, value) => {
  input.value = value;
  input.dispatchEvent(new Event('change'));
  return document.getElementById('readout').textContent;
}, value);
const counted = page => page.waitForFunction(() => document.getElementById('episodes').textContent === '');
const EPISODES = 'Episodi di limitazione di flusso: ';

for (const name of Object.keys(BACKENDS)) test(`${name}: gli episodi arrivano a gruppi, senza disegni a vista chiusa né valori di un'altra soglia`, async () => {
  await withNights(name, async page => {
    await threshold(page, '0.1');
    await pick(page, 'usage', false);
    await settle(page);
    let start = await draws(page), time = Date.now();
    await pick(page, 'flowLim');
    await counted(page);
    await settle(page);
    // Uno alla scelta, uno ogni 250 ms e uno alla fine: mai uno per notte.
    assert.ok(await draws(page) - start <= 2 + (Date.now() - time) / 250, 'disegni ' + (await draws(page) - start));
    assert.equal(await press(page, 'Home'), `${keyOf(89)} · ${EPISODES}1 episodi`);
    assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}1 episodi`);

    // Con 90 risultati già pronti basta un disegno.
    await pick(page, 'flowLim', false);
    await settle(page);
    start = await draws(page);
    await pick(page, 'flowLim');
    await settle(page);
    assert.equal(await draws(page) - start, 1);

    // Cambiando soglia il valore di prima sparisce subito.
    await press(page, 'End');
    assert.equal(await threshold(page, '0.3'), `${keyOf(0)} · ${EPISODES}in calcolo`);
    await counted(page);
    assert.equal(await readout(page), `${keyOf(0)} · ${EPISODES}0 episodi`);

    // Cambi ravvicinati: i calcoli superati si fermano e alla fine non ne resta nessuno.
    for (const value of ['0.11', '0.12', '0.13']) await threshold(page, value);
    await counted(page);
    await settle(page);
    assert.equal(page.workers().length, 0);

    // A vista chiusa i risultati arrivano senza disegnare; riaprendo si vedono.
    await page.locator('#trend > summary').click();
    await settle(page);
    start = await draws(page);
    await threshold(page, '0.15');
    await counted(page);
    await settle(page);
    assert.equal(await draws(page) - start, 0);
    await page.locator('#trend > summary').click();
    await settle(page);
    assert.equal(await draws(page) - start, 1);
    assert.equal(await readout(page), `${keyOf(0)} · ${EPISODES}1 episodi`);
  });
});

test('un import azzera i risultati, anche a calcolo in corso', async () => {
  const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-'));
  const {path: name} = pld(0);
  const file = path.join(card, name);
  // La notte più recente si allunga: un episodio ogni 200 s.
  const longer = seconds => {
    fs.mkdirSync(path.dirname(file), {recursive: true});
    fs.writeFileSync(file, therapyFile('PLD', 0, Date.UTC(2026, 11, 20, 22), seconds));
  };
  try {
    await withNights('portatile', async page => {
      const reimport = async seconds => {
        longer(seconds);
        await page.locator('#folder').setInputFiles(card);
        await page.waitForFunction(() => /aggiornate 1/.test(document.getElementById('status').textContent));
        await page.locator('#folder:enabled').waitFor();
        await counted(page);
      };
      await threshold(page, '0.1');
      await pick(page, 'usage', false);
      await pick(page, 'flowLim');
      await counted(page);
      await reimport(420);
      assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}3 episodi`);
      await page.evaluate(() => { document.getElementById('status').textContent = ''; });
      await threshold(page, '0.12');
      assert.notEqual(await page.locator('#episodes').textContent(), '');
      await reimport(660);
      assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}4 episodi`);
      assert.equal(await press(page, 'Home'), `${keyOf(89)} · ${EPISODES}1 episodi`);
    });
  } finally { fs.rmSync(card, {recursive: true, force: true}); }
});

test('una notte con originale illeggibile è nominata, le altre hanno il valore', async () => {
  await withNights('browser', async page => {
    await page.evaluate(name => new Promise((resolve, reject) => {
      const request = indexedDB.open('sleep-guardian');
      request.onsuccess = () => {
        const tx = request.result.transaction('sources', 'readwrite'), store = tx.objectStore('sources');
        store.getAll().onsuccess = e => { for (const s of e.target.result) if (s.path === name) store.put({...s, blob: new Blob(['rotto'])}); };
        tx.oncomplete = () => { request.result.close(); resolve(); };
        tx.onerror = () => reject(tx.error);
      };
    }), pld(0).path.toUpperCase());
    await threshold(page, '0.1');
    await pick(page, 'usage', false);
    await pick(page, 'flowLim');
    await page.waitForFunction(key => document.getElementById('episodes').textContent === `Episodi non calcolati per un originale illeggibile: ${key}.`, keyOf(0));
    assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}non disponibile`);
    assert.equal(await press(page, 'ArrowLeft'), `${keyOf(1)} · ${EPISODES}1 episodi`);
  });
});
