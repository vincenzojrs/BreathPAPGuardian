// SPDX-License-Identifier: GPL-3.0-or-later
// Il grafico dei trend provato dalla pagina. I disegni si contano spiando il canvas.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const {createHash} = require('node:crypto');
const path = require('node:path');
const {chromium} = require('playwright');
const {ORIGIN, newContext, encode, BACKENDS} = require('./helpers.js');
const {therapyFile, stamp, sampleNight} = require('../synthetic/sample-night.js');
const {brp, expected} = require('../synthetic/flow.js');
const {philipsCard} = require('../synthetic/philips-card.js');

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
async function withNights(name, run, files = Array.from({length: 90}, (_, i) => pld(i))) {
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
    }, [env.module, encode(files)]);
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
    await page.waitForFunction(key => document.getElementById('episodes').textContent === `Episodi non calcolati, originale non letto, per 1 notti: ${key}.`, keyOf(0));
    assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}non disponibile`);
    assert.equal(await press(page, 'ArrowLeft'), `${keyOf(1)} · ${EPISODES}1 episodi`);
  });
});

// Il colore in un punto del grafico, in pixel CSS dal bordo della vista.
const pixel = (page, x, y) => page.evaluate(([x, y]) => {
  const canvas = document.querySelector('#chart canvas');
  return [...canvas.getContext('2d').getImageData(Math.round(x * devicePixelRatio), Math.round(y * devicePixelRatio), 1, 1).data].join();
}, [x, y]);

for (const deviceScaleFactor of [1, 2]) test(`barre al posto giusto a densità ${deviceScaleFactor}×: metà altezza, assente e zero sono diversi`, async () => {
  const pressure = mean => ({channels: {'Press.2s': channel(mean, 'cmH2O')}});
  await withCatalog([night('2026-12-17', 1, pressure(10)), night('2026-12-18', 1, pressure(5)), night('2026-12-19', 1), night('2026-12-20', 1, pressure(0))], async page => {
    await pick(page, 'usage', false);
    await pick(page, 'mean:Press.2s');
    await settle(page);
    // Quattro notti affiancate riempiono la vista: una ogni quarto. L'area del grafico va da 16 a 262 px.
    const width = await page.locator('#chart').evaluate(e => e.clientWidth), centre = i => width * (i + 0.5) / 4;
    const column = async i => Promise.all([30, 130, 150, 255, 263].map(y => pixel(page, centre(i), y)));
    const bar = await pixel(page, centre(0), 255), empty = await pixel(page, centre(2), 255);
    assert.notEqual(bar, empty);
    assert.deepEqual(await column(0), [bar, bar, bar, bar, empty]);
    assert.deepEqual(await column(1), [empty, empty, bar, bar, empty]);
    assert.deepEqual(await column(2), [empty, empty, empty, empty, empty]);
    assert.deepEqual(await column(3), [empty, empty, empty, empty, bar]);
    // La notte scelta ha lo sfondo evidenziato, le altre no.
    await press(page, 'Home');
    assert.notEqual(await pixel(page, 5, 5), empty);
    assert.equal(await pixel(page, centre(1), 5), empty);
  }, {deviceScaleFactor});
});

test('il testo segue le frecce e lo scorrimento anche a mouse fermo', async () => {
  await withCatalog(YEARS, async page => {
    const box = await page.locator('#chart canvas').boundingBox();
    await page.mouse.click(box.x + box.width - 3, box.y + 100);
    assert.ok((await readout(page)).startsWith(keyOf(0)));
    for (let i = 0; i < 3; i++) await page.keyboard.press('ArrowLeft');
    assert.ok((await readout(page)).startsWith(keyOf(3)));
    // Alt con una freccia è del browser.
    assert.equal(await page.locator('#chart').evaluate(e => e.dispatchEvent(new KeyboardEvent('keydown', {key: 'ArrowLeft', altKey: true, cancelable: true}))), true);
    await page.mouse.move(box.x + 100, box.y + 100);
    assert.ok(!(await readout(page)).startsWith(keyOf(3)));
    await page.evaluate(() => { document.getElementById('chart').scrollLeft -= 1000; });
    await settle(page);
    assert.ok((await readout(page)).startsWith(keyOf(3)));
  });
});

test('escludi zeri: vale l\'ultima scelta, anche se le risposte arrivano in disordine', async () => {
  await withNights('portatile', async page => {
    const held = [];
    await page.route('**/api/catalog*', route => { held.push(route); });
    await pick(page, 'mean:RespRate.2s');
    await page.locator('#exclude-zeros').check();
    await page.locator('#exclude-zeros').uncheck();
    while (held.length < 2) await page.waitForTimeout(10);
    // Le due risposte si distinguono dalla media; la prima arriva per ultima.
    const answer = async (route, mean) => {
      const rows = await (await route.fetch()).json();
      for (const n of rows) n.channels['RespRate.2s'].all.mean = n.channels['RespRate.2s'].withoutZeros.mean = mean;
      // Un'altra scheda ha aggiunto una notte prima di tutte.
      await route.fulfill({json: [{...rows[0], key: '2020-01-01', usage: 1}, ...rows]});
    };
    await answer(held[1], 10);
    await page.waitForFunction(() => /a 10 bpm/.test(document.getElementById('ranges').textContent));
    await answer(held[0], 12);
    await page.waitForTimeout(200);
    assert.match(await page.locator('#ranges').textContent(), /a 10 bpm/);
    assert.ok((await press(page, 'Home')).startsWith(keyOf(89)));
    // Se la lettura non riesce la casella torna com'era.
    // Anche con due scelte ravvicinate, torna all'ultima applicata.
    await page.locator('#exclude-zeros').evaluate(e => e.click());
    await page.locator('#exclude-zeros').evaluate(e => e.click());
    while (held.length < 4) await page.waitForTimeout(10);
    for (const route of held.slice(2)) await route.abort();
    await page.waitForFunction(() => /non risponde/.test(document.getElementById('episodes').textContent));
    assert.equal(await page.locator('#exclude-zeros').isChecked(), false);
  });
});

test('soglie separate per russamento e flusso, con i minuti', async () => {
  await withNights('browser', async page => {
    await page.locator('#snore-threshold').evaluate(input => { input.value = '0.5'; input.dispatchEvent(new Event('change')); });
    await threshold(page, '0.1');
    await pick(page, 'usage', false);
    for (const metric of ['snore', 'snoreMinutes', 'flowLim', 'flowLimMinutes']) await pick(page, metric);
    await counted(page);
    const values = flow => `${keyOf(0)} · Episodi di russamento: 0 episodi · Russamento sopra soglia: 0 min · ${EPISODES}${flow[0]} episodi · Limitazione di flusso sopra soglia: ${flow[1]} min`;
    // Un episodio di 20 s: un terzo di minuto. La soglia del russamento non lo tocca.
    assert.equal(await press(page, 'End'), values(['1', '0,33']));
    await threshold(page, '0.3');
    await counted(page);
    assert.equal(await readout(page), values(['0', '0']));
  });
});

test('un errore del server si dice e i filtri fanno ripartire il calcolo', async () => {
  await withNights('portatile', async (page, env) => {
    let broken = route => route.abort();
    await env.context.route('**/api/import/**', route => broken ? broken(route) : route.continue());
    await threshold(page, '0.1');
    await pick(page, 'usage', false);
    const stopped = message => page.waitForFunction(text => document.getElementById('episodes').textContent === text, message);
    await pick(page, 'flowLim');
    await stopped('Il server di Sleep Guardian non risponde: controlla che sia avviato.');
    broken = route => route.fulfill({status: 500, body: ''});
    await page.locator('#hide-short').check();
    await page.locator('#hide-short').uncheck();
    await stopped(`Episodi non calcolati, originale non letto, per 90 notti: ${[0, 1, 2, 3, 4].map(keyOf).join(', ')} e altre.`);
    broken = null;
    await page.locator('#smoothing').selectOption('3');
    await page.locator('#smoothing').selectOption('1');
    await counted(page);
    assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}1 episodi`);
  });
});

test('una notte fallita si ritenta anche cambiando metrica a calcolo in corso', async () => {
  await withNights('portatile', async (page, env) => {
    let hold = true;
    const last = keyOf(0).replaceAll('-', '');
    await env.context.route('**/api/import/**', async route => {
      if (route.request().url().includes(last)) return route.fulfill({status: 500, body: ''});
      while (hold) await new Promise(r => setTimeout(r, 20));
      return route.continue().catch(() => {});
    });
    await threshold(page, '0.1');
    await pick(page, 'flowLim');
    await page.waitForFunction(() => /originale non letto/.test(document.getElementById('episodes').textContent));
    await pick(page, 'apnea');
    hold = false;
    await page.waitForFunction(text => document.getElementById('episodes').textContent === text, `Episodi non calcolati, originale non letto, per 1 notti: ${keyOf(0)}.`, {timeout: 10000});
    await settle(page);
    assert.equal(page.workers().length, 0);
  });
});

test('un import non riuscito fa ripartire il calcolo fermato', async () => {
  const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-'));
  fs.writeFileSync(path.join(card, 'PROP.TXT'), 'philips');
  try {
    await withNights('portatile', async (page, env) => {
      let hold = true;
      await env.context.route('**/api/import/**', async route => { while (hold) await new Promise(r => setTimeout(r, 20)); await route.continue().catch(() => {}); });
      await threshold(page, '0.1');
      await pick(page, 'usage', false);
      await pick(page, 'flowLim');
      await page.locator('#folder').setInputFiles(card);
      await page.waitForFunction(() => /Philips/.test(document.getElementById('status').textContent));
      hold = false;
      await counted(page);
      assert.equal(await press(page, 'End'), `${keyOf(0)} · ${EPISODES}1 episodi`);
    });
  } finally { fs.rmSync(card, {recursive: true, force: true}); }
});

// Trattiene le risposte del calcolo Glasgow finché la prova non le lascia andare.
const holdGlasgow = () => {
  const Original = window.Worker;
  window.held = [];
  window.Worker = class extends Original {
    constructor(url, options) { super(url, options); this.glasgow = String(url).includes('glasgow'); }
    set onmessage(handler) {
      this.addEventListener('message', e => { if (this.glasgow && window.hold) window.held.push(() => handler(e)); else handler(e); });
    }
  };
};
const analyzed = page => page.waitForFunction(() => document.getElementById('glasgow-status').textContent === '');
const chosen = page => page.locator('#metrics input:checked').evaluateAll(list => list.map(i => i.value));
const gi = file => expected(file).overall.toLocaleString('it-IT', {maximumFractionDigits: 2});
const day = (page, key) => press(page, key).then(t => t.split(' · '));

for (const name of Object.keys(BACKENDS)) test(`${name}: Glasgow è nel grafico dalla prima apertura e alla riapertura non rilegge il flusso`, async () => {
  await withNights(name, async (page, env) => {
    await analyzed(page);
    await settle(page);
    assert.deepEqual(await chosen(page), ['usage', 'glasgow']);
    assert.equal((await day(page, 'Home'))[2], `Glasgow: ${gi(brp(20))} su 9`);
    assert.equal((await day(page, 'ArrowRight'))[2], `Glasgow: ${gi(brp(21, 1))} su 9`);
    // Una notte senza flusso non ha barra: mai zero.
    assert.equal((await day(page, 'End'))[2], 'Glasgow: non disponibile');

    let originals = 0;
    page.on('request', request => { if (request.method() === 'GET' && request.url().includes('/source?')) originals++; });
    await openApp(page, env.origin);
    assert.equal((await day(page, 'Home'))[2], `Glasgow: ${gi(brp(20))} su 9`);
    assert.equal(page.workers().length, 0);
    assert.equal(originals, 0);
  }, [brp(20), brp(21, 1), pld(-2)]);
});

test('finché Glasgow si calcola lo dice, poi compare senza disegnare a vista chiusa', async () => {
  const card = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sd-'));
  const write = f => { fs.mkdirSync(path.dirname(path.join(card, f.path)), {recursive: true}); fs.writeFileSync(path.join(card, f.path), f.data); };
  try {
    await withNights('portatile', async (page, env) => {
      await analyzed(page);
      await env.context.addInitScript(holdGlasgow);
      await env.context.addInitScript(() => { window.hold = true; });
      await openApp(page, env.origin);
      // Un flusso nuovo per la notte più recente: il risultato di prima non vale più.
      write(brp(20, 2));
      await page.locator('#folder').setInputFiles(card);
      await page.waitForFunction(() => window.held.length > 0);
      await settle(page);
      await page.locator('#trend > summary').click();
      await settle(page);
      const before_ = await draws(page);
      assert.match(await page.locator('#glasgow-status').textContent(), /mancano 1 notti/);
      await page.evaluate(() => window.held.splice(0).forEach(run => run()));
      await analyzed(page);
      await settle(page);
      assert.equal(await draws(page), before_);
      await page.locator('#trend > summary').click();
      await settle(page);
      assert.equal(await draws(page), before_ + 1);
      assert.equal((await day(page, 'End'))[2], `Glasgow: ${gi(brp(20, 2))} su 9`);
    }, [brp(19), brp(20)]);
  } finally { fs.rmSync(card, {recursive: true, force: true}); }
});

test('90 risultati Glasgow arrivano a gruppi', async () => {
  const nights = Array.from({length: 90}, (_, i) => brp(20 - i));
  await withNights('browser', async page => {
    const start = Date.now();
    await analyzed(page);
    await settle(page);
    assert.ok(await draws(page) <= 3 + (Date.now() - start) / 250 + 5, 'disegni ' + (await draws(page)));
    assert.equal((await day(page, 'Home'))[2], `Glasgow: ${gi(brp(-69))} su 9`);
  }, nights);
});

test('con una scheda Philips la voce Glasgow non c\'è', async () => {
  await withNights('browser', async page => {
    assert.equal(await page.locator('#metrics input[value="glasgow"]').count(), 0);
    assert.equal(await page.locator('#glasgow-status').textContent(), '');
    assert.equal(page.workers().length, 0);
  }, philipsCard());
});

test('un originale del flusso perso si dice nella pagina e nella notte', async () => {
  const env = await BACKENDS.portatile(browser);
  try {
    const page = await env.context.newPage();
    await page.goto(env.origin + env.blank);
    await page.evaluate(async ([module, files]) => {
      const archive = await (await import(module)).openArchive();
      await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
    }, [env.module, encode([brp(20)])]);
    fs.rmSync(path.join(env.server.dir, 'sources', createHash('sha256').update(brp(20).data).digest('hex')));
    await openApp(page, env.origin);
    await page.waitForFunction(() => /non calcolato/.test(document.getElementById('glasgow-status').textContent));
    assert.equal(await page.locator('#glasgow-status').textContent(), 'Glasgow non calcolato per 1 notti, originale non letto: 2026-12-20.');
    assert.equal((await day(page, 'End'))[2], 'Glasgow: non disponibile');
    await page.locator('#open-night').click();
    await page.waitForFunction(() => document.getElementById('night-summary').textContent);
    assert.match(await page.locator('#glasgow-note').textContent(), /^Glasgow non calcolato\. /);
  } finally { await env.close(); }
});

test('FC e RMSSD Polar sono nel trend senza leggere originali', async () => {
  const env = await BACKENDS.portatile(browser);
  try {
    const page = await env.context.newPage();
    await page.goto(env.origin + env.blank);
    const files = encode(sampleNight().filter(f => f.path.endsWith('.edf')));
    const band = encode(sampleNight().filter(f => f.path.startsWith('polar/')));
    await page.evaluate(async ([module, files, band]) => {
      const archive = await (await import(module)).openArchive();
      const file = ({path, data}) => new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1));
      await archive.importSources(files.map(f => ({path: f.path, file: file(f)})));
      await archive.importPolar(band.map(file), {zone: 'Europe/Rome', night: '2026-12-20'});
    }, [env.module, files, band]);
    let originals = 0;
    env.context.on('request', request => { // Glasgow rilegge il flusso: qui contano solo quelli della fascia.
      if (/source\?path=POLAR/.test(request.url())) originals++; });
    await openApp(page, env.origin);
    await pick(page, 'polar:hr');
    await pick(page, 'polar:rmssd');
    assert.deepEqual((await press(page, 'End')).split(' · ').slice(-2), ['FC media (Polar): 60 bpm', 'RMSSD media (Polar): 32 ms']);
    assert.deepEqual((await press(page, 'Home')).split(' · ').slice(-2), ['FC media (Polar): non disponibile', 'RMSSD media (Polar): non disponibile']);
    assert.equal(originals, 0);
  } finally { await env.close(); }
});
