// SPDX-License-Identifier: GPL-3.0-or-later
// Una scheda Philips sintetica: sessione 42 di due minuti dalle 22 del 1 gennaio 2024, pressione 8 poi 10, perdite 20 poi 40.
'use strict';
const {chunk, summary, props, start, le} = require('./philips.js');
const {envelope} = require('./dreamstation2.js');

const DEVICE = 'P-SERIES/SYNTHETIC-DEVICE/';
const events = (opts = {}) => chunk(2, [[1, [0, 0, 80]], [6, [30, 0, 7]], [1, [30, 0, 100]], [17, [0, 0, 20, 1, 75]], [20, [30, 0, 3]], [15, [20, 0, 4, 0, 2]], [17, [10, 0, 40, 3, 95]]], opts);
// Flusso a 5 Hz: un secondo a 20 e uno a -20 L/min.
const flow = (seconds = 120, opts = {}) => chunk(5, [], {...opts, samples: Array.from({length: seconds * 5}, (_, i) => Math.floor(i / 5) % 2 ? 236 : 20)});

// more: altri file [nome, estensione, byte]. ds2: gli stessi file nella busta cifrata.
function philipsCard({ds2 = false, serial = 'SYNTHETIC-DEVICE', more = [], without = []} = {}) {
  const text = props.replace('SYNTHETIC-DEVICE', serial), files = [['0000002A', '001', summary({on: 0, use: 120})], ['0000002A', '002', events()], ['0000002A', '005', flow()], ...more];
  const wrap = data => ds2 ? envelope(data) : Buffer.from(data);
  return [{path: DEVICE + (ds2 ? 'PROP.BIN' : 'PROP.TXT'), data: wrap(ds2 ? text.replace('500X150', '520X150C') : text)},
    ...files.filter(([, ext]) => !without.includes(ext)).map(([name, ext, data]) => ({path: `${DEVICE}P0/${name}.${ds2 ? 'B' + ext.slice(1) : ext}`, data: wrap(data)}))];
}
// Una seconda sessione un'ora dopo, con altre impostazioni.
const later = {start: start + 3600, id: 43};
const laterSummary = chunk(1, [[0, [1]], [1, [0, 1, 2, 13, 2, 60, 140]], [3, [0, 0, 0, 0]], [4, le(120)], [2, [...le(5), 0, 0, 0, 0, 0, 0, 0]]], later);

module.exports = {philipsCard, events, flow, later, laterSummary, DEVICE};
