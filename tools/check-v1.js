// SPDX-License-Identifier: GPL-3.0-or-later
// Confronta la v1 con i risultati attesi e il motore nuovo con la v1. Gira in CI; serve il commit della v1 nella cronologia.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {sampleNight, dstSession, summaryFile} = require('../tests/synthetic/sample-night.js');
const {CASES} = require('../tests/synthetic/edge-cases.js');
const {envelope} = require('../tests/synthetic/dreamstation2.js');
const {wave, varied} = require('../tests/synthetic/waves.js');
const engine = {...require('../engine/edf.js'), ...require('../engine/nights.js'), ...require('../engine/glasgow.js'), ...require('../engine/stats.js'), ...require('../engine/catalog.js'), ...require('../engine/window.js')};
const enginePhilips = require('../engine/philips.js');
const engineDS2 = require('../engine/dreamstation2.js');
const enginePolar = require('../engine/polar.js');
const {zip} = require('../tests/synthetic/zip.js');
const {extractV1} = require('./v1.js');
const {differences} = require('./compare.js');

const close = (actual, expected, what, within = 1e-9) => assert.ok(Math.abs(actual - expected) < within, `${what}: ${actual} invece di ${expected}`);

// Le differenze tra motore e v1 si stampano subito, al massimo 10 per caso: se un caso successivo si blocca, restano nel log.
function same(what, actual, expected) {
  const found = differences(actual, expected);
  if (found.length > 10) found.splice(10, Infinity, `altre ${found.length - 10} differenze`);
  // Il comparatore serve a dare il nome; l'ultima parola resta a deepStrictEqual.
  if (!found.length) try { assert.deepStrictEqual(actual, expected); } catch (error) { found.push(error.message); }
  if (!found.length) return;
  console.error(found.map(line => `${what}: diverge dalla v1: ${line}`).join('\n'));
  process.exitCode = 1;
}

async function main() {
  const dir = extractV1(['web']);
  try {
    const {readEDF, buildNights, stats, episodes, sample, removeNightFromParsed} = require(path.join(dir, 'web/core.js'));
    const read = options => buildNights(sampleNight(options).filter(f => f.path.endsWith('.edf')).map(f => {
      const name = path.basename(f.path), {buffer, byteOffset, byteLength} = new Uint8Array(f.data);
      return {name, path: f.path, imported: 1, parsed: readEDF(buffer.slice(byteOffset, byteOffset + byteLength), name)};
    })).nights;

    for (const [options, hours, what] of [[{}, 3, 'completa'], [{missing: 'brp'}, 1.5, 'senza il secondo BRP']]) {
      const nights = read(options);
      assert.deepEqual(nights.map(n => n.key), ['2026-12-19', '2026-12-20'], what);
      const [summaryOnly, night] = nights;
      assert.deepEqual(Object.keys(summaryOnly.channels), [], what);
      close(summaryOnly.usage, 4, what + ', uso da STR');
      close(night.usage, hours, what + ', uso');
      const press = stats(night.channels['Press.2s']);
      close(press.min, 6, 'pressione min');
      close(press.med, 8, 'pressione mediana');
      close(press.p95, 10, 'pressione p95');
      close(press.mean, 23 / 3, 'pressione media');
      const flow = stats(night.channels['Flow.40ms']);
      close(flow.min, -30, 'flusso min');
      close(flow.p995, 30, 'flusso p99,5 (la v1 non calcola il massimo)');
      close(flow.mean, 0, 'flusso medio');
      close(stats(night.channels['Leak.2s']).mean, 6, 'perdite');
      assert.ok(!night.channels['Pulse.1s'] && !night.channels['SpO2.1s'], 'SAD senza misure valide');
      assert.equal(night.events.filter(e => /apnea/i.test(e.text) && !/hypopnea/i.test(e.text)).length, 4);
      assert.equal(night.events.filter(e => /hypopnea/i.test(e.text)).length, 6);
    }
    // Statistiche ed episodi di ogni canale: ciascuno calcola sulle proprie notti.
    const measures = (lib, nights) => nights.map(({key, channels}) => ({key, channels: Object.fromEntries(Object.entries(channels).map(([label, ch]) =>
      [label, {all: lib.stats(ch), withoutZeros: lib.stats(ch, true), above0: lib.episodes(ch), above: lib.episodes(ch, 0.2)}]))}));
    const sameNights = (what, actual, expected) => {
      same(what, actual, expected);
      same(what + ', statistiche', measures(engine, actual.nights), measures({stats, episodes}, expected.nights));
    };
    // Il motore nuovo deve dare le stesse notti della v1, campione per campione.
    const buildWith = (reader, files) => reader.buildNights(files.map(([name, data, imported]) => {
      const {buffer} = new Uint8Array(data).slice();
      return {path: name, imported, parsed: reader.readEDF(buffer, path.basename(name))};
    }));
    const sampleFiles = options => sampleNight(options).filter(f => f.path.endsWith('.edf')).map(f => [f.path, f.data, 1]);
    for (const [what, files] of Object.entries({...CASES, completa: sampleFiles(), 'senza BRP': sampleFiles({missing: 'brp'})}))
      sameNights('ResMed, ' + what, buildWith(engine, files), buildWith({readEDF, buildNights}, files));
    // Il valore sotto il cursore: stesso campione della v1, anche ai bordi e nei vuoti.
    const [, full] = read({});
    const moments = Array.from({length: 2000}, (_, i) => full.origin - 5000 + i * (full.end - full.origin + 10000) / 1999);
    for (const [label, ch] of Object.entries(full.channels))
      same('cursore, ' + label, moments.map(t => engine.sampleAt(ch, t)), moments.map(t => sample(ch, t)).map(found => found && {time: found.t, value: found.v}));
    // Riepiloghi del catalogo, notte per notte, contro le statistiche della v1 sulle notti intere.
    const zeros = /^(RespRate|TidVol|MinVent)/;
    for (const [what, files] of Object.entries({...CASES, completa: sampleFiles()})) {
      const parsed = files.map(([name, data, imported]) =>
        ({path: name, imported, parsed: engine.readEDF(new Uint8Array(data).slice().buffer, path.basename(name))}));
      const keys = [...new Set(parsed.flatMap(f => engine.nightKeys(f.parsed)))].sort();
      const actual = keys.map(key => engine.buildNight(key, parsed)).filter(Boolean).map(night => engine.summarizeNight(night, parsed))
        .map(({key, usage, channels}) => ({key, usage, channels: Object.fromEntries(Object.entries(channels).map(([label, {unit, ...values}]) => [label, values]))}));
      const expected = buildWith({readEDF, buildNights}, files).nights.map(({key, usage, channels}) => ({key, usage, channels: Object.fromEntries(Object.entries(channels)
        .map(([label, ch]) => [label, {all: stats(ch), ...(zeros.test(label) && {withoutZeros: stats(ch, true)})}]))}));
      same('catalogo, ' + what, actual, expected);
    }
    // Sessione mai chiusa dal ventilatore: solo intestazione, stesso rifiuto.
    // Due forme: con le intestazioni dei segnali e con la sola intestazione principale.
    for (const length of [256 * 6, 256]) {
      const headerOnly = new Uint8Array(summaryFile(Date.UTC(2026, 11, 18, 12), [200])).slice(0, length);
      headerOnly.set(Buffer.from('-1'.padEnd(8)), 236);
      const failure = read => { try { read(headerOnly.slice().buffer, 'a_BRP.edf'); return 'letto'; } catch ({code, message}) { return {code, message}; } };
      assert.equal(failure(readEDF).code, 'EDF_NO_DATA');
      same(`ResMed, sola intestazione (${length} byte)`, failure(engine.readEDF), failure(readEDF));
    }
    // Glasgow: stesso risultato della v1, respiro per respiro.
    const Glasgow = require(path.join(dir, 'web/glasgow.js'));
    const flowOf = (values, unit = 'L/s') => ({unit, segments: [{start: Date.UTC(2026, 11, 20, 22), dt: 0.04, values}]});
    const sameGlasgow = (channel, what) => {
      const timed = analyze => { const from = performance.now(), result = analyze(channel); return [result, Math.round(performance.now() - from)]; };
      const [expected, v1ms] = timed(Glasgow.analyzeChannel), [actual, engineMs] = timed(engine.analyzeChannel);
      assert.equal(expected.status, 'ok', 'confronto vuoto: ' + what);
      same('Glasgow, ' + what, actual, expected);
      // Le colonne del grafico: tutto il flusso e due minuti.
      const {start} = channel.segments[0], end = expected.sessions.at(-1).end;
      for (const range of [[start, end, 1000], [start + 60000, start + 180000, 200]])
        same('Glasgow, colonne, ' + what, engine.heatBins(actual, ...range), Glasgow.heatBins(expected, ...range));
      return `${actual.inspirations} respiri, v1 ${v1ms} ms, motore ${engineMs} ms`;
    };
    for (const kind of [0, 1, 2]) {
      sameGlasgow(flowOf(wave(300, kind)), `onda ${kind}`);
      sameGlasgow(flowOf(wave(300, kind).map(v => v * 60), 'L/min'), `onda ${kind} in L/min`);
    }
    const mixed = Glasgow.analyzeChannel(flowOf(varied(3600)));
    assert.ok(Object.values(mixed.components).every(v => v > 0 && v < 1), 'il segnale vario deve toccare tutte le componenti');
    sameGlasgow(flowOf(varied(3600)), 'respiri vari');
    const broken = flowOf(wave(600, 1));
    broken.segments[0].values.fill(NaN, 2500, 2600).fill(Infinity, 5000, 5001);
    broken.segments.push({start: broken.segments[0].start + 900000, dt: 0.04, values: wave(120, 2)}, {start: broken.segments[0].start + 1200000, dt: 0.2, values: wave(60)});
    sameGlasgow(broken, 'NaN, buchi e tratto non a 25 Hz');
    for (const [options, what] of [[{}, 'notte campione'], [{missing: 'brp'}, 'notte senza BRP']])
      sameGlasgow(read(options)[1].channels['Flow.40ms'], what);
    // Il flusso Philips a 5 Hz non dà Glasgow, né qui né nella v1.
    const slow = {unit: 'L/s', segments: [{start: 0, dt: 0.2, values: wave(60)}]};
    assert.equal(Glasgow.analyzeChannel(slow).status, 'unavailable');
    same('Glasgow, flusso a 5 Hz', engine.analyzeChannel(slow), Glasgow.analyzeChannel(slow));
    console.log('Glasgow, notte di 8 ore: ' + sameGlasgow(flowOf(varied(28800)), 'notte di 8 ore'));
    // Segnale vario con buchi: percentili su valori non ripetuti.
    const rough = [{key: 'vario', channels: {Flow: broken}}];
    same('statistiche, segnale vario', measures(engine, rough), measures({stats, episodes}, rough));
    // Medie mobili su cinque anni con date e valori mancanti, sequenza fissa.
    let seed = 1;
    const random = () => (seed = seed * 48271 % 2147483647) / 2147483647;
    const trend = [];
    for (let day = 0; trend.length < 1825; day++) {
      if (random() < 0.1) continue;
      trend.push({key: new Date(Date.UTC(2021, 0, 1 + day)).toISOString().slice(0, 10), value: random() < 0.1 ? null : random() * 9});
    }
    for (const days of [1, 3, 7, 14, 30])
      same(`media mobile di ${days} giorni`, engine.movingMean(trend, 'value', days), Glasgow.movingMean(trend, 'value', days));
    // Cancellare la notte di mezzo di uno STR di tre giorni lascia i due record derivati.
    const str = summaryFile(Date.UTC(2026, 11, 18, 12), [200, 240, 180]);
    const removed = removeNightFromParsed(readEDF(new Uint8Array(str).slice().buffer, 'STR.edf'), '2026-12-19');
    assert.equal(removed.parts.length, 2, 'record derivati');
    assert.deepEqual(buildNights(removed.parts.map(parsed => ({imported: 1, parsed}))).nights.map(n => n.key), ['2026-12-18', '2026-12-20']);

    const Polar = require(path.join(dir, 'web/polar.js'));
    const load = async files => {
      const record = await Polar.prepare(files.map(f => new File([f.data], path.basename(f.path))), null);
      return Polar.channels({...record, zone: record.info.zone});
    };
    const polarOf = options => sampleNight(options).filter(f => f.path.startsWith('polar/'));
    const whole = await load(polarOf());
    const hr = whole.hr.segments.flatMap(s => [...s.values]);
    close(hr.reduce((a, b) => a + b, 0) / hr.length, 60, 'FC media');
    assert.equal(whole.ecg.segments.length, 9);
    const gaps = (await load(polarOf({missing: 'ecg'}))).ecg.segments;
    assert.equal(gaps.length, 8);
    close((gaps[4].times[0] - gaps[3].times.at(-1) - 1000 / 130) / 1000, 60, 'vuoto ECG (s)', 1e-4);
    await assert.rejects(() => load(dstSession()), /not monotonic/);
    // Il motore nuovo deve leggere PolarPAP come la v1, da cartella e da ZIP.
    const {zipEntries} = require(path.join(dir, 'web/import-files.js'));
    const asFiles = files => files.map(f => new File([f.data], path.basename(f.path)));
    const newChannels = async record => enginePolar.channels({...record, zone: record.info.zone});
    const sameAsV1 = async (files, what) => {
      const expected = await Polar.prepare(files, zipEntries), actual = await enginePolar.prepare(files);
      same('Polar, ' + what, {session: actual.session, info: actual.info}, {session: expected.session, info: expected.info});
      same('Polar, ' + what, await newChannels(actual), await Polar.channels({...expected, zone: expected.info.zone}));
    };
    await sameAsV1(asFiles(polarOf()), 'completa');
    await sameAsV1(asFiles(polarOf({missing: 'ecg'})), 'senza ECG');
    await sameAsV1([new File([zip(polarOf())], 'sessione.zip')], 'ZIP');
    await assert.rejects(async () => newChannels(await enginePolar.prepare(asFiles(dstSession()))), /not monotonic/);
    // Differenze volute dalla v1 (piano di SG-08). 1: FC senza contatto, qualità 0 invece di 1.
    const hrFile = (name, ...rows) => ({path: name, data: ['timestamp_unix_ns,hr_bpm,sensor_contact', ...rows, ''].join('\n')});
    const withHr = (...hrFiles) => asFiles([...polarOf().filter(f => !f.path.endsWith('_hr.csv')), ...hrFiles]);
    const stamp = iso => String(BigInt(Date.parse(iso)) * 1000000n);
    const loose = withHr(hrFile('000_hr.csv', stamp('2026-12-20T21:00:00Z') + ',0,false'));
    const oldQuality = await Polar.channels({...await Polar.prepare(loose, null), zone: 'Europe/Rome'}, ['hr']);
    const newQuality = await enginePolar.channels({...await enginePolar.prepare(loose), zone: 'Europe/Rome'}, ['hr']);
    assert.deepEqual([...oldQuality.hr.segments[0].quality], [1], 'contatto nella v1');
    assert.deepEqual([...newQuality.hr.segments[0].quality], [0], 'contatto nel motore nuovo');
    // 2: ora ripetuta tra due file, accettata dalla v1 e rifiutata qui.
    const repeated = withHr(hrFile('000_hr.csv', stamp('2026-10-25T00:30:00Z') + ',60,true'), hrFile('001_hr.csv', stamp('2026-10-25T01:10:00Z') + ',70,true'));
    await Polar.channels({...await Polar.prepare(repeated, null), zone: 'Europe/Rome'}, ['hr']);
    await assert.rejects(async () => enginePolar.channels({...await enginePolar.prepare(repeated), zone: 'Europe/Rome'}, ['hr']), /not monotonic/);
    // Due sessioni Philips a un'ora di distanza, eventi solo per la prima: copertura parziale.
    const {chunk, summary, eventFile, start, props} = require('../tests/synthetic/philips.js');
    const Philips = require(path.join(dir, 'web/philips.js'));
    const DS2 = require(path.join(dir, 'web/dreamstation2.js'));
    const parts = [[summary({on: 0, use: 120}), '001'], [eventFile(), '002'], [summary({start: start + 3600, id: 43, on: 0, use: 120}), '001']];
    const [philips] = buildNights(parts.map(([bytes, ext]) => ({imported: 0, parsed: Philips.parse(bytes, '0000002A.' + ext)}))).nights;
    assert.equal(philips.eventsComplete, false, 'copertura Philips parziale');
    close(philips.eventCoverageSeconds, 120, 'secondi Philips coperti');
    // Parità Philips DS1 e DS2 tra motore nuovo e v1.
    same('Philips, proprietà', enginePhilips.properties(props), Philips.properties(props));
    const noon = Date.UTC(2024, 0, 2, 12) / 1000, noonMs = noon * 1000;
    const philipsCases = {
      completa: [[summary({on: 0, use: 120}), '001'], [summary({on: 0, use: 120}), '001'], [eventFile(), '002'], [eventFile(), '002'], [chunk(5), '005']],
      parziale: parts,
      soloFlusso: [[chunk(5), '005'], [eventFile(), '002']],
      mezzogiorno: [[summary({start: noon - 60, on: 0, use: 120}), '001'], [chunk(5, [], {start: noon - 1}), '005']],
    };
    const buildPhilips = (reader, nightsFn, list) => nightsFn(list.map(([bytes, ext]) => ({imported: 0, parsed: reader.parse(bytes, '0000002A.' + ext)})));
    for (const [what, list] of Object.entries(philipsCases)) {
      const actual = buildPhilips(enginePhilips, engine.buildNights, list), expected = buildPhilips(Philips, buildNights, list);
      sameNights('Philips, ' + what, actual, expected);
      // Il valore sotto il cursore, anche ai bordi degli intervalli.
      for (const [n, night] of expected.nights.entries()) for (const [label, ch] of Object.entries(night.channels)) {
        const {start: from} = ch.segments[0], times = Array.from({length: 600}, (_, i) => from - 5000 + i * 250);
        same(`cursore Philips, ${what}, ${label}`, times.map(t => engine.sampleAt(actual.nights[n].channels[label], t)), times.map(t => sample(ch, t)).map(found => found && {time: found.t, value: found.v}));
      }
    }
    const stepCases = [
      {start: noonMs - 30000, duration: 120, vendor: 'Philips', events: [],
        signals: [{label: 'PRS1.TotalLeak', unit: 'L/min', step: true, start: noonMs - 30000, dt: 120, values: Float64Array.of(20)}]},
      {start: noonMs - 90000, duration: 120, vendor: 'Philips', events: [],
        signals: [{label: 'PRS1.TotalLeak', unit: 'L/min', step: true, start: noonMs - 90000, dt: 60, values: Float64Array.of(10, 20)}]},
    ];
    for (const parsed of stepCases)
      sameNights(`Philips, step di ${parsed.signals[0].dt} s`, engine.buildNights([{imported: 0, parsed}]), buildNights([{imported: 0, parsed}]));
    const ds2Props = props.replace('500X150', '520X150C');
    const ds2Inputs = [
      ['PROP.BIN', envelope(ds2Props, 1)],
      ['0000002A.B01', envelope(summary({on: 0, use: 120}), 2)],
      ['0000002A.B02', envelope(eventFile(), 2)],
      ['0000002A.B05', envelope(chunk(5), 2)],
    ];
    const buildDS2 = async (decMod, pMod, nightsFn) => {
      const dec = decMod.createDecoder(), records = [];
      for (const [name, bytes] of ds2Inputs) {
        const plain = await dec.decrypt(bytes);
        if (name === 'PROP.BIN') records.push({tags: pMod.properties(new TextDecoder().decode(plain)).tags, imported: 0});
        else records.push({parsed: pMod.parse(plain, name), imported: 0});
      }
      return nightsFn(records);
    };
    sameNights('DreamStation 2', await buildDS2(engineDS2, enginePhilips, engine.buildNights), await buildDS2(DS2, Philips, buildNights));
    if (!process.exitCode) console.log('v1: risultati attesi confermati');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error.stack); process.exitCode = 1; });
