// SPDX-License-Identifier: GPL-3.0-or-later
// Le note provate dalla pagina, sui due archivi.
'use strict';
const {test, before, after} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {chromium} = require('playwright');
const {encode, BACKENDS} = require('./helpers.js');
const {sampleNight, therapyFile, stamp} = require('../synthetic/sample-night.js');
const {writePolar} = require('../synthetic/polar.js');
const {markers} = require('../synthetic/media.js');

const NIGHT = '2026-12-20', T0 = Date.UTC(2026, 11, 20, 22);
let browser;
before(async () => { browser = await chromium.launch(); });
after(async () => { await browser?.close(); });

const sample = () => sampleNight().filter(f => f.path.endsWith('.edf'));
const band = () => writePolar({night: 0, start: T0 - 3600000, fragments: 9, fragmentSeconds: 60, timeZone: 'Europe/Rome'});

// Importa la notte campione e la fascia, poi apre la pagina sulla notte del 20.
async function withNight(name, run) {
  const env = Object.assign(await BACKENDS[name](browser), {name});
  try {
    const page = await env.context.newPage(), errors = [], asked = [];
    await page.setViewportSize({width: 1200, height: 900});
    page.on('pageerror', error => errors.push(error.message));
    page.on('request', request => { if (request.url().includes('/api/media/')) asked.push(`${request.method()} ${new URL(request.url()).pathname}`); });
    await page.goto(env.origin + env.blank);
    await page.evaluate(async ([module, files, polar]) => {
      const archive = await (await import(module)).openArchive();
      const read = list => list.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))}));
      await archive.importSources(read(files));
      await archive.importPolar(read(polar).map(f => f.file), {zone: 'Europe/Rome', night: '2026-12-20'});
      archive.close();
    }, [env.module, encode(sample()), encode(band())]);
    await open(page, env);
    await run(page, env, asked);
    assert.deepEqual(errors, []);
  } finally { await env.close(); }
}
const both = (title, run) => { for (const name of Object.keys(BACKENDS)) test(`${name}: ${title}`, () => withNight(name, run)); };

const settle = page => page.evaluate(async () => { for (let i = 0; i < 12; i++) await new Promise(requestAnimationFrame); });
async function open(page, env) {
  await page.goto(env.origin + '/app/');
  await page.locator('#folder:enabled').waitFor();
  await page.locator('#chart').press('End');
  await page.locator('#open-night').click();
  await page.locator('.signal .plot').first().waitFor();
  await page.locator('#note-status, #note-list li').first().waitFor({state: 'attached'});
  await settle(page);
}
const range = page => page.locator('#range').textContent();
const titles = page => page.locator('#note-list strong').allTextContents();
const dialog = page => page.locator('#note-dialog');
const fields = page => page.evaluate(() => ['note-title', 'note-start', 'note-end', 'note-text'].map(id => document.getElementById(id).value));
async function fill(page, {title, text, start, end, files}) {
  if (title !== undefined) await page.locator('#note-title').fill(title);
  if (text !== undefined) await page.locator('#note-text').fill(text);
  if (start) await page.locator('#note-start').fill(start);
  if (end) await page.locator('#note-end').fill(end);
  if (files) await page.locator('#note-files').setInputFiles(files);
}
async function save(page) {
  await page.locator('#note-save').click();
  await dialog(page).waitFor({state: 'hidden'});
  await settle(page);
}
// Posizione e larghezza dei segni, come frazioni della parte disegnata.
const marks = page => page.locator('.signal .plot').evaluateAll(plots => plots.map(plot => [...plot.querySelectorAll('.note-mark')]
  .map(m => [parseFloat(m.style.left) - 60, parseFloat(m.style.width)].map(v => Math.round(v / (plot.clientWidth - 72) * 1000) / 1000))));
const at = async (page, fraction) => {
  const plot = page.locator('.signal[data-signal="Flow.40ms"] .plot');
  await plot.scrollIntoViewIfNeeded();
  const box = await plot.boundingBox();
  return {x: box.x + 60 + fraction * (box.width - 72), y: box.y + 80};
};

both('doppio clic su un grafico annota l\'istante, il pulsante l\'intervallo visibile; i segni sono su tutti i grafici', async (page, env) => {
  const {x, y} = await at(page, 0.25);
  await page.mouse.dblclick(x, y);
  // La notte va dalle 22:00 all'1:30: un quarto sono le 22:52:30, a meno di un pixel.
  let [title, start, end] = await fields(page);
  assert.equal(start, end);
  assert.ok(Math.abs(Date.parse(start + 'Z') - (T0 + 3150000)) < 15000, start);
  await fill(page, {title: 'Istante'});
  await save(page);

  await page.locator('#span').selectOption('600');
  await page.locator('#note-add').click();
  assert.deepEqual((await fields(page)).slice(1, 3), ['2026-12-20T22:00', '2026-12-20T22:10']);
  await fill(page, {title: 'Intervallo'});
  await save(page);
  await page.locator('#span').selectOption('all');
  await settle(page);

  const shown = await marks(page), count = await page.locator('.signal').count();
  assert.ok(count > 4 && await page.locator('.signal[data-signal^="polar:"]').count() > 0);
  assert.equal(shown.length, count);
  for (const plot of shown) {
    assert.equal(plot.length, 2);
    // Dieci minuti su tre ore e mezza.
    assert.deepEqual(plot[0], [0, Math.round(600 / 12600 * 1000) / 1000]);
    assert.ok(Math.abs(plot[1][0] - 0.25) < 0.002 && plot[1][1] === 0);
  }
  assert.deepEqual((await titles(page)).map(t => t.split(' · ')[1]), ['Intervallo', 'Istante']);
  await open(page, env);
  assert.equal((await titles(page)).length, 2);
});

both('una nota si modifica, si raggiunge e si rimuove solo dopo la conferma', async page => {
  await page.locator('#note-add').click();
  await fill(page, {title: '<b>Titolo</b>', text: '<img src=x onerror=alert(1)>\nseconda riga', start: '2026-12-20T23:00:00', end: '2026-12-20T23:00:00'});
  await save(page);
  assert.deepEqual(await titles(page), ['23:00:00 · <b>Titolo</b>']);
  assert.equal(await page.locator('.note-text').textContent(), '<img src=x onerror=alert(1)>\nseconda riga');
  assert.equal(await page.locator('#note-list b, #note-list img').count(), 0);
  await page.getByRole('button', {name: /^Vai alla nota/}).click();
  await settle(page);
  assert.equal(await range(page), '22:59:00 - 23:01:00');

  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  assert.deepEqual((await fields(page)).slice(0, 2), ['<b>Titolo</b>', '2026-12-20T23:00']);
  await fill(page, {title: 'Cambiato'});
  await save(page);
  assert.deepEqual(await titles(page), ['23:00:00 · Cambiato']);

  const remove = page.getByRole('button', {name: /^Rimuovi la nota/});
  page.once('dialog', d => d.dismiss());
  await remove.click();
  assert.equal((await titles(page)).length, 1);
  page.once('dialog', d => d.accept());
  await remove.click();
  await page.waitForFunction(() => !document.querySelector('#note-list li'));
  await settle(page);
  assert.ok((await marks(page)).every(plot => !plot.length));
});

both('una nota rimasta fuori dalla notte è segnalata e si può ancora modificare', async (page, env) => {
  await page.locator('#note-add').click();
  // Nel vuoto tra il secondo e il terzo tratto.
  await fill(page, {title: 'Nel vuoto', start: '2026-12-21T00:50:00', end: '2026-12-21T00:55:00'});
  await save(page);
  assert.equal(await page.locator('#note-list .warning').count(), 1);
  // Un file nuovo riempie il vuoto.
  const start = T0 + 9900000;
  await page.locator('#night-close').click();
  await page.evaluate(async ([module, files]) => {
    const archive = await (await import(module)).openArchive();
    await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
    archive.close();
  }, [env.module, encode(['BRP', 'PLD'].map(kind => ({path: `DATALOG/20261220/${stamp(start)}_${kind}.edf`, data: therapyFile(kind, 0, start, 600)})))]);
  await open(page, env);
  assert.equal(await page.locator('#note-list .warning').count(), 0);
  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  await fill(page, {title: 'Dopo il nuovo file'});
  await save(page);
  assert.equal((await titles(page)).length, 1);
});

both('nel modulo il testo resta se il salvataggio non riesce, e i tasti non muovono i grafici', async page => {
  await page.locator('#span').selectOption('600');
  await page.locator('#note-add').click();
  await fill(page, {text: 'Testo da non perdere', start: '2026-12-22T00:00:00', end: '2026-12-22T00:00:00'});
  await page.locator('#note-save').click();
  await page.waitForFunction(() => /nella notte/.test(document.getElementById('note-error').textContent));
  await page.locator('#note-text').press('ArrowLeft');
  await page.locator('#note-cancel').press('ArrowRight');
  assert.equal(await range(page), '22:00:00 - 22:10:00');
  // Chiudere con modifiche non salvate chiede conferma, anche con Esc.
  page.once('dialog', d => d.dismiss());
  await page.locator('#note-cancel').click();
  assert.ok(await dialog(page).isVisible());
  assert.equal((await fields(page))[3], 'Testo da non perdere');
  page.once('dialog', d => d.accept());
  await page.locator('#note-cancel').press('Escape');
  await dialog(page).waitFor({state: 'hidden'});
  assert.equal(await range(page), '22:00:00 - 22:10:00');
  assert.deepEqual(await titles(page), []);
});

both('gli allegati si leggono solo aprendo la nota, si vedono e si ascoltano', async (page, env, asked) => {
  const [first, second] = markers();
  const files = [...first.media, second.media[1]].map(m => ({name: m.name, mimeType: m.type, buffer: m.data}));
  await page.locator('#note-add').click();
  await fill(page, {title: 'Allegati', files});
  await save(page);
  assert.equal(asked.filter(r => r.startsWith('PUT')).length, env.name === 'portatile' ? 3 : 0);
  asked.length = 0;
  await open(page, env);
  assert.deepEqual(asked, []);
  await page.locator('#note-list summary').click();
  await page.waitForFunction(() => {
    const found = [...document.querySelectorAll('#note-list audio, #note-list video')];
    return found.length === 2 && found.every(m => m.readyState >= 1) && document.querySelector('#note-list img')?.naturalWidth === 16;
  });
  assert.equal(await page.locator('#note-list figure').count(), 3);
  const [download] = await Promise.all([page.waitForEvent('download'), page.getByRole('link', {name: 'Scarica synthetic-0.jpg'}).click()]);
  assert.equal(download.suggestedFilename(), 'synthetic-0.jpg');
  assert.deepEqual(fs.readFileSync(await download.path()), first.media[0].data);
  // Si toglie un allegato solo.
  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  await page.getByRole('button', {name: 'Togli synthetic.wav'}).click();
  await save(page);
  await page.locator('#note-list summary').click();
  await page.waitForFunction(() => document.querySelectorAll('#note-list figure').length === 2);
});

both('un allegato perso o di un formato non riproducibile si dice nella nota, e i grafici restano', async (page, env) => {
  await page.locator('#note-add').click();
  await fill(page, {title: 'Guasti', files: [{name: 'foto.jpg', mimeType: 'image/jpeg', buffer: markers()[0].media[0].data},
    {name: 'strano.heic', mimeType: 'image/heic', buffer: Buffer.from('non una foto')}]});
  await save(page);
  if (env.name === 'portatile') {
    const folder = path.join(env.server.dir, 'media');
    for (const file of fs.readdirSync(folder)) if (fs.statSync(path.join(folder, file)).size > 100) fs.rmSync(path.join(folder, file));
  } else await page.evaluate(() => new Promise(resolve => {
    const request = indexedDB.open('sleep-guardian');
    request.onsuccess = () => {
      const tx = request.result.transaction('media', 'readwrite'), store = tx.objectStore('media');
      store.openCursor().onsuccess = e => { const c = e.target.result; if (!c) return; if (c.value.blob.size > 100) c.delete(); c.continue(); };
      tx.oncomplete = () => { request.result.close(); resolve(); };
    };
  }));
  await open(page, env);
  await page.locator('#note-list summary').click();
  await page.waitForFunction(() => {
    const [lost, odd] = [...document.querySelectorAll('#note-list figcaption')].map(c => c.textContent);
    return /non è più disponibile/.test(lost) && /non sa mostrare/.test(odd);
  });
  assert.ok((await page.locator('.signal .plot').count()) > 4);
  assert.equal(await page.locator('#night-status').textContent(), '');
});

const PHOTO = () => ({name: 'foto.jpg', mimeType: 'image/jpeg', buffer: markers()[0].media[0].data});

test('cambiando notte le note e gli allegati di prima non compaiono, anche se arrivano in ritardo', () => withNight('portatile', async page => {
  await page.locator('#note-add').click();
  await fill(page, {title: 'Del 20', files: [PHOTO()]});
  await save(page);
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/media/*', async route => { await held; await route.continue().catch(() => {}); });
  await page.locator('#note-list summary').click();
  await page.locator('#night-previous').click();
  await page.waitForFunction(() => /Nessuna nota/.test(document.getElementById('note-status').textContent));
  release();
  await settle(page);
  assert.equal(await page.locator('#note-list li, #note-list img').count(), 0);
}));

test('mentre si salva il modulo è fermo: non si scrive e non si chiude', () => withNight('portatile', async page => {
  let release;
  const held = new Promise(resolve => { release = resolve; });
  await page.route('**/api/annotations', async route => {
    if (route.request().method() === 'POST') await held;
    await route.continue();
  });
  await page.locator('#note-add').click();
  await fill(page, {title: 'Lenta', text: 'prima'});
  await page.locator('#note-save').click();
  await page.waitForFunction(() => document.getElementById('note-save').matches(':disabled'));
  assert.ok(await page.locator('#note-text').isDisabled() && await page.locator('#note-cancel').isDisabled());
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');
  assert.ok(await dialog(page).isVisible());
  release();
  await dialog(page).waitFor({state: 'hidden'});
  await page.locator('#note-list li').waitFor();
  assert.equal(await page.locator('.note-text').textContent(), 'prima');
}));

both('rifiutando la conferma Esc non chiude il modulo, nemmeno ripetuto', async page => {
  await page.locator('#note-add').click();
  await fill(page, {text: 'Da non perdere'});
  let asked = 0;
  page.on('dialog', d => { asked++; return d.dismiss(); });
  for (let i = 0; i < 4; i++) await page.keyboard.press('Escape');
  await settle(page);
  assert.ok(await dialog(page).isVisible());
  assert.equal(asked, 4);
});

both('tolto un allegato i tasti restano nel modulo, e un import concluso non lo tocca', async (page, env) => {
  await page.locator('#span').selectOption('600');
  await page.locator('#note-add').click();
  await fill(page, {title: 'Con foto', files: [PHOTO()]});
  await save(page);
  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  await page.getByRole('button', {name: 'Togli foto.jpg'}).click();
  await page.keyboard.press('ArrowRight');
  assert.equal(await range(page), '22:00:00 - 22:10:00');
  await fill(page, {text: 'Scritto durante'});
  await page.evaluate(async ([module, files]) => {
    const archive = await (await import(module)).openArchive();
    await archive.importSources(files.map(({path, data}) => ({path, file: new File([Uint8Array.from(atob(data), c => c.charCodeAt(0))], path.split('/').at(-1))})));
    archive.close();
  }, [env.module, encode(sample())]);
  assert.equal((await fields(page))[3], 'Scritto durante');
  await save(page);
});

both('i tasti su audio e video non muovono i grafici', async page => {
  const [first, second] = markers();
  await page.locator('#span').selectOption('600');
  await page.locator('#note-add').click();
  await fill(page, {title: 'Suoni', files: [first.media[1], second.media[1]].map(m => ({name: m.name, mimeType: m.type, buffer: m.data}))});
  await save(page);
  await page.locator('#note-list summary').click();
  await page.locator('#note-list video').waitFor();
  for (const kind of ['audio', 'video']) await page.locator('#note-list ' + kind).press('ArrowRight');
  await page.locator('#note-list audio').press('Escape');
  assert.equal(await range(page), '22:00:00 - 22:10:00');
});

both('un conflitto con un\'altra scheda lascia il testo nel modulo, e il fuoco non si perde', async (page, env) => {
  await page.locator('#note-add').click();
  await fill(page, {title: 'Prima'});
  await save(page);
  // L'elenco si ridisegna: il fuoco non resta nel vuoto.
  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  await save(page);
  assert.notEqual(await page.evaluate(() => document.activeElement.tagName), 'BODY');
  await page.getByRole('button', {name: /^Modifica la nota/}).click();
  await fill(page, {text: 'Scritto qui'});
  await page.evaluate(async module => {
    const archive = await (await import(module)).openArchive(), [note] = await archive.getAnnotations('2026-12-20');
    await archive.saveAnnotation({...note, title: 'Altrove'}, note.revision);
    archive.close();
  }, env.module);
  await page.locator('#note-save').click();
  await page.waitForFunction(() => /altra scheda/.test(document.getElementById('note-error').textContent));
  assert.equal((await fields(page))[3], 'Scritto qui');
  await page.waitForFunction(() => /Altrove/.test(document.querySelector('#note-list strong').textContent));
  assert.deepEqual(await titles(page), ['22:00:00 - 01:30:00 · Altrove']);
  page.once('dialog', d => d.accept());
  await page.locator('#note-cancel').click();
});

both('annullare la scelta di un file non chiude la nota', async page => {
  await page.locator('#note-add').click();
  await fill(page, {text: 'Da non perdere'});
  let asked = 0;
  page.on('dialog', d => { asked++; return d.accept(); });
  // Il campo file annuncia la rinuncia con un evento cancel che risale fino al modulo.
  await page.evaluate(() => document.getElementById('note-files').dispatchEvent(new Event('cancel', {bubbles: true})));
  await settle(page);
  assert.ok(await dialog(page).isVisible());
  assert.equal(asked, 0);
});
