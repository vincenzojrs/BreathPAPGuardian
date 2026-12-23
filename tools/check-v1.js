// SPDX-License-Identifier: GPL-3.0-or-later
// Legge la notte campione con la v1 e confronta i risultati attesi. Solo in locale: serve il ramo legacy/portable.
'use strict';
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const {sampleNight} = require('../tests/synthetic/sample-night.js');
const {extractV1} = require('./v1.js');

const close = (actual, expected, what) => assert.ok(Math.abs(actual - expected) < 1e-9, `${what}: ${actual} invece di ${expected}`);

async function main() {
  const dir = extractV1(['web']);
  try {
    const {readEDF, buildNights, stats} = require(path.join(dir, 'web/core.js'));
    const read = options => buildNights(sampleNight(options).map(f => {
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
    console.log('v1: risultati attesi confermati');
  } finally {
    fs.rmSync(dir, {recursive: true, force: true});
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
