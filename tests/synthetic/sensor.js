// SPDX-License-Identifier: GPL-3.0-or-later
// Sensori sintetici: il formato aperto con manifest (ADR 0004) e il CSV di un logger.
'use strict';
const {createHash} = require('node:crypto');

const sha256 = data => createHash('sha256').update(data).digest('hex');
const csv = lines => Buffer.from([...lines, ''].join('\n'));

// start è un istante UTC in millisecondi. Un campione ogni 10 ms: 100 Hz.
function writeManifest({start = Date.UTC(2026, 11, 10, 21), samples = 6, id = 'emg-sintetico', change = m => m} = {}) {
  const ns = ms => String(BigInt(start + ms) * 1000000n);
  const series = csv(['timestamp_unix_ns,value,quality', ...Array.from({length: samples}, (_, i) => `${ns(i * 10)},${1380 + i},1`)]);
  const events = csv(['start_unix_ns,end_unix_ns,type,value,quality,segment', `${ns(20)},,marcatore,1,1,1`]);
  const manifest = change({format: 'sleep-guardian-sensor', version: 1, id, source: {name: 'Logger sintetico', version: '1.0'},
    time_zone: 'Europe/Rome', applied_shift_ns: '0',
    channels: [{id: 'masseter', name: 'EMG massetere', unit: 'mV', kind: 'series', rate_hz: 100, valid_range: [0, 3100],
      files: [{path: 'masseter.csv', sha256: sha256(series), rows: samples}]}],
    events: {path: 'events.csv', sha256: sha256(events), rows: 1}});
  return [{path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest))}, {path: 'masseter.csv', data: series}, {path: 'events.csv', data: events}];
}

// Il CSV di un logger su microcontrollore: commenti, eventi intercalati, tempo dall'accensione.
// anchor: campione a cui si riferisce ora_mac, null per non scriverla. events: righe in più {after, text}.
function writeLogger({start = Date.UTC(2026, 11, 10, 21), samples = 8, anchor = 3, columns = ['mV'], value = i => [1380 + i],
  time = i => 6000 + i * 10, index = i => i, events = [], header = []} = {}) {
  const lines = ['# EMG massetere - logger sintetico', '# frequenza_hz,100', ...header, ['campione', 'tempo_ms', ...columns].join(',')];
  const extra = [...events];
  if (anchor !== null) extra.push({after: anchor, text: `# evento,ora_mac,${anchor},${start + anchor * 10}`});
  for (let i = 0; i < samples; i++) {
    lines.push([index(i), time(i), ...value(i)].join(','));
    for (const e of extra.filter(e => e.after === i)) lines.push(e.text);
  }
  return [{path: 'emg.csv', data: csv(lines)}];
}

// Canale regolare binario. pieces: tratti {at, count} in ms dall'inizio; value(i) sul campione i del canale.
const ARRAYS = {int16: Int16Array, uint16: Uint16Array, int32: Int32Array, float32: Float32Array, float64: Float64Array};
function writeRegular({start = Date.UTC(2026, 11, 10, 21), seconds = 2, rate = {num: 1000, den: 1}, dtype = 'int16',
  pieces = [{at: 0, count: Math.round(seconds * rate.num / rate.den)}], value = i => i % 1000, range, change = m => m} = {}) {
  let done = 0;
  const data = pieces.map(({count}) => {
    const samples = new ARRAYS[dtype](count);
    for (let i = 0; i < count; i++) samples[i] = value(done + i);
    done += count;
    return Buffer.from(samples.buffer);
  });
  const manifest = change({format: 'sleep-guardian-sensor', version: 1, id: 'emg-binario', source: {name: 'Logger binario', version: '1.0'},
    time_zone: 'Europe/Rome', channels: [{id: 'masseter', name: 'EMG massetere', unit: 'mV', kind: 'regular', dtype, rate,
      ...(range && {valid_range: range}),
      files: pieces.map(({at}, i) => ({path: `emg-${i}.bin`, sha256: sha256(data[i]), start_unix_ns: String(BigInt(start + at) * 1000000n), count: data[i].length / ARRAYS[dtype].BYTES_PER_ELEMENT}))}]});
  return [{path: 'manifest.json', data: Buffer.from(JSON.stringify(manifest))}, ...data.map((d, i) => ({path: `emg-${i}.bin`, data: d}))];
}

module.exports = {writeManifest, writeLogger, writeRegular, sha256, csv};
