// SPDX-License-Identifier: GPL-3.0-or-later
// Scrive i dati di carico fuori dalla repository: node tools/generate.js <cartella> <notti>
'use strict';
const fs = require('node:fs');
const path = require('node:path');
const S = require('../tests/synthetic/signals.js');
const {writeEVE} = require('../tests/synthetic/edf.js');
const {writePolar} = require('../tests/synthetic/polar.js');
const {therapyFile, summaryFile, stamp, EVENTS} = require('../tests/synthetic/sample-night.js');

const root = path.resolve(__dirname, '..');
const POLAR_NIGHTS = 10;

// seconds: durata di ogni notte; le prove automatiche la accorciano.
function generate(dir, nights, {seconds = 28800} = {}) {
  const out = path.resolve(dir);
  if (!Number.isInteger(nights) || nights < 1) throw Error('Il numero di notti deve essere un intero positivo');
  if (out === root || out.startsWith(root + path.sep)) throw Error('La cartella è dentro la repository');
  if (fs.existsSync(out) && fs.readdirSync(out).length) throw Error('La cartella non è vuota');
  const write = (name, data) => {
    fs.mkdirSync(path.dirname(path.join(out, name)), {recursive: true});
    fs.writeFileSync(path.join(out, name), data);
  };
  const catalog = S.catalog(nights);
  catalog.forEach(({key, segments: [{start}]}, night) => {
    const folder = `pap/DATALOG/${key.replaceAll('-', '')}/${stamp(start)}`;
    for (const kind of ['BRP', 'PLD', 'SAD']) write(`${folder}_${kind}.edf`, therapyFile(kind, night, start, seconds));
    write(`${folder}_EVE.edf`, writeEVE({start, events: EVENTS.filter(e => e.onset < seconds)}));
    if (night < nights - POLAR_NIGHTS) return;
    const fragmentSeconds = Math.min(seconds, 3600);
    // Alle 22 di Roma in dicembre corrispondono le 21 UTC.
    for (const file of writePolar({night, start: start - 3600000, fragments: seconds / fragmentSeconds, fragmentSeconds, timeZone: 'Europe/Rome'}))
      write(`polar/${key}/${file.path}`, file.data);
  });
  const first = catalog[0].segments[0].start - 10 * 3600000;
  write('pap/STR.edf', summaryFile(first, catalog.map(() => seconds / 60)));
  // Binario solo di prova, per i carichi: il formato dei sensori è nell'ADR 0004 e il binario arriva con SG-24.
  const {key, segments: [{start}]} = catalog.at(-1);
  const emg = Int16Array.from({length: seconds * 1000}, (_, i) => S.sample(nights - 1, 'emg', i));
  write(`emg/${key}.i16`, Buffer.from(emg.buffer));
  write(`emg/${key}.json`, JSON.stringify({start_ms: start, rate_hz: 1000, type: 'int16le'}));
}

module.exports = {generate};

if (require.main === module) {
  const [dir, nights] = process.argv.slice(2);
  try {
    if (!dir) throw Error('Uso: node tools/generate.js <cartella> <notti>');
    generate(dir, Number(nights));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
