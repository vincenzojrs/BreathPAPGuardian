// SPDX-License-Identifier: GPL-3.0-or-later
// Test del lettore Philips DreamStation 1 (PRS1 F0V6), portati da tests/philips.test.js della v1.
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const P = require('../engine/philips.js');
const {buildNights, coverageSeconds} = require('../engine/nights.js');
const {chunk, summary, eventFile, start, le, props} = require('./synthetic/philips.js');

const parse = (bytes, ext) => P.parse(bytes, '0000002A.' + ext);
const record = parsed => ({parsed, imported: 0});

function twoChannelWaveform(flowBlocks, pressBlocks, opts = {}) {
  const blocks = flowBlocks.length;
  const data = Buffer.concat(flowBlocks.map((f, i) => Buffer.from([...f, ...pressBlocks[i]])));
  const header = Buffer.alloc(29);
  header[0] = 3;
  header.writeUInt16LE(header.length + data.length + 4, 1);
  header[3] = 1;
  header[5] = 6;
  header[6] = 5;
  header.writeUInt32LE(opts.id ?? 42, 7);
  header.writeUInt32LE(opts.start ?? start, 11);
  header.writeUInt16LE(blocks, 15);
  header[17] = 1;
  header[18] = 2;
  header[19] = 0; header.writeUInt16LE(flowBlocks[0].length, 20); header[22] = 8;
  header[23] = 1; header.writeUInt16LE(pressBlocks[0].length, 24); header[26] = 8;
  header[27] = 0;
  header[28] = header.subarray(0, -1).reduce((a, b) => (a + b) & 255, 0);
  const tail = Buffer.alloc(4);
  tail.writeUInt32LE(P.crc32wchar(data));
  return Buffer.concat([header, data, tail]);
}

test('properties normalizza chiavi corte e lunghe e rifiuta dispositivi non supportati o senza identità', () => {
  assert.equal(P.properties(props).model, '500X150');
  assert.equal(P.properties(props).tags.SRN, 'SYNTHETIC-DEVICE');
  assert.equal(P.properties(props.replace('FV=6', 'FamilyVersion=6')).familyVersion, 6);
  assert.equal(P.properties(props.replace('F=0', 'Family=xPAP')).family, 0);
  assert.throws(() => P.properties(props.replace('FV=6', 'FV=3')), /Unsupported/);
  assert.throws(() => P.properties(props.replace('SN=SYNTHETIC-DEVICE', 'SN=')), /identity/);
});

test('summary decodifica le impostazioni CPAP e usa il tempo mask-on invece della durata totale', () => {
  const p = parse(summary(), '001'), s = p.sessions[0];
  assert.equal(s.id, 42);
  assert.equal(s.settings.Mode, 'CPAP');
  assert.equal(s.settings.Pressure, 9);
  assert.equal(s.settings.FlexMode, 'C-Flex+');
  assert.equal(s.settings.RampMinutes, 20);
  assert.deepEqual(s.intervals, [[(start + 10) * 1000, (start + 130) * 1000]]);
  assert.equal(p.duration, 135);
});

test('events usa il ritardo di notifica come scarto, senza inventare durate di apnea; gli span conservano durata', () => {
  const p = parse(eventFile(), '002');
  assert.deepEqual(
    p.events.map(e => [e.text, (e.time - start * 1000) / 1000, e.duration]),
    [['Obstructive apnea', 23, 0], ['Clear airway apnea', 45, 0], ['Hypopnea', 57, 0], ['Periodic breathing', 70, 8]]
  );
  assert.deepEqual(p.eventCoverage, [[start * 1000, (start + 120) * 1000]]);
  assert.equal(p.signals.find(s => s.label === 'PRS1.TotalLeak').values[0], 25);
  assert.equal(p.signals.find(s => s.label === 'PRS1.FlexPressure').values[0], 8);
  assert.equal(p.signals.find(s => s.label === 'PRS1.TotalLeak').unit, 'L/min');
  assert.equal(p.signals.find(s => s.label === 'PRS1.FlexPressure').unit, 'cmH2O');
  assert(!p.signals.some(s => s.label === 'Leak.2s' || s.label === 'FlowLim.2s'));
});

test('events BiLevel emette EPAP, IPAP e AveragePressure in cmH2O', () => {
  const bilevel = chunk(2, [[2, [0, 0, 60, 120]], [17, [60, 0, 15, 1, 95]]]);
  const p = parse(bilevel, '002');
  assert.equal(p.signals.find(s => s.label === 'PRS1.EPAP').values[0], 6);
  assert.equal(p.signals.find(s => s.label === 'PRS1.IPAP').values[0], 12);
  assert.equal(p.signals.find(s => s.label === 'PRS1.AveragePressure').values[0], 9.5);
  assert(!p.signals.some(s => s.label === 'PRS1.FlexPressure'));
});

test('waveform è flusso firmato a 5 Hz in L/min; blocchi contigui si fondono e i buchi restano', () => {
  const a = chunk(5), b = chunk(5, [], {start: start + 2}), c = chunk(5, [], {start: start + 10});
  const p = parse(Buffer.concat([a, b, c]), '005');
  assert.equal(p.signals.length, 2);
  assert.equal(p.signals[0].dt, 0.2);
  assert.equal(p.signals[0].unit, 'L/min');
  assert(p.signals[0].values instanceof Int8Array);
  assert.equal(p.signals[0].values.length, 20);
  assert.deepEqual(Array.from(p.signals[0].values.slice(0, 5)), [-128, -1, 0, 1, 127]);
});

test('waveform a due canali mantiene Flow in Int8Array e MaskPressure in Float64Array', () => {
  const bytes = twoChannelWaveform([[-10, 0, 10, 20, -20], [5, -5, 15, -15, 0]], [[85], [90]]);
  const p = parse(bytes, '005');
  const flow = p.signals.find(s => s.label === 'PRS1.Flow');
  const press = p.signals.find(s => s.label === 'PRS1.MaskPressure');
  assert(flow.values instanceof Int8Array);
  assert.deepEqual(Array.from(flow.values), [-10, 0, 10, 20, -20, 5, -5, 15, -15, 0]);
  assert(press.values instanceof Float64Array);
  assert.equal(press.unit, 'cmH2O');
  assert.deepEqual(Array.from(press.values), [8.5, 9]);
});

test('checksum, lunghezze, record sconosciuti, file vuoti e mask-on/off anomali falliscono esplicitamente', () => {
  const original = eventFile();
  for (const [offset, message] of [[7, /checksum/], [original.length - 5, /CRC/]]) {
    const b = Buffer.from(original);
    b[offset] ^= 1;
    assert.throws(() => parse(b, '002'), message);
  }
  assert.throws(() => parse(original.subarray(0, -1), '002'), /truncated/);
  assert.throws(() => parse(Buffer.alloc(0), '002'), /Empty/);
  assert.throws(() => parse(chunk(2, [[0x30, [0, 0, 0]]]), '002'), /Unsupported Philips event/);
  assert.throws(() => parse(original, '001'), /mismatch/);
  assert.throws(() => parse(chunk(2, [[6, [0, 0]]]), '002'), /Invalid Philips record/);
  assert.throws(() => parse(chunk(1, [[3, [...le(10), 0, 0]]]), '001'), /Incomplete Philips mask-on/);
  assert.throws(() => parse(chunk(1, [[4, le(10)]]), '001'), /mask-off without mask-on/);
  assert.throws(() => parse(chunk(1, [[3, [...le(10), 0, 0]], [3, [...le(20), 0, 0]]]), '001'), /Repeated Philips mask-on/);
});

test('helper di filtro file riconoscono estensioni Philips e ignorano metadati macOS', () => {
  for (const name of ['a.001', 'a.002', 'a.005', 'a.B01', 'a.B02', 'a.B05']) assert.equal(P.isData(name), true, name);
  for (const name of ['a.003', 'a.004', 'a.edf', 'LOG.SEQ']) assert.equal(P.isData(name), false, name);
  assert.equal(P.isProperties('P-SERIES/DEV/PROP.TXT'), true);
  assert.equal(P.isProperties('P-SERIES/DEV/PROP.BIN'), true);
  assert.equal(P.isProperties('Identification.tgt'), false);
  assert.equal(P.ignored('__MACOSX/P-SERIES/._0000002A.001'), true);
  assert.equal(P.ignored('P-SERIES/.DS_Store'), true);
  assert.equal(P.ignored('P-SERIES/P0/0000002A.001'), false);
});

test('una notte con solo riepilogo .001 mostra uso e impostazioni ma non dichiara eventi completi', () => {
  const n = buildNights([record(parse(summary(), '001'))]).nights[0];
  assert.equal(n.usage, 120 / 3600);
  assert.equal(n.eventsComplete, false);
  assert.equal(Object.keys(n.channels).length, 0);
  assert.deepEqual(n.summary, {SessionCount: 1, MaskOnMinutes: 2});
});

test('copertura e uso uniscono duplicati P0/P1 e segnalano copertura parziale senza AHI zero', () => {
  const s = parse(summary({on: 0, use: 120}), '001'), e = parse(eventFile(), '002');
  let n = buildNights([record(s), record(s), record(e), record(e)]).nights[0];
  assert.equal(n.usage, 120 / 3600);
  assert.equal(n.eventsComplete, true);
  assert.equal(n.events.length, 4);
  assert.equal(n.sessionSettings.length, 1);
  assert.equal(n.channels['PRS1.TotalLeak'].segments.length, 1);

  n = buildNights([record(s), record(e), record(parse(summary({start: start + 3600, id: 43, on: 0, use: 120}), '001'))]).nights[0];
  assert.equal(n.eventsComplete, false);
  assert.equal(n.eventCoverageSeconds, 120);
  assert.equal(coverageSeconds([[0, 120000], [3600000, 3720000]], [[0, 120000]]), 120);
});

test('notte solo waveform (.005 + .002) e sessione con uso zero non dichiarano AHI completo', () => {
  const flowOnly = buildNights([record(parse(chunk(5), '005')), record(parse(eventFile(), '002'))]).nights[0];
  assert.equal(flowOnly.eventsComplete, false);
  assert.ok(flowOnly.channels['PRS1.Flow']);

  const zeroUse = buildNights([record(parse(chunk(1, [[0, [1]], [2, [...le(5), 0, 0, 0, 0, 0, 0, 0]]]), '001'))]).nights[0];
  assert.equal(zeroUse.usage, 0);
  assert.equal(zeroUse.eventsComplete, false);
});

test('un file .005 contenuto in un altro non lascia segmenti vuoti o campioni duplicati', () => {
  const wide = parse(Buffer.concat([chunk(5), chunk(5, [], {start: start + 2})]), '005');
  const inner = parse(chunk(5, [], {start: start + 1}), '005');
  const n = buildNights([record(wide), record(inner)]).nights[0];
  assert.equal(n.channels['PRS1.Flow'].segments.length, 1);
  assert.equal(n.channels['PRS1.Flow'].segments[0].values.length, 20);
});

test('taglio a mezzogiorno preserva uso, Int8Array sul flusso e durate step singole e multi-campione', () => {
  const noon = Date.UTC(2024, 0, 2, 12) / 1000;
  const s = parse(summary({start: noon - 60, on: 0, use: 120}), '001');
  const sumNights = buildNights([record(s)]).nights;
  assert.deepEqual(sumNights.map(n => [n.key, n.usage]), [['2024-01-01', 1 / 60], ['2024-01-02', 1 / 60]]);

  const wave = parse(chunk(5, [], {start: noon - 1}), '005');
  const waveNights = buildNights([record(wave)]).nights;
  assert.deepEqual(waveNights.map(n => n.key), ['2024-01-01', '2024-01-02']);
  for (const n of waveNights) {
    assert(n.channels['PRS1.Flow'].segments[0].values instanceof Int8Array);
    assert.equal(n.channels['PRS1.Flow'].segments[0].values.length, 5);
  }

  const noonMs = noon * 1000;
  const singleStep = {
    start: noonMs - 30000, duration: 120, vendor: 'Philips', events: [],
    signals: [{label: 'PRS1.TotalLeak', unit: 'L/min', step: true, start: noonMs - 30000, dt: 120, values: Float64Array.of(20)}],
  };
  assert.deepEqual(
    buildNights([record(singleStep)]).nights.map(n => n.channels['PRS1.TotalLeak'].segments[0].dt),
    [30, 90]
  );

  const multiStep = {
    start: noonMs - 90000, duration: 120, vendor: 'Philips', events: [],
    signals: [{label: 'PRS1.TotalLeak', unit: 'L/min', step: true, start: noonMs - 90000, dt: 60, values: Float64Array.of(10, 20)}],
  };
  const multiNights = buildNights([record(multiStep)]).nights;
  assert.deepEqual(
    multiNights.map(n => n.channels['PRS1.TotalLeak'].segments.map(seg => [seg.dt, Array.from(seg.values)])),
    [[[60, [10]], [30, [20]]], [[30, [20]]]]
  );
});
