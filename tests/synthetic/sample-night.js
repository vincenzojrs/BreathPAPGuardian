// SPDX-License-Identifier: GPL-3.0-or-later
// La notte campione del piano: i risultati attesi stanno in tools/check-v1.js e nel piano di SG-05.
'use strict';
const S = require('./signals.js');
const {writeEDF, writeEVE} = require('./edf.js');
const {writePolar} = require('./polar.js');

const START = Date.UTC(2026, 11, 20, 22);
// Tratti: inizio (secondi dalle 22), durata e pressione.
const SEGMENTS = [
  {offset: 0, seconds: 3600, press: 6},
  {offset: 4500, seconds: 5400, press: 8},
  {offset: 10800, seconds: 1800, press: 10},
];
const EVENTS = [600, 1200, 5000, 11000].map(onset => ({onset, duration: 12, text: 'Obstructive apnea'}))
  .concat([900, 1800, 2700, 6000, 7000, 11500].map(onset => ({onset, duration: 15, text: 'Hypopnea'})));

const RECORD = 60;
const KINDS = {
  BRP: [['Flow.40ms', 'L/s', 25], ['Press.40ms', 'cmH2O', 25]],
  PLD: [['MaskPress.2s', 'cmH2O', 0.5], ['Press.2s', 'cmH2O', 0.5], ['EprPress.2s', 'cmH2O', 0.5], ['Leak.2s', 'L/s', 0.5],
    ['RespRate.2s', 'bpm', 0.5], ['TidVol.2s', 'L', 0.5], ['MinVent.2s', 'L/min', 0.5], ['Snore.2s', '', 0.5], ['FlowLim.2s', '', 0.5]],
  SAD: [['Pulse.1s', 'bpm', 1], ['SpO2.1s', '%', 1]],
};

const stamp = ms => new Date(ms).toISOString().replace(/[-:]/g, '').slice(0, 15).replace('T', '_');

// Un file BRP, PLD o SAD; override sostituisce un segnale con un valore fisso.
function therapyFile(kind, night, start, seconds, override = {}) {
  const signals = KINDS[kind].map(([label, unit, rate]) => ({
    label, unit, samples: rate * RECORD,
    values: label in override ? new Float64Array(seconds * rate).fill(override[label]) : S.window(night, label, 0, seconds * rate),
  }));
  return writeEDF({start, recordSeconds: RECORD, signals});
}

// STR: un record al giorno, da mezzogiorno; minutes sono i minuti di uso.
function summaryFile(start, minutes) {
  const fixed = [['Mode', '', 7], ['S.AV.EPAP', 'cmH2O', 6], ['S.AV.MinPS', 'cmH2O', 3], ['S.AV.MaxPS', 'cmH2O', 12]];
  const signals = [['Duration', 'min', minutes], ...fixed.map(([label, unit, value]) => [label, unit, minutes.map(() => value)])]
    // I minuti di una notte superano 300: scala propria, a passi di 0,1.
    .map(([label, unit, values]) => ({label, unit, pmin: -3000, pmax: 3000, samples: 1, values}));
  return writeEDF({start, recordSeconds: 86400, signals});
}

// missing: 'brp' toglie il secondo BRP, 'ecg' il quinto frammento ECG.
function sampleNight({missing} = {}) {
  const files = [];
  SEGMENTS.forEach(({offset, seconds, press}, i) => {
    const start = START + offset * 1000;
    for (const kind of Object.keys(KINDS)) {
      if (missing === 'brp' && kind === 'BRP' && i === 1) continue;
      files.push({path: `DATALOG/20261220/${stamp(start)}_${kind}.edf`,
        data: therapyFile(kind, 0, start, seconds, kind === 'PLD' ? {'Press.2s': press} : {})});
    }
  });
  files.push({path: `DATALOG/20261220/${stamp(START)}_EVE.edf`, data: writeEVE({start: START, events: EVENTS})});
  files.push({path: 'STR.edf', data: summaryFile(Date.UTC(2026, 11, 19, 12), [240, 180])});
  // 22:00 sull'orologio PAP a Roma in dicembre è le 21:00 UTC.
  for (const file of writePolar({night: 0, start: START - 3600000, fragments: 9, fragmentSeconds: 60, timeZone: 'Europe/Rome'}))
    if (!(missing === 'ecg' && file.path === '004_ecg.csv')) files.push({path: 'polar/2026-12-20/' + file.path, data: file.data});
  return files;
}

// Sessione di un minuto a cavallo del ritorno all'ora solare: la v1 la rifiuta.
const dstSession = () => writePolar({night: 0, start: Date.UTC(2026, 9, 25, 0, 59, 30), fragments: 1, fragmentSeconds: 60, timeZone: 'Europe/Rome'});

module.exports = {EVENTS, sampleNight, dstSession, therapyFile, summaryFile, stamp};
