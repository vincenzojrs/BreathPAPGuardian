// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {writeManifest, writeLogger, writeRegular, sha256, csv} = require('./synthetic/sensor.js');
const {zip} = require('./synthetic/zip.js');

const ROOT = path.resolve(__dirname, '..');

// Il validatore del produttore, da riga di comando, su una cartella o uno ZIP.
function validate(t, files, asZip = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sensor-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  let target = dir;
  if (asZip) { target = path.join(dir, 'registrazione.zip'); fs.writeFileSync(target, zip(files)); }
  else for (const f of files) fs.writeFileSync(path.join(dir, f.path), f.data);
  const run = spawnSync('python3', [path.join(ROOT, 'tools/validate_sensor.py'), target], {encoding: 'utf8'});
  return {code: run.status, out: run.stdout};
}
const edit = change => writeManifest({change: m => { change(m); return m; }});
// Sostituisce la serie e ricalcola l'impronta, così l'unico difetto è quello voluto.
function withSeries(lines, rows) {
  const data = csv(lines), files = writeManifest({change: m => { m.channels[0].files[0] = {path: 'masseter.csv', sha256: sha256(data), rows}; return m; }});
  files[1].data = data;
  return files;
}

test('il validatore accetta una registrazione valida, in cartella e in ZIP', t => {
  for (const asZip of [false, true]) assert.deepEqual(validate(t, writeManifest(), asZip), {code: 0, out: 'valido\n'});
});

test('il validatore dice cosa non va, una riga per problema', t => {
  const cases = [
    [edit(m => { m.version = 2; }), /versione non supportata/],
    [edit(m => { m.format = 'altro'; }), /non è un manifest/],
    [edit(m => { delete m.time_zone; }), /time_zone/],
    [edit(m => { m.channels[0].files[0].sha256 = '0'.repeat(64); }), /impronta/],
    [edit(m => { m.channels[0].files[0].rows = 7; }), /attese 7 righe, trovate 6/],
    [edit(m => { m.channels[0].files[0].path = '../x.csv'; }), /percorso/],
    [edit(m => { m.channels[0].files[0].path = 'assente.csv'; }), /file mancante/],
    [edit(m => { m.channels[0].kind = 'altro'; }), /non ancora supportato/],
    [withSeries(['timestamp_unix_ns,value', '1766000000000.5,1'], 1), /riga 2: .*intero/],
    [withSeries(['timestamp_unix_ns,value', '2,1', '1,1'], 2), /riga 3: .*torna indietro/],
    [withSeries(['timestamp_unix_ns,value', '1,1,7'], 1), /riga 2: .*colonne/],
    [withSeries(['timestamp_unix_ns,value', '1,abc'], 1), /riga 2: .*numero/],
    [withSeries(['time,value', '1,1'], 1), /colonne/],
  ];
  for (const [files, pattern] of cases) {
    const {code, out} = validate(t, files);
    assert.equal(code, 1, String(pattern));
    assert.match(out, pattern);
  }
});

const read = (files, options) => import('../engine/sensor.js').then(m => m.readSensor(files.map(f => new File([f.data], f.path)), options));
// 2026-12-10 21:00 UTC sono le 22:00 sull'orologio a Roma.
const WALL = Date.UTC(2026, 11, 10, 22);
const offsets = times => Array.from(times, t => t - times[0]);

test('il manifest dà punti, scala e eventi sull\'orologio PAP', async () => {
  const got = await read(writeManifest(), {});
  assert.deepEqual([got.kind, got.zone, got.start - WALL, got.needsStart, got.anchor.kind], ['manifest', 'Europe/Rome', 0, false, 'absolute']);
  const [emg] = got.channels;
  assert.deepEqual([emg.name, emg.unit, emg.rate, emg.range], ['EMG massetere', 'mV', 100, [0, 3100]]);
  assert.deepEqual([offsets(emg.times), Array.from(emg.values), emg.breaks], [[0, 10, 20, 30, 40, 50], [1380, 1381, 1382, 1383, 1384, 1385], []]);
  assert.deepEqual(got.events.map(e => [e.type, e.time - WALL, e.value]), [['marcatore', 20, '1']]);
});

test('il manifest segnala gli stessi difetti del validatore', async () => {
  const broken = async (files, pattern) => {
    const [channel] = (await read(files, {})).channels;
    assert.match(channel.error ?? channel.problems.map(p => `riga ${p.line}: ${p.message}`).join('\n'), pattern);
  };
  await broken(edit(m => { m.channels[0].files[0].sha256 = '0'.repeat(64); }), /impronta/);
  await broken(edit(m => { m.channels[0].files[0].rows = 7; }), /attese 7 righe, trovate 6/);
  await broken(edit(m => { m.channels[0].files[0].path = '../x.csv'; }), /percorso/);
  await broken(edit(m => { m.channels[0].files[0].path = 'assente.csv'; }), /file mancante/);
  await broken(edit(m => { m.channels[0].kind = 'altro'; }), /non ancora supportato/);
  await broken(withSeries(['timestamp_unix_ns,value', '1766000000000.5,1', '1766000000001000000,1'], 2), /riga 2: .*intero/);
  await broken(withSeries(['timestamp_unix_ns,value', '1766000000002000000,1', '1766000000001000000,1'], 2), /riga 3: .*torna indietro/);
  await broken(withSeries(['timestamp_unix_ns,value', '1766000000001000000,1,7', '1766000000002000000,1'], 2), /riga 2: .*colonne/);
  await broken(withSeries(['time,value', '1,1'], 1), /colonne/);
  await assert.rejects(read(edit(m => { m.version = 2; }), {}), /versione non supportata/);
  await assert.rejects(read(edit(m => { delete m.time_zone; }), {}), /time_zone/);
});

test('nanosecondi oltre 2^53 restano in ordine e un canale rotto non ferma gli altri', async () => {
  const got = await read(withSeries(['timestamp_unix_ns,value', '1766000000000000001,1', '1766000000000000002,2'], 2), {});
  assert.deepEqual([got.channels[0].problemCount, got.channels[0].values.length], [0, 2]);
  const data = csv(['timestamp_unix_ns,value', '1766000000000000000,']);
  const two = await read([...writeManifest({change: m => { m.channels.push({id: 'b', name: 'Vuoto', unit: 'g', kind: 'series',
    files: [{path: 'b.csv', sha256: sha256(data), rows: 1}]}); return m; }}), {path: 'b.csv', data}], {});
  assert.deepEqual(two.channels.map(c => !!c.error), [false, true]);
});

test('il logger retrodata dall\'ora_mac, tollera 2 ms e taglia su persi e salti di campione', async () => {
  // ora_mac al campione 3 e scritta dopo i primi: i primi tre si retrodatano.
  const jitter = await read(writeLogger({time: i => 6000 + i * 10 + (i > 4 ? 2 : 0)}), {zone: 'Europe/Rome'});
  assert.deepEqual([jitter.kind, jitter.start - WALL, jitter.anchor.kind, jitter.channels[0].breaks], ['logger', 0, 'event', []]);
  assert.deepEqual([jitter.channels[0].name, jitter.channels[0].unit, jitter.channels[0].rate], ['EMG massetere - logger sintetico', 'mV', 100]);
  const lost = await read(writeLogger({events: [{after: 1, text: '# evento,persi,5,2'}, {after: 0, text: '# evento,marcatore,6,1'}]}), {});
  // La riga persi è scritta prima del campione 5: il taglio cade lì.
  assert.deepEqual([lost.channels[0].breaks, lost.events.map(e => [e.type, e.time - lost.start])], [[5], [['marcatore', 60]]]);
  assert.match(lost.warnings.join(), /persi.*campione 5/);
  const jump = await read(writeLogger({index: i => i > 4 ? i + 10 : i}), {});
  assert.deepEqual(jump.channels[0].breaks, [5]);
  const slow = await read(writeLogger({time: i => 6000 + i * 10 + (i > 4 ? 6 : 0)}), {});
  assert.deepEqual(slow.channels[0].breaks, [5]);
});

test('logger: ora_mac assente dal campione, mancante, ripetuta', async () => {
  // Persi 1000 campioni (10 s) da quello di ora_mac: il successivo è di 10 s dopo, l'inizio non si sposta.
  const jump = i => i >= 3 ? i + 1000 : i;
  const lossy = {index: jump, time: i => 6000 + jump(i) * 10};
  const gap = await read(writeLogger(lossy), {});
  assert.deepEqual([gap.anchor.kind, gap.start - WALL, offsets(gap.channels[0].times)[3]], ['event', 0, 10030]);
  assert.match(gap.warnings.join(), /campione 3.*corretta di 10 s/);
  // Anche la seconda ora_mac può cadere su un campione perso: nessuno scarto inventato.
  const second = await read(writeLogger({...lossy, events: [{after: 7, text: `# evento,ora_mac,500,${Date.UTC(2026, 11, 10, 21) + 5000}`}]}), {});
  assert.equal(second.anchor.deviationMs, 0);
  // Senza frequenza non si può contare: vale il successivo, con l'avviso.
  const unknown = await read(writeLogger(lossy), {rate: null});
  assert.equal(unknown.start - WALL, -10000);
  assert.match(unknown.warnings.join(), /campione 3.*anticipato/);
  const none = await read(writeLogger({anchor: null}), {});
  assert.deepEqual([none.needsStart, none.anchor.kind, none.start], [true, 'manual', 0]);
  const byHand = await read(writeLogger({anchor: null}), {start: WALL + 1000});
  assert.deepEqual([byHand.needsStart, byHand.start - WALL, offsets(byHand.channels[0].times)[7]], [false, 1000, 70]);
  const after = await read(writeLogger({anchor: null, samples: 6, events: [{after: 5, text: `# evento,ora_mac,7,${Date.UTC(2026, 11, 10, 21)}`}]}), {});
  assert.equal(after.needsStart, true);
  const twice = await read(writeLogger({events: [{after: 7, text: `# evento,ora_mac,7,${Date.UTC(2026, 11, 10, 21) + 70 + 25}`}]}), {});
  assert.equal(twice.anchor.deviationMs, 25);
});

test('logger: più canali, valore assente, colonna illeggibile, riga troncata e limiti dichiarati', async () => {
  const two = await read(writeLogger({columns: ['mV', 'rotta', 'b'], value: i => [i === 2 ? '' : 1380 + i, 'x', i]}), {});
  assert.deepEqual(two.channels.map(c => [c.name, !!c.error]), [['mV', false], ['rotta', true], ['b', false]]);
  assert.ok(Number.isNaN(two.channels[0].values[2]));
  assert.deepEqual([two.channels[0].summary.count, two.channels[0].summary.absent], [7, 1]);
  const cut = writeLogger();
  cut[0].data = Buffer.from(cut[0].data.toString() + '8,6080,13');
  const truncated = await read(cut, {});
  assert.equal(truncated.channels[0].values.length, 8);
  assert.match(truncated.channels[0].problems[0].message, /troncata/);
  const limited = await read(writeLogger({header: ['# minimo_valido,mV,1381', '# massimo_valido,mV,1386']}), {});
  const [c] = limited.channels;
  assert.deepEqual(Array.from(c.quality), [0, 0, 1, 1, 1, 1, 0, 0]);
  assert.deepEqual(c.summary, {count: 4, excluded: 4, absent: 0, min: 1382, max: 1385, mean: 1383.5});
  const free = (await read(writeLogger(), {})).channels[0];
  assert.deepEqual([free.summary.excluded, free.summary.min, free.range], [0, 1380, null]);
});

test('l\'ora ripetuta sull\'orologio PAP rifiuta la registrazione', async () => {
  // 25 ottobre 2026: alle 01:00 UTC l'ora di Roma torna da 03:00 a 02:00.
  await assert.rejects(read(writeLogger({start: Date.UTC(2026, 9, 25, 0, 59, 59, 960), anchor: 0}), {zone: 'Europe/Rome', clock: 'follow'}), /ripetuta|torna indietro/);
});

test('il CSV semplice si mappa a mano: colonna, unità, frequenza e inizio', async () => {
  const files = [{path: 'spo2.csv', data: csv(['secondi,spo2,quality', '0,97,1', '1,96,0', '2.5,95,1'])}];
  const found = await read(files, {});
  assert.deepEqual([found.kind, found.columns, found.time, found.needsStart], ['plain', ['secondi', 'spo2', 'quality'], {column: 'secondi', unit: 'rel-s'}, true]);
  assert.deepEqual(found.channels.map(c => [c.column, c.name, c.unit]), [['spo2', 'spo2', '']]);
  const got = await read(files, {start: WALL, rate: 1, channels: [{column: 'spo2', name: 'SpO2', unit: '%'}]});
  assert.deepEqual([got.channels[0].name, got.channels[0].unit, got.channels[0].rate, Array.from(got.channels[0].quality)], ['SpO2', '%', 1, [1, 0, 1]]);
  // Con 1 Hz dichiarato 1,5 s non tagliano, oltre sì.
  assert.deepEqual([offsets(got.channels[0].times), got.channels[0].breaks], [[0, 1000, 2500], []]);
  const unix = await read([{path: 'a.csv', data: csv(['t,v', `${WALL},1`])}], {});
  assert.equal(unix.time.unit, 'ms');
  await assert.rejects(read([{path: 'a.csv', data: csv(['t;v', '1;2'])}], {}), /virgola/);
});

test('l\'indice conserva tempi, valori, qualità e tagli identici', async () => {
  const {packIndex, unpackIndex} = await import('../engine/sensor.js');
  const got = await read(writeLogger({columns: ['mV', 'b'], value: i => [1380 + i, i === 2 ? '' : i / 3], events: [{after: 0, text: '# evento,persi,4,1'}]}), {});
  const bytes = packIndex(got.channels), back = unpackIndex(bytes);
  for (const [i, c] of got.channels.entries()) for (const key of ['times', 'values', 'quality', 'breaks']) assert.deepEqual(Array.from(back[i][key]), Array.from(c[key]), key);
  assert.equal(back[0].times, back[1].times);
  // Un solo blocco in memoria, con i valori interi a due byte.
  assert.deepEqual([back[0].values.constructor.name, back[1].values.constructor.name], ['Int16Array', 'Float64Array']);
  assert.equal(new Set(back.flatMap(c => [c.times.buffer, c.values.buffer, c.quality.buffer])).size, 1);
});

test('oltre 128 MB la registrazione si rifiuta', async () => {
  const {readSensor} = await import('../engine/sensor.js');
  await assert.rejects(readSensor([{name: 'grande.csv', size: 129 * 1048576}], {}), /128 MB/);
});

test('revisione: gli originali sono i file citati dal manifest, qualunque estensione', async () => {
  const files = writeManifest({change: m => { m.channels[0].files[0].path = 'masseter.txt'; return m; }});
  files[1].path = 'masseter.txt';
  const got = await read([...files, {path: 'estraneo.csv', data: csv(['a,b'])}], {});
  assert.deepEqual(got.files.map(f => f.name), ['events.csv', 'manifest.json', 'masseter.txt']);
});

test('revisione: un evento troncato o senza campione non si usa e si segnala', async () => {
  for (const line of ['# evento,ora_mac,5,17662680', '# evento,marcatore,19', '# evento,ora_mac,,1766268000000']) {
    const files = writeLogger({anchor: null});
    files[0].data = Buffer.from(files[0].data.toString() + line + (line.includes(',,') ? '\n' : ''));
    const got = await read(files, {});
    assert.deepEqual([got.needsStart, got.events], [true, []], line);
    assert.match(got.warnings.join(), /evento/, line);
  }
});

test('revisione: un byte non UTF-8 perde solo la sua riga', async () => {
  const files = writeLogger();
  const data = files[0].data, at = data.indexOf('4,6040');
  files[0].data = Buffer.concat([data.subarray(0, at), Buffer.from([0xff]), data.subarray(at)]);
  const got = await read(files, {});
  assert.deepEqual([got.channels[0].values.length, got.channels[0].problemCount], [7, 1]);
});

test('revisione: qualità, tempi fuori scala, limiti e frequenza errati si segnalano', async () => {
  const spaced = await read([{path: 'a.csv', data: csv(['t,v,quality', `${WALL},1, 0`, `${WALL + 1},2,7`])}], {});
  assert.deepEqual([Array.from(spaced.channels[0].quality), spaced.channels[0].problemCount], [[0, 0], 1]);
  const huge = await read(withSeries(['timestamp_unix_ns,value', '1766000000000000000,1', '99999999999999999999999999,2'], 2), {});
  assert.deepEqual([huge.channels[0].values.length, huge.channels[0].problemCount], [1, 1]);
  for (const change of [c => { c.rate_hz = -1; }, c => { c.valid_range = [3100, 0]; }]) {
    const [channel] = (await read(edit(m => change(m.channels[0])), {})).channels;
    assert.match(channel.error, /rate_hz|valid_range/);
  }
  await assert.rejects(read(edit(m => { m.channels[0].name = 5; }), {}), /name/);
  const data = Buffer.alloc(0);
  const empty = await read(edit(m => { m.events = {path: 'events.csv', sha256: sha256(data), rows: 0}; }).map(f => f.path === 'events.csv' ? {path: f.path, data} : f), {});
  assert.deepEqual([empty.channels[0].error, empty.warnings.length], [undefined, 1]);
});

test('revisione: avviso per CSV troncato; taglio nel cambio d\'ora', async () => {
  const cut = await read([{path: 'a.csv', data: Buffer.from(`t,v\n${WALL},1380\n${WALL + 10},13`)}], {});
  assert.match(cut.warnings.join(), /troncat/);
  // 29 marzo 2026: alle 01:00 UTC l'ora di Roma salta dalle 2 alle 3.
  const spring = await read(writeLogger({start: Date.UTC(2026, 2, 29, 0, 59, 59, 960), anchor: 0}), {clock: 'follow'});
  assert.deepEqual(spring.channels[0].breaks, [4]);
  await read(writeLogger({header: ['# minimo_valido,__proto__,5']}), {});
  assert.equal({}.minimo_valido, undefined);
});

test('revisione: il validatore rifiuta ciò che l\'app rifiuta', t => {
  for (const [files, pattern] of [
    [edit(m => { m.time_zone = 'Europe/Roma'; }), /time_zone/],
    [edit(m => { m.channels[0].name = 5; }), /name/],
    [withSeries(['timestamp_unix_ns,value', '99999999999999999999999999,1'], 1), /intervallo/],
    [withSeries(['timestamp_unix_ns,value', '1,"1,5"'], 1), /colonne/],
  ]) assert.match(validate(t, files).out, pattern);
});

test('revisione: rate_hz e valid_range null valgono come assenti', async () => {
  const [channel] = (await read(edit(m => { m.channels[0].rate_hz = null; m.channels[0].valid_range = null; }), {})).channels;
  assert.deepEqual([channel.error, channel.rate, channel.range], [undefined, null, null]);
});

// Tre campioni prima delle 01:00 UTC del 25 ottobre 2026 e tre dopo.
const CHANGE = Date.UTC(2026, 9, 25, 1) - 30;
const autumn = {
  manifest: () => writeManifest({start: CHANGE}),
  logger: () => writeLogger({start: CHANGE, samples: 6}),
  plain: () => [{path: 'x.csv', data: csv(['timestamp_unix_ms,value', ...Array.from({length: 6}, (_, i) => `${CHANGE + i * 10},1`)])}],
};

test('al cambio d\'ora i tre ingressi chiedono come si è comportato l\'orologio', async () => {
  const two = Date.UTC(2026, 9, 25, 2);
  for (const [kind, files] of Object.entries(autumn)) {
    const asked = await read(files(), {zone: 'Europe/Rome'});
    assert.deepEqual([asked.zone, asked.change.zone, asked.change.before, asked.change.after, asked.change.choice], ['Europe/Rome', 'Europe/Rome', '+02:00', '+01:00', null], kind);
    const before = await read(files(), {zone: 'Europe/Rome', clock: 'before'});
    assert.deepEqual([before.start - two, before.end - two], [1000 * 3600 - 30, 1000 * 3600 + 20], kind);
    assert.equal((await read(files(), {zone: 'Europe/Rome', clock: 'after'})).start - two, -30, kind);
    await assert.rejects(() => read(files(), {zone: 'Europe/Rome', clock: 'follow'}), /ripetuta/, kind);
  }
  assert.equal((await read(autumn.manifest(), {clock: 'after'})).events[0].time - two, -10);
  assert.equal((await read(writeManifest(), {})).change, null);
});

test('in primavera, seguendo il cambio, resta il vuoto di un\'ora', async () => {
  const got = await read(writeManifest({start: Date.UTC(2026, 2, 29, 1) - 30}), {clock: 'follow'});
  const [emg] = got.channels;
  assert.deepEqual([emg.times[3] - emg.times[2], emg.breaks, got.zone], [3600010, [3], 'Europe/Rome']);
});

test('il cambio d\'ora vale per la registrazione intera, non canale per canale', async () => {
  // Il primo canale comincia dopo il cambio, il secondo prima.
  const late = csv(['timestamp_unix_ns,value', `${BigInt(CHANGE + 100) * 1000000n},1`]);
  const files = writeManifest({start: CHANGE, change: m => {
    m.channels.unshift({id: 'tardi', name: 'Tardi', unit: 'mV', kind: 'series', files: [{path: 'tardi.csv', sha256: sha256(late), rows: 1}]});
    return m;
  }});
  const got = await read([...files, {path: 'tardi.csv', data: late}], {clock: 'before'});
  const two = Date.UTC(2026, 9, 25, 3);
  assert.deepEqual(got.channels.map(c => c.times[0] - two), [70, -30]);
});

test('revisione: togliere un canale non cambia il cambio d\'ora né gli orari', async () => {
  const late = csv(['timestamp_unix_ns,value', `${BigInt(CHANGE + 1800000) * 1000000n},1`]);
  const files = writeManifest({start: CHANGE - 1800000, change: m => {
    m.channels.push({id: 'tardi', name: 'Tardi', unit: 'mV', kind: 'series', files: [{path: 'tardi.csv', sha256: sha256(late), rows: 1}]});
    return m;
  }});
  const all = [...files, {path: 'tardi.csv', data: late}];
  const [whole, one] = [await read(all, {clock: 'after'}), await read(all, {clock: 'after', channels: [{column: 'masseter', name: 'EMG', unit: 'mV'}]})];
  assert.deepEqual([one.start, one.end, one.zone, one.change], [whole.start, whole.end, whole.zone, whole.change]);
  assert.deepEqual([one.channels.length, one.channels[0].times[0]], [1, whole.channels[0].times[0]]);
});

// Canali regolari binari (SG-24). Ogni difetto parte da una registrazione valida.
const damaged = change => writeRegular({change: m => { change(m.channels[0], m.channels[0].files[0]); return m; }});
const twoPieces = at => writeRegular({pieces: [{at: 0, count: 100}, {at, count: 100}]});
const BROKEN_REGULAR = [
  [damaged(c => { c.dtype = 'int8'; }), /dtype/],
  [damaged(c => { c.rate = {num: 1000, den: 0}; }), /rate è una frazione/],
  [damaged(c => { delete c.rate; }), /rate è una frazione/],
  [damaged((c, f) => { f.sha256 = '0'.repeat(64); }), /impronta/],
  [damaged((c, f) => { f.count = 1999; }), /attesi 3998 byte, trovati 4000/],
  [damaged((c, f) => { f.start_unix_ns = '1.5'; }), /start_unix_ns/],
  [damaged((c, f) => { f.path = '../emg.bin'; }), /percorso/],
  [damaged(c => { c.files = []; }), /elenco dei file/],
  // Il secondo tratto inizia prima dell'ultimo campione del primo, che sta a 99 ms.
  [twoPieces(98), /sovrappongono/],
];

test('il validatore accetta otto ore a 1 kHz', t => {
  const files = writeRegular({seconds: 28800});
  assert.equal(JSON.parse(files[0].data).channels[0].files[0].count, 28800000);
  assert.deepEqual(validate(t, files), {code: 0, out: 'valido\n'});
});

test('il validatore accetta i tipi ammessi, i tratti contigui e lo ZIP', t => {
  for (const dtype of ['int16', 'uint16', 'int32', 'float32', 'float64']) assert.equal(validate(t, writeRegular({dtype})).code, 0, dtype);
  for (const at of [99, 100, 5000]) assert.equal(validate(t, twoPieces(at)).code, 0, String(at));
  assert.equal(validate(t, writeRegular(), true).code, 0);
});

test('il validatore dice cosa non va in un canale regolare', t => {
  for (const [files, pattern] of BROKEN_REGULAR) {
    const {code, out} = validate(t, files);
    assert.equal(code, 1, String(pattern));
    assert.match(out, pattern);
  }
});

test('lettore e validatore rifiutano gli stessi canali regolari', async () => {
  for (const [files, pattern] of BROKEN_REGULAR) assert.match((await read(files, {})).channels[0].error, pattern);
});

const pieceStarts = c => c.regular.pieces.map(p => p.start - WALL);

test('otto ore a 1 kHz: frequenza, durata e riepilogo senza limiti e assenze', async () => {
  const got = await read(writeRegular({seconds: 28800, range: [0, 999]}), {});
  const [emg] = got.channels;
  assert.deepEqual([emg.rate, got.end - got.start, got.start - WALL, emg.error], [1000, 28799999, 0, undefined]);
  // value = i % 1000: ogni mille campioni, lo 0 e il 999 toccano i limiti.
  assert.deepEqual([emg.summary.count, emg.summary.excluded, emg.summary.min, emg.summary.max], [28800000 - 57600, 57600, 1, 998]);
  assert.deepEqual([emg.regular.dtype, emg.regular.pieces.length, emg.regular.pieces[0].count, emg.envelopes[0].length], ['int16', 1, 28800000, 4 * 225000]);
  const gaps = await read(writeRegular({dtype: 'float32', value: i => i === 3 ? NaN : i === 4 ? Infinity : i}), {});
  assert.deepEqual([gaps.channels[0].summary.absent, gaps.channels[0].summary.count], [2, 1998]);
});

test('un confine tra file contigui non è una pausa, un buco sì', async () => {
  for (const at of [100, 103]) {
    const got = await read(twoPieces(at), {});
    assert.deepEqual([got.pauses.count, got.channels[0].regular.pieces.map(p => !!p.joined)], [0, [false, true]], String(at));
  }
  const got = await read(twoPieces(2099), {});
  assert.deepEqual([got.pauses.count, got.pauses.list.map(p => [p.start - WALL, p.end - WALL]), pieceStarts(got.channels[0]), !!got.channels[0].regular.pieces[1].joined],
    [1, [[99, 2099]], [0, 2099], false]);
});

test('le pause di una serie e del logger si contano come le altre', async () => {
  const data = csv(['timestamp_unix_ns,value', ...[0, 10, 2010].map(ms => `${BigInt(Date.UTC(2026, 11, 10, 21) + ms) * 1000000n},1`)]);
  const series = writeManifest({change: m => { m.channels[0].files[0] = {path: 'masseter.csv', sha256: sha256(data), rows: 3}; delete m.events; return m; }});
  series[1].data = data;
  assert.deepEqual((await read(series, {})).pauses.list.map(p => [p.start - WALL, p.end - WALL]), [[10, 2010]]);
  const logger = await read(writeLogger({columns: ['mV', 'b'], value: i => [1, 2], time: i => 6000 + i * 10 + (i > 3 ? 500 : 0)}), {});
  // Due colonne con gli stessi tempi: una pausa sola.
  assert.deepEqual([logger.pauses.count, logger.pauses.list[0].end - logger.pauses.list[0].start], [1, 510]);
  const many = await read(writeLogger({samples: 30, time: i => 6000 + i * 100}), {});
  assert.deepEqual([many.pauses.count, many.pauses.list.length], [29, 20]);
});

test('una frequenza non intera non accumula deriva su otto ore', async () => {
  const got = await read(writeRegular({rate: {num: 1000, den: 3}, seconds: 28800}), {});
  assert.ok(Math.abs(got.end - got.start - (9600000 - 1) * 3) < 1e-3, String(got.end - got.start));
});

test('canale regolare al cambio d\'ora: tre scelte', async () => {
  const two = Date.UTC(2026, 9, 25, 2), autumnFile = () => writeRegular({start: CHANGE, seconds: .05});
  const asked = await read(autumnFile(), {});
  assert.equal(asked.change.choice, null);
  assert.equal((await read(autumnFile(), {clock: 'before'})).start - two, 1000 * 3600 - 30);
  assert.equal((await read(autumnFile(), {clock: 'after'})).start - two, -30);
  await assert.rejects(() => read(writeRegular({start: CHANGE, seconds: .06}), {clock: 'follow'}), /ripetuta/);
  // In primavera il tratto si divide sul campione giusto e resta il vuoto di un'ora.
  const spring = Date.UTC(2026, 2, 29, 1);
  const got = await read(writeRegular({start: spring - 30, seconds: .06}), {clock: 'follow'});
  const {pieces} = got.channels[0].regular;
  assert.deepEqual([pieces.map(p => [p.first, p.count]), pieces[1].start - pieces[0].start, got.pauses.count], [[[0, 30], [30, 30]], 3600030, 1]);
});

test('l\'indice conserva anche i riassunti', async () => {
  const {packIndex, unpackIndex} = await import('../engine/sensor.js');
  const got = await read(writeRegular({seconds: 1, range: [0, 500], pieces: [{at: 0, count: 300}, {at: 5000, count: 700}]}), {});
  const [back] = unpackIndex(packIndex(got.channels));
  assert.deepEqual(back.envelopes.map(e => Array.from(e)), got.channels[0].envelopes.map(e => Array.from(e)));
  assert.equal(back.envelopes[0].length, 12);
  // Primo gruppo: campioni 0..127, estremi di tutti e dei soli validi.
  assert.deepEqual(Array.from(back.envelopes[0].subarray(0, 4)), [0, 127, 1, 127]);
});

test('i blocchi ricompongono il file byte per byte e uno alterato non si legge', async () => {
  const {packBlocks, readBlock, BLOCK} = await import('../engine/regular.js');
  const original = Int16Array.from({length: BLOCK * 2 + 5}, (_, i) => i % 3000).buffer;
  const {stored, blocks} = await packBlocks(original, 'int16'), packed = await stored.arrayBuffer();
  assert.equal(blocks.length, 3);
  const values = [];
  for (const b of blocks) values.push(...await readBlock(packed.slice(b.at, b.at + b.length), b.sha256, 'int16'));
  assert.deepEqual(Buffer.from(Int16Array.from(values).buffer), Buffer.from(original));
  await assert.rejects(readBlock(packed.slice(0, blocks[0].length - 4), blocks[0].sha256, 'int16'), /alterato/);
  await assert.rejects(readBlock(packed.slice(0, blocks[0].length), blocks[1].sha256, 'int16'), /alterato/);
});

test('lettore e validatore concordano sui numeri scritti in altro modo', async t => {
  const same = async (files, valid) => {
    const what = files[0].data.toString();
    assert.equal(validate(t, files).code === 0, valid, what);
    assert.equal((await read(files, {})).channels[0].error === undefined, valid, what);
  };
  // 1000.0 è lo stesso numero di 1000: molti serializzatori lo scrivono così.
  const text = (from, to) => { const files = writeRegular(); files[0].data = Buffer.from(files[0].data.toString().replace(from, to)); return files; };
  await same(text('"num":1000', '"num":1000.0'), true);
  await same(text('"count":2000', '"count":2000.0'), true);
  await same(text('"num":1000', '"num":10000000000000000000'), false);
  await same(damaged(c => { c.dtype = ['int16']; }), false);
  await same(damaged((c, f) => { f.start_unix_ns = '١'; }), false);
  await same(damaged(c => { c.valid_range = [false, 5]; }), false);
});

test('un tratto che inizia sull\'ultimo campione del precedente si legge', async () => {
  const from = 1796936400000152019n;
  const files = writeRegular({rate: {num: 3000, den: 1}, pieces: [{at: 0, count: 111}, {at: 100, count: 111}],
    change: m => { m.channels[0].files.forEach((f, i) => { f.start_unix_ns = String(from + BigInt(i) * 36666667n); }); return m; }});
  const got = await read(files, {});
  assert.deepEqual([got.channels[0].error, got.pauses.count], [undefined, 0]);
});
