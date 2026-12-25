// SPDX-License-Identifier: GPL-3.0-or-later
// Avvia local/server.py davvero, su una porta libera. SG_PYTHON sceglie l'interprete.
'use strict';
const {spawn} = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const SCRIPT = path.resolve(__dirname, '../local/server.py');
const PYTHON = process.env.SG_PYTHON || 'python3';

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'sg-data-'));

// wrapper: codice Python che altera il comportamento prima di avviare il server.
function startServer({dir = tempDir(), args = ['--allow-unencrypted'], env = {}, wrapper} = {}) {
  const options = ['--port', '0', '--data-dir', dir, ...args];
  const command = wrapper
    ? ['-c', `import runpy,sys\n${wrapper}\nsys.argv=['server.py']+sys.argv[1:]\nrunpy.run_path(${JSON.stringify(SCRIPT)},run_name='__main__')`, ...options]
    : [SCRIPT, ...options];
  const child = spawn(PYTHON, command, {env: {...process.env, ...env}, stdio: ['ignore', 'pipe', 'pipe']});
  const exited = new Promise(resolve => child.once('exit', resolve));
  const stop = async signal => { child.kill(signal); await exited; };
  return new Promise((resolve, reject) => {
    let out = '', err = '';
    child.stderr.on('data', data => { err += data; });
    child.stdout.on('data', data => {
      out += data;
      const found = out.match(/http:\/\/localhost:(\d+)/);
      if (found) resolve({dir, port: Number(found[1]), origin: found[0], stop});
    });
    child.once('exit', code => reject(Object.assign(Error(`server uscito con ${code}: ${err}${out}`), {code, output: err + out})));
  });
}

module.exports = {startServer, tempDir};
