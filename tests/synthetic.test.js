// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const S = require('./synthetic/signals.js');

test('una finestra coincide con i singoli campioni', () => {
  assert.deepEqual([...S.window(3, 'Flow.40ms', 100, 4)], [100, 101, 102, 103].map(i => S.sample(3, 'Flow.40ms', i)));
});

test("il flusso è un'onda quadra di periodo 4 s", () => {
  assert.equal(S.sample(0, 'Flow.40ms', 0), 0.5);
  assert.equal(S.sample(0, 'Flow.40ms', 50), -0.5);
});

test('il catalogo quinquennale finisce il 2026-12-20', () => {
  const c = S.catalog(1825);
  assert.equal(c.length, 1825);
  assert.equal(c.at(-1).key, '2026-12-20');
  assert.equal(new Set(c.map(n => n.key)).size, 1825);
  assert.equal(c[0].segments[0].seconds, 28800);
});

const {sampleNight} = require('./synthetic/sample-night.js');

test('la notte campione ha i file previsti', () => {
  const names = sampleNight().map(f => f.path);
  for (const [kind, n] of [['BRP', 3], ['PLD', 3], ['SAD', 3], ['EVE', 1]])
    assert.equal(names.filter(p => p.endsWith(`_${kind}.edf`)).length, n, kind);
  assert.equal(names.filter(p => p === 'STR.edf').length, 1);
  assert.equal(sampleNight({missing: 'brp'}).filter(f => f.path.endsWith('_BRP.edf')).length, 2);
});

test("l'intestazione EDF dichiara la dimensione del file", () => {
  for (const {path, data} of sampleNight().filter(f => f.path.endsWith('.edf'))) {
    const field = (at, width) => Number(data.toString('latin1', at, at + width));
    const signals = field(252, 4), header = field(184, 8), records = field(236, 8);
    assert.equal(header, 256 + 256 * signals, path);
    const counts = Array.from({length: signals}, (_, i) => field(256 + signals * 216 + i * 8, 8));
    assert.equal(data.length, header + records * counts.reduce((a, b) => a + b) * 2, path);
  }
});

const csvOf = files => files.filter(f => f.path.endsWith('.csv'));

test('la sessione Polar ha 54 CSV e session.json, con tempi crescenti', () => {
  const polar = sampleNight().filter(f => f.path.startsWith('polar/'));
  assert.equal(csvOf(polar).length, 54);
  assert.equal(polar.filter(f => f.path.endsWith('/session.json')).length, 1);
  const times = polar.filter(f => f.path.endsWith('_ecg.csv')).flatMap(f => String(f.data).trim().split('\n').slice(1).map(row => BigInt(row.split(',')[0])));
  assert.equal(times.length, 9 * 60 * 130);
  assert.ok(times.every((t, i) => !i || t > times[i - 1]));
});

test('il frammento Polar mancante è il quinto ECG', () => {
  const paths = sampleNight({missing: 'ecg'}).map(f => f.path);
  assert.ok(!paths.some(p => p.endsWith('004_ecg.csv')));
  assert.equal(paths.filter(p => p.endsWith('_ecg.csv')).length, 8);
});

const {markers} = require('./synthetic/media.js');

test('quattro marcatori con JPEG, una nota vuota, un WAV e un WebM', () => {
  const list = markers();
  assert.equal(list.length, 4);
  assert.equal(new Set(list.map(m => m.title)).size, 4);
  assert.ok(list.some(m => m.note === ''));
  const media = list.flatMap(m => m.media);
  const starting = (type, hex) => media.filter(a => a.type === type && a.data.toString('hex').startsWith(hex)).length;
  assert.equal(starting('image/jpeg', 'ffd8ff'), 4);
  assert.equal(starting('audio/wav', Buffer.from('RIFF').toString('hex')), 1);
  assert.equal(starting('video/webm', '1a45dfa3'), 1);
  assert.equal(new Set(media.map(a => a.data.toString('base64'))).size, 6);
});

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {generate} = require('../tools/generate.js');
const {spawnSync} = require('node:child_process');

const contents = dir => fs.readdirSync(dir, {recursive: true}).sort()
  .filter(p => fs.statSync(path.join(dir, p)).isFile()).map(p => [p, fs.readFileSync(path.join(dir, p)).toString('base64')]);

test('il generatore è ripetibile e rifiuta cartelle piene o dentro la repo', t => {
  const base = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-gen-'));
  t.after(() => fs.rmSync(base, {recursive: true, force: true}));
  const [a, b] = ['a', 'b'].map(name => path.join(base, name));
  generate(a, 2, {seconds: 120});
  generate(b, 2, {seconds: 120});
  assert.deepEqual(contents(a), contents(b));
  const paths = contents(a).map(([p]) => p);
  for (const [suffix, count] of [['_BRP.edf', 2], ['_EVE.edf', 2], ['STR.edf', 1], ['session.json', 2], ['.i16', 1]])
    assert.equal(paths.filter(p => p.endsWith(suffix)).length, count, suffix);
  // L'EMG è una registrazione a 1 kHz nel formato di scambio.
  const emg = path.join(a, 'emg', paths.find(p => p.endsWith('.i16')).split(path.sep)[1]);
  const run = spawnSync('python3', [path.join(__dirname, '..', 'tools', 'validate_sensor.py'), emg], {encoding: 'utf8'});
  assert.equal(run.stdout, 'valido\n');
  assert.throws(() => generate(a, 2, {seconds: 120}), /non è vuota/);
  assert.throws(() => generate(path.join(__dirname, 'uscita'), 2, {seconds: 120}), /dentro la repository/);
  assert.equal(fs.existsSync(path.join(__dirname, 'uscita')), false);
});

const {isDrawn, percentile, mergeCharts} = require('../tools/measure.js');

test('un canvas uniforme non è disegnato, uno con una linea sì', () => {
  const blank = new Uint8ClampedArray(40).fill(255);
  assert.equal(isDrawn(blank), false);
  assert.equal(isDrawn(new Uint8ClampedArray(40)), false);
  assert.equal(isDrawn(new Uint8ClampedArray(0)), false);
  blank[20] = 0;
  assert.equal(isDrawn(blank), true);
});

test('mediana e P95 per rango', () => {
  const values = Array.from({length: 30}, (_, i) => 30 - i);
  assert.equal(percentile(values, 0.5), 15);
  assert.equal(percentile(values, 0.95), 29);
});

test('un grafico vuoto in una sola ripetizione resta segnato', () => {
  const full = {grafico: 'a', larghezza: 100, inizio: true, fine: true};
  let charts = mergeCharts([], [full]);
  charts = mergeCharts(charts, [{...full, fine: false}]);
  charts = mergeCharts(charts, [full, {...full, grafico: 'b'}]);
  assert.deepEqual(charts, [{...full, fine: false}, {...full, grafico: 'b'}]);
});
