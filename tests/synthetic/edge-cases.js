// SPDX-License-Identifier: GPL-3.0-or-later
// Casi di confine delle notti, usati dai test e dal confronto con la v1. Ogni caso è [nome, dati, ordine di importazione].
'use strict';
const {writeEDF, writeEVE} = require('./edf.js');

const NOON = Date.UTC(2026, 11, 20, 12);
const NIGHT = Date.UTC(2026, 11, 20, 22);
// Un solo segnale di seconds secondi a partire da start, record di 10 s.
const signal = (start, seconds, rate = 25, label = 'Flow.40ms') => writeEDF({start, recordSeconds: 10,
  signals: [{label, unit: 'L/s', samples: rate * 10, values: new Float64Array(seconds * rate).fill(0.5)}]});

const eve = writeEVE({start: NIGHT, events: [{onset: 30, duration: 10, text: 'Hypopnea'}]});

const CASES = {
  noon: [['a_BRP.edf', signal(NOON - 30000, 60), 1]],
  slow: [['a_PLD.edf', signal(NOON - 3000, 60, 0.5, 'Press.2s'), 1]],
  events: [['a_EVE.edf', writeEVE({start: NOON - 30000,
    events: [{onset: 0, duration: 0, text: 'Recording starts'}, {onset: 30, duration: 10, text: 'Hypopnea'}]}), 1]],
  grown: [['a_BRP.edf', signal(NIGHT, 60), 1], ['a_BRP.edf', signal(NIGHT, 120), 2]],
  overlap: [['a_BRP.edf', signal(NIGHT, 60), 1], ['b_BRP.edf', signal(NIGHT + 30000, 60), 1]],
  str: [['STR.edf', writeEDF({start: NOON, recordSeconds: 86400,
    signals: [{label: 'Duration', unit: 'min', samples: 1, values: [-0.01, 100]}]}), 1]],
  pulse: [['a_SAD.edf', signal(NIGHT, 60, 1, 'Pulse.1s'), 1]],
  repeated: [['a_EVE.edf', eve, 1], ['b_EVE.edf', eve, 2]],
  contained: [['a_BRP.edf', signal(NIGHT, 60), 1], ['b_BRP.edf', signal(NIGHT + 10000, 20), 1]],
};

module.exports = {CASES};
