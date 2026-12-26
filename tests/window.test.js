// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {signalWindow, sampleAt} = require('../engine/window.js');

const T = Date.UTC(2026, 11, 20, 22);
const channel = (unit, ...segments) => ({label: 'prova', unit, segments: segments.map(([seconds, dt, values]) => ({start: T + seconds * 1000, dt, values: Float64Array.from(values)}))});
const flat = (n, value = 0) => new Float64Array(n).fill(value);

test('il picco di un solo campione resta nella notte intera, positivo e negativo', () => {
  const values = flat(720000);
  values[123456] = 7;
  values[600001] = -3;
  const {lo, hi, extremes, segments} = signalWindow(channel('cmH2O', [0, 0.04, values]), T, T + 28800000, 800);
  assert.equal(segments, undefined);
  assert.equal(extremes.length, 1600);
  // 900 campioni per colonna: il primo picco è nella 137, il secondo nella 666.
  assert.deepEqual([extremes[2 * 137], extremes[2 * 137 + 1]], [0, 7]);
  assert.deepEqual([extremes[2 * 666], extremes[2 * 666 + 1]], [-3, 0]);
  assert.equal([...extremes].filter(v => v !== 0).length, 2);
  assert.deepEqual([lo, hi], [-3, 7]);
});

test('da vicino arrivano i campioni esatti, uno in più per lato, con la scala dei soli visibili', () => {
  const values = flat(1000).map((_, i) => i);
  const got = signalWindow(channel('cmH2O', [0, 0.04, values]), T + 4000, T + 4360, 800);
  assert.equal(got.extremes, undefined);
  // Da 4,00 a 4,36 s: i campioni da 100 a 109, più il 99 e il 110.
  assert.deepEqual(got.segments.map(s => [s.start - T, s.dt, [...s.values]]), [[3960, 0.04, [99, 100, 101, 102, 103, 104, 105, 106, 107, 108, 109, 110]]]);
  assert.deepEqual([got.lo, got.hi], [100, 109]);
});

test('una lacuna lascia vuote le sue colonne', () => {
  // 100 s, poi 900 s di vuoto, poi 100 s: colonne da 1 s.
  const {extremes} = signalWindow(channel('cmH2O', [0, 0.04, flat(2500, 1)], [1000, 0.04, flat(2500, 2)]), T, T + 1100000, 1100);
  const filled = Array.from({length: 1100}, (_, i) => Number.isNaN(extremes[2 * i]) ? 0 : extremes[2 * i]);
  assert.deepEqual([filled[0], filled[99], filled[100], filled[999], filled[1000], filled[1099]], [1, 1, 0, 0, 2, 2]);
  assert.equal(filled.filter(v => v === 0).length, 900);
});

test('da vicino la lacuna e i valori assenti restano, due file contigui diventano un tratto solo', () => {
  const got = signalWindow(channel('cmH2O', [0, 1, [1, 2, NaN, 4]], [4, 1, [5, 6]], [10, 1, [7]]), T, T + 20000, 800);
  assert.deepEqual(got.segments.map(s => [s.start - T, [...s.values]]), [[0, [1, 2, NaN, 4, 5, 6]], [10000, [7]]]);
  assert.deepEqual([got.lo, got.hi], [1, 7]);
});

test('due tratti nella stessa colonna si uniscono negli estremi', () => {
  const {extremes} = signalWindow(channel('cmH2O', [0, 0.01, flat(100, 1)], [1, 0.01, flat(100, 5)]), T, T + 2000, 1);
  assert.deepEqual([...extremes], [1, 5]);
});

test('senza valori nell\'intervallo non c\'è scala', () => {
  const ch = channel('cmH2O', [0, 1, [NaN, NaN]], [100, 1, [1]]);
  for (const [from, to] of [[0, 2], [20, 30]]) {
    const {lo, hi} = signalWindow(ch, T + from * 1000, T + to * 1000, 800);
    assert.deepEqual([lo, hi], [null, null]);
  }
  assert.deepEqual(signalWindow(ch, T + 20000, T + 30000, 800).segments, []);
});

test('i valori sono nell\'unità mostrata, gli originali non cambiano', () => {
  const ch = channel('L/s', [0, 1, [0.5, -0.5]]);
  assert.deepEqual([...signalWindow(ch, T, T + 2000, 800).segments[0].values], [30, -30]);
  assert.deepEqual([...signalWindow(channel('L/s', [0, 1, [0.5, -0.5, 0]]), T, T + 3000, 1).extremes], [-30, 30]);
  assert.deepEqual(sampleAt(ch, T), {time: T, value: 30});
  assert.deepEqual([...ch.segments[0].values], [0.5, -0.5]);
});

test('il campione sotto il cursore è il più vicino, nella lacuna non c\'è', () => {
  const ch = channel('cmH2O', [0, 2, [1, 2, NaN]], [100, 2, [9]]);
  const at = seconds => sampleAt(ch, T + seconds * 1000);
  assert.deepEqual(at(0.9), {time: T, value: 1});
  assert.deepEqual(at(1), {time: T + 2000, value: 2});
  assert.equal(at(4), null);
  assert.equal(at(50), null);
  assert.equal(at(-1), null);
  assert.deepEqual(at(101.9), {time: T + 100000, value: 9});
  assert.equal(at(102), null);
});

// Intervalli Philips: ogni valore vale per tutta la sua durata.
const steps = (...segments) => { const ch = channel('cmH2O', ...segments); ch.segments.forEach(s => { s.step = true; }); return ch; };

test('un intervallo cominciato prima della vista si vede e fa la scala, anche con un pixel', () => {
  const ch = steps([0, 120, [8]], [120, 60, [10, 12]], [600, 60, [20]]);
  const parts = (from, to, pixels = 800) => { const {lo, hi, extremes, segments} = signalWindow(ch, T + from * 1000, T + to * 1000, pixels); return [lo, hi, extremes, segments.map(s => [s.start - T, s.dt, [...s.values], s.step])]; };
  assert.deepEqual(parts(50, 60), [8, 8, undefined, [[0, 120, [8], true]]]);
  assert.deepEqual(parts(100, 190, 1), [8, 12, undefined, [[0, 120, [8], true], [120000, 60, [10, 12], true]]]);
  // Finisce dove comincia la vista, o comincia dove finisce: non c'è.
  assert.deepEqual(parts(180, 240), [12, 12, undefined, [[180000, 60, [12], true]]]);
  assert.deepEqual(parts(240, 600), [null, null, undefined, []]);
});

test('il cursore dà il valore dell\'intervallo in cui si trova', () => {
  const ch = steps([0, 60, [8, 10]], [600, 60, [20]]);
  const at = seconds => sampleAt(ch, T + seconds * 1000);
  assert.deepEqual([at(0), at(59.9), at(60), at(119.9)], [{time: T, value: 8}, {time: T, value: 8}, {time: T + 60000, value: 10}, {time: T + 60000, value: 10}]);
  assert.deepEqual([at(120), at(599)], [null, null]);
});

// Polar: gli orari sono quelli dei campioni, non inizio più passo.
const irregular = (polarType, times, values, more = {}) => ({unit: 'bpm', polarType, segments: [{start: times[0], dt: 1, times: Float64Array.from(times), values: Float64Array.from(values), quality: Uint8Array.from(values, () => 1), ...more}]});

test('con orari irregolari la finestra usa gli orari veri, uno in più per lato', () => {
  const channel = irregular('hr', [0, 900, 2500, 2600, 7000], [50, 51, 52, 53, 54]);
  const found = signalWindow(channel, 2000, 3000, 100);
  assert.deepEqual([found.lo, found.hi], [52, 53]);
  assert.equal(found.segments.length, 1);
  assert.deepEqual([...found.segments[0].times], [900, 2500, 2600, 7000]);
  assert.deepEqual([...found.segments[0].values], [51, 52, 53, 54]);
  assert.equal(found.segments[0].points, false);
  assert.equal(signalWindow({...channel, polarType: 'rr'}, 2000, 3000, 100).segments[0].points, true);
  // Più di due campioni per pixel: la colonna è quella dell'orario vero.
  assert.deepEqual([...signalWindow(channel, 0, 8000, 2).extremes], [50, 53, 54, 54]);
});

test('il cursore Polar trova il campione più vicino entro la tolleranza, e dice se è escluso', () => {
  const channel = irregular('hr', [0, 900, 2500], [50, 51, 52]);
  channel.segments[0].quality[2] = 0;
  assert.deepEqual(sampleAt(channel, 1000), {time: 900, value: 51});
  assert.deepEqual(sampleAt(channel, 2400), {time: 2500, value: 52, excluded: true});
  assert.equal(sampleAt(channel, 4501), null);
  assert.equal(sampleAt({...channel, polarType: 'ecg'}, 921), null);
  assert.deepEqual(sampleAt({...channel, polarType: 'ecg'}, 920), {time: 900, value: 51});
});

test('le finestre HRV durano fino alla loro fine, e senza valore non sono zero', () => {
  const channel = irregular('hrv', [0, 300000, 600000], [32, NaN, 40], {ends: Float64Array.from([300000, 600000, 900000]), step: true});
  const found = signalWindow(channel, 100000, 700000, 100);
  assert.deepEqual([found.lo, found.hi], [32, 40]);
  assert.deepEqual([...found.segments[0].times], [0, 300000, 600000]);
  assert.deepEqual([...found.segments[0].ends], [300000, 600000, 900000]);
  assert.deepEqual(sampleAt(channel, 299999), {time: 0, value: 32});
  assert.equal(sampleAt(channel, 300000), null);
  assert.equal(sampleAt(channel, 900000), null);
});

test('tra due file Polar vicini il cursore prende il campione più vicino, non il primo entro la tolleranza', () => {
  const [a] = irregular('hr', [58000, 59000], [60, 60]).segments, [b] = irregular('hr', [60000, 61000], [90, 90]).segments;
  const channel = {unit: 'bpm', polarType: 'hr', segments: [a, b]};
  assert.deepEqual(sampleAt(channel, 60000), {time: 60000, value: 90});
  assert.deepEqual(sampleAt(channel, 59400), {time: 59000, value: 60});
});

test('sensori: i campioni esclusi non allargano la scala, e il cursore li dice esclusi', () => {
  const times = Float64Array.from([0, 10, 20], t => T + t);
  const sensor = (quality, rate = 100) => ({unit: 'mV', sensor: true, points: !rate, near: 15,
    segments: [{start: T, dt: 0.01, times, values: Float64Array.of(3300, 1380, 1390), quality: Uint8Array.from(quality)}]});
  const got = signalWindow(sensor([0, 1, 1]), T, T + 20, 800);
  assert.deepEqual([got.lo, got.hi, got.segments[0].values.length, got.segments[0].points], [1380, 1390, 3, false]);
  assert.deepEqual([signalWindow(sensor([0, 1, 1]), T, T + 20, 1).lo, signalWindow(sensor([0, 1, 1]), T, T + 20, 1).hi], [1380, 1390]);
  // Tutti esclusi: si vedono comunque.
  assert.equal(signalWindow(sensor([0, 0, 0]), T, T + 20, 800).hi, 3300);
  assert.equal(signalWindow(sensor([1, 1, 1], 0), T, T + 20, 800).segments[0].points, true);
  assert.deepEqual(sampleAt(sensor([0, 1, 1]), T + 1), {time: T, value: 3300, excluded: true});
  assert.equal(sampleAt(sensor([0, 1, 1]), T + 36), null);
});

// Canali regolari binari (SG-24): a 1 kHz, campioni grezzi o riassunto ogni 128.
const regular = async (values, {start = T, range, joined} = {}) => {
  const {envelope} = await import('../engine/regular.js');
  const raw = Int16Array.from(values);
  return {samples: {start, dt: .001, values: raw, ...(range && {range}), ...(joined && {joined})},
    bins: {start, dt: .128, bins: envelope(raw, range), ...(joined && {joined})}};
};
const emg = segments => ({unit: 'mV', sensor: true, near: 1.5, segments});

test('il picco di un solo campione resta nel riassunto', async () => {
  const values = new Int16Array(100000).fill(10);
  values[54321] = 900; values[12345] = -700;
  const {bins} = await regular(values);
  const got = signalWindow(emg([bins]), T, T + 100000, 100);
  assert.deepEqual([got.lo, got.hi, got.extremes.length, got.extremes[2 * 54 + 1], got.extremes[2 * 12]], [-700, 900, 200, 900, -700]);
});

test('segmenti contigui restano una linea sola, con i loro orari', async () => {
  const one = await regular([1, 2, 3]), next = await regular([4, 5], {start: T + 6, joined: true}), far = await regular([4, 5], {start: T + 6});
  const got = signalWindow(emg([one.samples, next.samples]), T, T + 10, 800);
  assert.deepEqual(got.segments.map(s => [s.start - T, Array.from(s.values), !!s.joined]), [[0, [1, 2, 3], false], [6, [4, 5], true]]);
  assert.equal(signalWindow(emg([one.samples, far.samples]), T, T + 10, 800).segments[1].joined, undefined);
});

test('i campioni ai limiti non allargano la scala, con campioni e con riassunto', async () => {
  const {samples, bins} = await regular([0, 100, 200, 3300, 150], {range: [0, 3100]});
  for (const [segment, pixels] of [[samples, 800], [samples, 1], [bins, 1]]) {
    const got = signalWindow(emg([segment]), T, T + 5, pixels);
    assert.deepEqual([got.lo, got.hi], [100, 200]);
  }
  // Tutti esclusi: si vedono.
  const flat = await regular([3300, 3300], {range: [0, 3100]});
  assert.equal(signalWindow(emg([flat.samples]), T, T + 2, 800).hi, 3300);
  assert.equal(signalWindow(emg([flat.bins]), T, T + 2, 8).hi, 3300);
});

test('una pausa più larga di una colonna lascia vuote le colonne, anche con pochi campioni', async () => {
  const a = await regular(new Int16Array(1000).fill(1)), b = await regular(new Int16Array(1000).fill(2), {start: T + 9000});
  const got = signalWindow(emg([a.bins, b.bins]), T, T + 10000, 10);
  assert.deepEqual(Array.from({length: 10}, (_, i) => got.extremes[2 * i]).map(v => Number.isNaN(v) ? '-' : v), [1, '-', '-', '-', '-', '-', '-', '-', '-', 2]);
  // Un solo gruppo in una vista di un'ora: resta disegnato a estremi.
  assert.equal(signalWindow(emg([(await regular([7])).bins]), T, T + 3600000, 800).extremes[0], 7);
});

test('il cursore sul canale regolare dà il campione, lo dice escluso, e nella pausa non c\'è', async () => {
  const a = await regular([0, 10, 20], {range: [0, 100]}), b = await regular([30], {start: T + 2000});
  const channel = emg([a.samples, b.samples]);
  assert.deepEqual(sampleAt(channel, T + 1.2), {time: T + 1, value: 10});
  assert.deepEqual(sampleAt(channel, T), {time: T, value: 0, excluded: true});
  assert.equal(sampleAt(channel, T + 500), null);
});

test('una vista larga fuori dai dati del sensore è vuota, senza errori', async () => {
  const {bins} = await regular([1, 2, 3]);
  for (const [from, to] of [[3600000, 4200000], [-600000, -1000]]) {
    const got = signalWindow(emg([bins]), T + from, T + to, 800);
    assert.deepEqual([got.lo, got.segments], [null, []]);
  }
});
