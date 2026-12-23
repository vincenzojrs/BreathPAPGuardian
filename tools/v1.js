// SPDX-License-Identifier: GPL-3.0-or-later
// Copia usa e getta della v1, senza modificarla.
'use strict';
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const REF = 'origin/legacy/portable';
const root = path.resolve(__dirname, '..');

function extractV1(paths = []) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'sg-v1-'));
  const tar = execFileSync('git', ['archive', REF, ...paths], {cwd: root, maxBuffer: 1 << 28});
  execFileSync('tar', ['-x', '-C', dir], {input: tar});
  return dir;
}

const revision = () => execFileSync('git', ['rev-parse', '--short', REF], {cwd: root, encoding: 'utf8'}).trim();

module.exports = {extractV1, revision};
