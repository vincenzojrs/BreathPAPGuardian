// SPDX-License-Identifier: GPL-3.0-or-later
const {test} = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const {spawnSync} = require('node:child_process');
const {writeManifest, sha256, csv} = require('./synthetic/sensor.js');
const {zip} = require('./synthetic/zip.js');

const ROOT = path.resolve(__dirname, '..');

// Il validatore del produttore, da riga di comando, su una cartella o uno ZIP.
function validate(t, files, asZip = false) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-sensor-'));
  t.after(() => fs.rmSync(dir, {recursive: true, force: true}));
  let target = dir;
  if (asZip) { target = path.join(dir, 'registrazione.zip'); fs.writeFileSync(target, zip(files)); }
  else for (const f of files) fs.writeFileSync(path.join(dir, f.path), f.data);
  const run = spawnSync('python3', [path.join(ROOT, 'tools/validate_sensor.py'), target], {encoding: 'utf8'});
  return {code: run.status, out: run.stdout};
}
const edit = change => writeManifest({change: m => { change(m); return m; }});
// Sostituisce la serie e ricalcola l'impronta, così l'unico difetto è quello voluto.
function withSeries(lines, rows) {
  const data = csv(lines), files = writeManifest({change: m => { m.channels[0].files[0] = {path: 'masseter.csv', sha256: sha256(data), rows}; return m; }});
  files[1].data = data;
  return files;
}

test('il validatore accetta una registrazione valida, in cartella e in ZIP', t => {
  for (const asZip of [false, true]) assert.deepEqual(validate(t, writeManifest(), asZip), {code: 0, out: 'valido\n'});
});

test('il validatore dice cosa non va, una riga per problema', t => {
  const cases = [
    [edit(m => { m.version = 2; }), /versione non supportata/],
    [edit(m => { m.format = 'altro'; }), /non è un manifest/],
    [edit(m => { delete m.time_zone; }), /time_zone/],
    [edit(m => { m.channels[0].files[0].sha256 = '0'.repeat(64); }), /impronta/],
    [edit(m => { m.channels[0].files[0].rows = 7; }), /attese 7 righe, trovate 6/],
    [edit(m => { m.channels[0].files[0].path = '../x.csv'; }), /percorso/],
    [edit(m => { m.channels[0].files[0].path = 'assente.csv'; }), /file mancante/],
    [edit(m => { m.channels[0].kind = 'regular'; }), /non ancora supportato/],
    [withSeries(['timestamp_unix_ns,value', '1766000000000.5,1'], 1), /riga 2: .*intero/],
    [withSeries(['timestamp_unix_ns,value', '2,1', '1,1'], 2), /riga 3: .*torna indietro/],
    [withSeries(['timestamp_unix_ns,value', '1,1,7'], 1), /riga 2: .*colonne/],
    [withSeries(['timestamp_unix_ns,value', '1,abc'], 1), /riga 2: .*numero/],
    [withSeries(['time,value', '1,1'], 1), /colonne/],
  ];
  for (const [files, pattern] of cases) {
    const {code, out} = validate(t, files);
    assert.equal(code, 1, String(pattern));
    assert.match(out, pattern);
  }
});
