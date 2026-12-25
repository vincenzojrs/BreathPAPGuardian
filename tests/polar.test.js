// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {parseNs, localWallMilliseconds, checkSession, prepare, channels} = require('../engine/polar.js');
const {zip} = require('./synthetic/zip.js');

const ns = (iso, extra = 0) => String(BigInt(Date.parse(iso)) * 1000000n + BigInt(extra));
// 2026-12-20 alle 21:00 UTC sono le 22:00 a Roma.
const T = '2026-12-20T21:00:00Z';
const at = seconds => ns(T, BigInt(seconds * 1000) * 1000000n);
const wall = Date.UTC(2026, 11, 20, 22);

const session = (extra = {}) => JSON.stringify({schema_version: 1, time_zone: 'Europe/Rome', start_unix_ns: at(0), end_unix_ns: at(600), ...extra});
const csv = (header, ...rows) => [header, ...rows.map(row => row.join(',')), ''].join('\n');
const ecg = (...rows) => csv('timestamp_unix_ns,ecg_uv,connection_segment', ...rows);
const hr = (...rows) => csv('timestamp_unix_ns,hr_bpm,sensor_contact', ...rows);
const rr = (...rows) => csv('timestamp_unix_ns,rr_ms,screen_accepted,connection_segment', ...rows);
const hrv = (...rows) => csv('window_start_unix_ns,window_end_unix_ns,rmssd_candidate_ms,usable_heuristic', ...rows);

const sample = () => ({
  'session.json': session(),
  '000_ecg.csv': ecg([at(0), 100, 1], [ns(T, 7692308), -50, 1], [at(1), 10, 2]),
  '000_hr.csv': hr([at(0), 60, true], [at(1), 0, false], [at(7), 61, true]),
  '000_rr.csv': rr([at(0.1), 860, true, 1], [at(0.95), 850, false, 1], [at(7), 900, true, 1]),
  '000_hrv.csv': hrv([at(0), at(300), 32, true], [at(300), at(600), '', false]),
});
const filesOf = contents => Object.entries(contents).map(([name, text]) => new File([text], name));
const load = async (contents, kinds, signal) => {
  const record = await prepare(filesOf(contents), null);
  return channels({...record, zone: record.info.zone}, kinds, signal);
};
const times = segment => [...segment.times].map(t => t - wall);

test('cartella e ZIP danno gli stessi canali', async () => {
  const bytes = zip([...Object.entries(sample()), ['note.txt', 'ignorato']].map(([name, data]) => ({path: 'sessione/' + name, data})));
  const record = await prepare([new File([bytes], 'sessione.zip')], null);
  const zipped = await channels({...record, zone: record.info.zone});
  assert.deepEqual(Object.keys(zipped), ['ecg', 'hr', 'rr', 'hrv']);
  assert.deepStrictEqual(zipped, await load(sample()));
});

test('rifiuta file mancanti, doppi o senza session.json', async () => {
  const {'000_hrv.csv': _, ...noHrv} = sample();
  await assert.rejects(() => load(noHrv), /Missing hrv/);
  await assert.rejects(() => prepare([...filesOf(sample()), new File(['x'], '000_HR.csv')], null), /Duplicate/);
  const {'session.json': __, ...noSession} = sample();
  await assert.rejects(() => load(noSession), /session\.json not found/);
});

test('segmenti e qualità, con finestra HRV senza valore', async () => {
  const c = await load(sample());
  assert.equal(c.ecg.segments.length, 2);
  assert.deepEqual([...c.ecg.segments[0].values], [100, -50]);
  assert.ok(Math.abs(times(c.ecg.segments[0])[1] - 7.692308) < 1e-3);
  assert.deepEqual(c.hr.segments.map(s => [[...s.values], [...s.quality]]), [[[60, 0], [1, 0]], [[61], [1]]]);
  assert.deepEqual(c.rr.segments.map(s => [...s.quality]), [[1, 0], [1]]);
  const [window] = c.hrv.segments;
  assert.deepEqual([...window.quality], [1, 0]);
  assert.ok(Number.isNaN(window.values[1]));
  assert.deepEqual([...window.ends].map(t => t - wall), [300000, 600000]);
});

test('senza la colonna del contatto la FC resta valida', async () => {
  const c = await load({...sample(), '000_hr.csv': csv('timestamp_unix_ns,hr_bpm', [at(0), 60])});
  assert.deepEqual([...c.hr.segments[0].quality], [1]);
});

test('i frammenti consegnati alla rinfusa restano in ordine di tempo', async () => {
  const contents = {'001_hr.csv': hr([at(60), 62, true]), ...sample()};
  assert.deepEqual((await load(contents, ['hr'])).hr.segments.map(s => times(s)[0]), [0, 7000, 60000]);
});

test('un frammento oltre 50.000 campioni è diviso', async () => {
  const rows = Array.from({length: 50001}, (_, i) => [ns(T, BigInt(i) * 7692308n), 1, 1]);
  const c = await load({...sample(), '000_ecg.csv': ecg(...rows)}, ['ecg']);
  assert.deepEqual(c.ecg.segments.map(s => s.values.length), [50000, 1]);
});

test('orari interi e ora estiva o invernale del PAP', () => {
  assert.equal(parseNs('1750000000000000001'), 1750000000000000001n);
  assert.throws(() => parseNs('1.4'), /timestamp/);
  assert.equal(localWallMilliseconds(ns('2026-12-03T11:08:00Z'), 'Europe/Rome'), Date.UTC(2026, 11, 3, 12, 8));
  assert.equal(localWallMilliseconds(ns('2026-07-03T11:08:00Z'), 'Europe/Rome'), Date.UTC(2026, 6, 3, 13, 8));
  assert.ok(Math.abs(localWallMilliseconds(ns(T, 1327600n), 'Europe/Rome') - wall - 1.3276) < 1e-3);
  assert.throws(() => localWallMilliseconds('123', 'bogus-zone'), /time zone/);
  assert.throws(() => checkSession({schema_version: 2}), /schema/);
});

test('lo scarto già applicato non viene sommato due volte', async () => {
  const offset = -19000000000n, source = at(0), target = String(BigInt(source) + offset);
  const shifted = {time_shift_applied: true, time_shift_offset_ns: String(offset), time_shift_source_start_unix_ns: source,
    time_shift_target_start_unix_ns: target, start_unix_ns: target};
  const record = await prepare(filesOf({...sample(), 'session.json': session(shifted), '000_hr.csv': hr([target, 60, true])}), null);
  assert.equal(record.info.shift.offsetNs, String(offset));
  assert.equal(record.info.start, wall - 19000);
  assert.equal((await channels({...record, zone: record.info.zone}, ['hr'])).hr.segments[0].times[0], wall - 19000);
  assert.throws(() => checkSession(JSON.parse(session({...shifted, time_shift_offset_ns: '-1'}))), /shift metadata/);
});

test("l'ora ripetuta è rifiutata dentro un file e tra due file", async () => {
  // 00:30 UTC sono le 02:30 estive, 01:10 UTC le 02:10 solari.
  const before = [ns('2026-10-25T00:30:00Z'), 60, true], after = [ns('2026-10-25T01:10:00Z'), 70, true];
  await assert.rejects(() => load({...sample(), '000_hr.csv': hr(before, after)}, ['hr']), /not monotonic/);
  await assert.rejects(() => load({...sample(), '000_hr.csv': hr(before), '001_hr.csv': hr(after)}, ['hr']), /not monotonic/);
  // Un frammento vuoto in mezzo non nasconde il salto.
  await assert.rejects(() => load({...sample(), '000_hr.csv': hr(before), '001_hr.csv': hr(), '002_hr.csv': hr(after)}, ['hr']), /not monotonic/);
});

test('due frammenti sovrapposti anche in UTC restano accettati', async () => {
  const c = await load({...sample(), '000_hr.csv': hr([at(0), 60, true], [at(2), 61, true]), '001_hr.csv': hr([at(1), 62, true])}, ['hr']);
  assert.deepEqual(c.hr.segments.map(s => times(s)[0]), [0, 1000]);
});

test('il caricamento si annulla prima e durante la lettura', async () => {
  const aborted = e => e.name === 'AbortError';
  await assert.rejects(() => load(sample(), undefined, AbortSignal.abort()), aborted);
  let checks = 0;
  await assert.rejects(() => load(sample(), ['hr'], {get aborted() { return ++checks > 2; }}), aborted);
  assert.equal(checks, 3);
});

test("chiedendo gli altri canali l'ECG non viene letto", async () => {
  const c = await load({...sample(), '000_ecg.csv': 'illeggibile'}, ['hr', 'rr', 'hrv']);
  assert.deepEqual(Object.keys(c), ['hr', 'rr', 'hrv']);
  await assert.rejects(() => load(sample(), ['eeg']), /Unknown Polar stream/);
});

test("l'ora ripetuta è rifiutata anche se i nomi dei file non seguono il tempo", async () => {
  const rows = (...times) => hr(...times.map(time => [ns('2026-10-25T' + time + 'Z'), 60, true]));
  const reject = files => assert.rejects(() => load({...sample(), ...files}, ['hr']), /not monotonic/);
  await reject({'000_hr.csv': rows('01:10:00'), '001_hr.csv': rows('00:30:00')});
  // Un frammento corto e sovrapposto non fa dimenticare l'istante più avanzato.
  await reject({'000_hr.csv': rows('00:00:00', '00:50:00'), '001_hr.csv': rows('00:05:00', '00:06:00'), '002_hr.csv': rows('01:07:00')});
});

test("l'ECG si divide oltre 50 ms di vuoto e un valore mancante è un errore", async () => {
  const c = await load({...sample(), '000_ecg.csv': ecg([at(0), 1, 1], [at(0.05), 2, 1], [at(0.101), 3, 1])}, ['ecg']);
  assert.deepEqual(c.ecg.segments.map(s => [...s.values]), [[1, 2], [3]]);
  await assert.rejects(() => load({...sample(), '000_hr.csv': hr([at(0), '', true])}, ['hr']), /Invalid Polar heart rate value/);
});

test('metadati incoerenti e fuso del dispositivo', async () => {
  const shifted = {time_shift_applied: true, time_shift_offset_ns: '0', time_shift_source_start_unix_ns: at(1), time_shift_target_start_unix_ns: at(1)};
  assert.throws(() => checkSession(JSON.parse(session(shifted))), /shift metadata/);
  assert.throws(() => checkSession(JSON.parse(session({end_unix_ns: at(0)}))), /Invalid recording interval/);
  const record = await prepare(filesOf(sample()), 'UTC');
  assert.deepEqual([record.info.zone, record.info.start], ['UTC', wall - 3600000]);
});

// Il cambio d'ora: a Roma il 29 marzo 2026 e il 25 ottobre 2026, sempre alle 01:00 UTC.
const around = day => ({...sample(), 'session.json': session({start_unix_ns: ns(day + 'T00:30:00Z'), end_unix_ns: ns(day + 'T01:20:00Z')}),
  '000_hr.csv': hr([ns(day + 'T00:30:00Z'), 60, true], [ns(day + 'T01:10:00Z'), 70, true])});
const hours = async (day, clock) => {
  const record = await prepare(filesOf(around(day)), 'Europe/Rome', clock);
  const {hr: read} = await channels({...record, zone: record.info.zone}, ['hr']);
  return read.segments.flatMap(s => [...s.times]).map(t => new Date(t).toISOString().slice(11, 16));
};

test('al cambio d\'ora l\'orologio del ventilatore è rimasto vecchio, era già nuovo o è cambiato', async () => {
  for (const [day, before, after, follow] of [['2026-03-29', ['01:30', '02:10'], ['02:30', '03:10'], ['01:30', '03:10']],
    ['2026-10-25', ['02:30', '03:10'], ['01:30', '02:10'], null]]) {
    assert.deepEqual(await hours(day, 'before'), before);
    assert.deepEqual(await hours(day, 'after'), after);
    if (follow) assert.deepEqual(await hours(day, 'follow'), follow);
    else await assert.rejects(() => hours(day, 'follow'), /not monotonic/);
  }
  const {info} = await prepare(filesOf(around('2026-10-25')), 'Europe/Rome');
  assert.deepEqual(info.change, {zone: 'Europe/Rome', at: Date.parse('2026-10-25T01:00:00Z'), before: '+02:00', after: '+01:00', choice: null});
  // Senza scelta si legge come sempre; gli orari mostrati sono quelli dell'orologio di prima, che non ripete ore.
  assert.deepEqual([info.zone, info.start - Date.UTC(2026, 9, 25, 2, 30)], ['Europe/Rome', 0]);
  await assert.rejects(() => hours('2026-10-25'), /not monotonic/);
});

test('il cambio d\'ora si chiede se cade nelle 12 ore prima o durante la registrazione', async () => {
  const change = async (start, zone = 'Europe/Rome') => (await prepare(filesOf({...sample(),
    'session.json': session({start_unix_ns: ns(start), end_unix_ns: ns(start, 600000000000n)})}), zone, 'before')).info.change ?? null;
  assert.equal((await change('2026-10-25T12:00:00Z')).before, '+02:00');
  assert.equal(await change('2026-10-25T14:00:00Z'), null);
  assert.equal(await change('2026-12-20T21:00:00Z'), null);
  assert.equal(await change('2026-10-25T01:00:00Z', 'UTC'), null);
});
