// SPDX-License-Identifier: GPL-3.0-or-later
// EDF minimi nel formato ResMed che la v1 legge.
'use strict';

// Scala comune a passi di 0,01, da -300 a 300.
const SCALE = {pmin: -300, pmax: 300, dmin: -30000, dmax: 30000};

const text = (value, width) => String(value).padEnd(width, ' ').slice(0, width);
const two = n => String(n).padStart(2, '0');

function header(start, records, recordSeconds, signals) {
  const d = new Date(start);
  const main = [
    text(0, 8), text('', 80), text('', 80),
    text(`${two(d.getUTCDate())}.${two(d.getUTCMonth() + 1)}.${two(d.getUTCFullYear() % 100)}`, 8),
    text(`${two(d.getUTCHours())}.${two(d.getUTCMinutes())}.${two(d.getUTCSeconds())}`, 8),
    text(256 + 256 * signals.length, 8), text('', 44), text(records, 8), text(recordSeconds, 8), text(signals.length, 4),
  ];
  const columns = [[16, s => s.label], [80, () => ''], [8, s => s.unit], [8, s => s.pmin], [8, s => s.pmax],
    [8, s => s.dmin], [8, s => s.dmax], [80, () => ''], [8, s => s.samples], [32, () => '']];
  for (const [width, value] of columns) for (const signal of signals) main.push(text(value(signal), width));
  return Buffer.from(main.join(''), 'latin1');
}

// values: tutti i campioni del segnale; la durata deve essere un numero intero di record.
function writeEDF({start, recordSeconds, signals}) {
  const full = signals.map(s => ({...SCALE, ...s}));
  const records = full[0].values.length / full[0].samples;
  if (!Number.isInteger(records) || full.some(s => s.values.length !== records * s.samples))
    throw Error('I segnali non riempiono lo stesso numero di record');
  const data = new Int16Array(full.reduce((sum, s) => sum + s.values.length, 0));
  let at = 0;
  for (let r = 0; r < records; r++) for (const s of full) {
    const gain = (s.dmax - s.dmin) / (s.pmax - s.pmin);
    for (let i = 0; i < s.samples; i++) {
      const value = s.values[r * s.samples + i];
      if (value < s.pmin || value > s.pmax) throw Error(`Valore fuori scala in ${s.label}: ${value}`);
      data[at++] = Math.round(s.dmin + (value - s.pmin) * gain);
    }
  }
  return Buffer.concat([header(start, records, recordSeconds, full), Buffer.from(data.buffer)]);
}

function writeEVE({start, events}) {
  const tals = events.map(e => `+${e.onset}\x15${e.duration}\x14${e.text}\x14\0`).join('');
  const samples = Math.ceil(tals.length / 2);
  const data = Buffer.alloc(samples * 2);
  data.write(tals, 'latin1');
  const signal = {label: 'EDF Annotations', unit: '', pmin: -1, pmax: 1, dmin: -32768, dmax: 32767, samples};
  return Buffer.concat([header(start, 1, 0, [signal]), data]);
}

module.exports = {writeEDF, writeEVE};
