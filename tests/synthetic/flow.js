// SPDX-License-Identifier: GPL-3.0-or-later
// BRP con respiri veri (le onde dei test Glasgow) e il risultato atteso dal motore, già confrontato con la v1.
'use strict';
const {stamp} = require('./sample-night.js');
const {writeEDF} = require('./edf.js');
const {wave} = require('./waves.js');
const {readEDF} = require('../../engine/edf.js');
const {buildNights} = require('../../engine/nights.js');
const {analyzeChannel} = require('../../engine/glasgow.js');

const START = Date.UTC(2026, 11, 20, 22);

// La sera di dicembre 2026 indicata. part: un secondo file della stessa notte, un'ora dopo.
function brp(day, kind = 0, part = 0) {
  const start = START + (day - 20) * 86400000 + part * 3600000;
  const data = writeEDF({start, recordSeconds: 60, signals: [{label: 'Flow.40ms', unit: 'L/s', samples: 1500, values: wave(300, kind)}]});
  return {path: `DATALOG/${stamp(start).slice(0, 8)}/${stamp(start)}_BRP.edf`, data};
}

// La riga che l'archivio deve salvare per la notte fatta da questi file.
function expected(...files) {
  const [night] = buildNights(files.map((f, i) => ({path: f.path, imported: i,
    parsed: readEDF(Uint8Array.from(f.data).buffer, f.path.split('/').at(-1))}))).nights;
  const {sessions, ...summary} = analyzeChannel(night.channels['Flow.40ms']);
  return {key: night.key, ...summary};
}

module.exports = {brp, expected};
