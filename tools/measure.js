// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';

// data: pixel RGBA. Un canvas perso o troppo largo torna tutto dello stesso colore.
function isDrawn(data) {
  for (let i = 4; i < data.length; i++) if (data[i] !== data[i % 4]) return true;
  return false;
}

const percentile = (values, p) => [...values].sort((a, b) => a - b)[Math.max(0, Math.ceil(p * values.length) - 1)];

// Un grafico resta segnato vuoto se lo è stato in almeno una ripetizione.
function mergeCharts(seen, now) {
  const all = new Map(seen.map(c => [c.grafico, c]));
  for (const c of now) {
    const old = all.get(c.grafico);
    all.set(c.grafico, old ? {...c, inizio: old.inizio && c.inizio, fine: old.fine && c.fine} : c);
  }
  return [...all.values()];
}

module.exports = {isDrawn, percentile, mergeCharts};
