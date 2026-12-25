const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const fs = require('node:fs');
const path = require('node:path');

const root = path.resolve(__dirname, '..');

test('nessun file sanitario o locale è tracciato', () => {
  // .gitignore è l'unico elenco dei file vietati: qui vale anche per "git add -f".
  const tracked = execFileSync('git', ['-c', 'core.ignorecase=true', 'ls-files', '-ci', '--exclude-from=.gitignore'], {cwd: root, encoding: 'utf8'});
  assert.equal(tracked, '');
});

test('la pagina iniziale è quella di Sleep Guardian', () => {
  assert.match(fs.readFileSync(path.join(root, 'app/index.html'), 'utf8'), /<title>Sleep Guardian<\/title>/);
});

test('i formati sanitari della v1 sono vietati', () => {
  const names = ['polar_ecg.csv', 'working.sqlite', 'working.sqlite-wal', 'bpg-backup-1766480000000.json', 'PAP_2026-01-01.pdf', 'session.json'];
  for (const name of names) {
    assert.doesNotThrow(() => execFileSync('git', ['check-ignore', '-q', '--no-index', name], {cwd: root}), name);
  }
});
