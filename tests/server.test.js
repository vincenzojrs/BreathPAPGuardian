// SPDX-License-Identifier: GPL-3.0-or-later
'use strict';
const {test} = require('node:test');
const assert = require('node:assert/strict');
const {execFileSync} = require('node:child_process');
const {createHash} = require('node:crypto');
const fs = require('node:fs');
const http = require('node:http');
const net = require('node:net');
const path = require('node:path');
const {DatabaseSync} = require('node:sqlite');
const {startServer, tempDir, PICKER} = require('./server-helpers.js');

// Una connessione per richiesta: dopo un rifiuto il server chiude la sua, e riusarla dà ECONNRESET.
function call(server, method, url, {body, headers = {}, agent = false} = {}) {
  const data = body === undefined || Buffer.isBuffer(body) ? body : Buffer.from(JSON.stringify(body));
  return new Promise((resolve, reject) => {
    const request = http.request({host: '127.0.0.1', port: server.port, method, path: url, agent, headers: {
      host: `localhost:${server.port}`, 'x-sleep-guardian': '1',
      ...(data && {'content-length': data.length}), ...headers,
    }}, response => {
      const chunks = [];
      response.on('data', chunk => chunks.push(chunk));
      response.on('end', () => {
        const raw = Buffer.concat(chunks);
        let json;
        try { json = JSON.parse(raw); } catch {}
        resolve({status: response.statusCode, headers: response.headers, raw, json, reused: request.reusedSocket});
      });
    });
    request.on('error', reject);
    request.end(data);
  });
}

async function withServer(run, options) {
  const server = await startServer(options);
  try { await run(server); } finally { await server.stop(); }
}

const sha = data => createHash('sha256').update(data).digest('hex');
const DATA = Buffer.from('originale sintetico');
const NIGHT = {key: '2026-12-20', usage: 3, intervals: [], events: null, channels: {}};
const PATH = 'DATALOG/20261220/A_BRP.EDF';

const begin = async (server, body = {expected: 0, size: DATA.length}) => call(server, 'POST', '/api/import', {body});
const source = (id, data = DATA, extra = {}) => `/api/import/${id}/source?` + new URLSearchParams(
  {path: PATH, name: 'A_BRP.edf', sha256: sha(data), reader: 'resmed-edf-v1', imported: '1', ...extra});
const commitBody = (extra = {}) => ({expected: 0, device: 'PAP', serial: '', imported: 1, sources: [{path: PATH, keys: [NIGHT.key]}], nights: [NIGHT], ...extra});
const commit = (server, id, extra) => call(server, 'POST', `/api/import/${id}/commit`, {body: commitBody(extra)});
const catalog = async server => (await call(server, 'GET', '/api/catalog')).json;
const revision = async server => (await call(server, 'GET', '/api/status')).json.revision;

test('un import completo diventa visibile solo alla conclusione e resta dopo il riavvio', async () => {
  const dir = tempDir();
  await withServer(async server => {
    const {json: {operation}} = await begin(server);
    assert.equal((await call(server, 'PUT', source(operation), {body: DATA})).status, 200);
    assert.deepEqual((await call(server, 'GET', `/api/import/${operation}/source?path=${PATH}`)).raw, DATA);
    assert.deepEqual(await catalog(server), []);
    assert.equal(await revision(server), 0);
    assert.equal((await commit(server, operation)).status, 200);
  }, {dir});
  await withServer(async server => {
    assert.deepEqual(await catalog(server), [NIGHT]);
    assert.deepEqual((await call(server, 'GET', '/api/catalog?from=2026-12-21')).json, []);
    assert.deepEqual((await call(server, 'GET', '/api/catalog?to=2026-12-20')).json, [NIGHT]);
    assert.equal(await revision(server), 1);
    assert.equal((await begin(server)).json.code, 'CONFLICT');
  }, {dir});
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sources')), [sha(DATA)]);
});

test('Host, Origin e intestazione estranei sono rifiutati senza scrivere', () => withServer(async server => {
  const body = {expected: 0, size: 1};
  for (const headers of [{host: 'evil.example'}, {host: `localhost:${server.port + 1}`}, {origin: 'http://evil.example'},
    {origin: 'null'}, {'x-sleep-guardian': '0'}]) {
    assert.equal((await call(server, 'POST', '/api/import', {body, headers})).status, 403, JSON.stringify(headers));
  }
  assert.equal((await call(server, 'GET', '/app/', {headers: {host: 'evil.example'}})).status, 403);
  assert.equal((await call(server, 'GET', '/api/status', {headers: {'x-sleep-guardian': ''}})).status, 403);
  const db = new DatabaseSync(path.join(server.dir, 'archive.sqlite'), {readOnly: true});
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM pending').get().n, 0);
  db.close();
  assert.equal((await call(server, 'POST', '/api/import', {body, headers: {origin: server.origin}})).status, 200);
}));

test('si servono solo i file dell\'app, con intestazioni di sicurezza', () => withServer(async server => {
  for (const url of ['/app/', '/app/app.js', '/app/style.css', '/archive/archive.js', '/engine/edf.js']) {
    const response = await call(server, 'GET', url);
    assert.equal(response.status, 200, url);
    assert.match(response.headers['content-security-policy'], /default-src 'self'/);
    assert.equal(response.headers['cache-control'], 'no-store');
    assert.equal(response.headers['x-content-type-options'], 'nosniff');
  }
  assert.equal((await call(server, 'GET', '/')).headers.location, '/app/');
  for (const url of ['/.git/config', '/local/server.py', '/README.md', '/engine/package.json', '/app/../local/server.py',
    '/app/%2e%2e/local/server.py', '/api/nessuna']) {
    assert.equal((await call(server, 'GET', url)).status, 404, url);
  }
}));

test('un originale con impronta errata, troncato o troppo grande non resta', () => withServer(async server => {
  const {json: {operation}} = await begin(server);
  assert.equal((await call(server, 'PUT', source(operation, Buffer.from('altro')), {body: DATA})).status, 400);
  await new Promise(resolve => {
    const socket = net.connect(server.port, '127.0.0.1', () => socket.end(
      `PUT ${source(operation)} HTTP/1.1\r\nHost: localhost:${server.port}\r\nX-Sleep-Guardian: 1\r\nContent-Length: ${DATA.length}\r\n\r\norig`));
    socket.on('data', () => {});
    socket.on('close', resolve);
  });
  const huge = await call(server, 'PUT', source(operation), {headers: {'content-length': 600 * 1024 * 1024}});
  assert.equal(huge.status, 413);
  assert.deepEqual(fs.readdirSync(path.join(server.dir, 'sources')), []);
  assert.equal((await commit(server, operation)).status, 409);
  assert.deepEqual(await catalog(server), []);
}));

test('la conclusione rifiuta originali mancanti, revisione diversa e operazione superata', () => withServer(async server => {
  const {json: {operation: first}} = await begin(server);
  await call(server, 'PUT', source(first), {body: DATA});
  assert.equal((await commit(server, first, {sources: [{path: PATH, keys: []}, {path: 'DATALOG/MANCA.EDF', keys: []}]})).status, 409);
  assert.equal((await commit(server, first, {expected: 1})).status, 409);
  assert.equal((await commit(server, first, {nights: []})).status, 400);
  assert.equal((await commit(server, first, {nights: [{usage: 1}]})).status, 400);
  fs.rmSync(path.join(server.dir, 'sources', sha(DATA)));
  assert.equal((await commit(server, first)).status, 409);
  const {json: {operation: second}} = await begin(server);
  for (const response of [await commit(server, first), await call(server, 'PUT', source(first), {body: DATA})]) {
    assert.equal(response.json.code, 'SUPERSEDED');
  }
  // Scartare l'operazione superata non tocca quella in corso.
  await call(server, 'PUT', source(second), {body: DATA});
  await call(server, 'DELETE', `/api/import/${first}`);
  assert.equal((await commit(server, second)).status, 200);
  assert.equal((await begin(server, {expected: 0, size: 1})).json.code, 'CONFLICT');
}));

test('una revisione attesa diversa non apre l\'import', () => withServer(async server => {
  assert.equal((await begin(server, {expected: 3, size: 1})).json.code, 'CONFLICT');
}));

test('scartare o ricominciare elimina gli originali non conclusi', () => withServer(async server => {
  const files = () => fs.readdirSync(path.join(server.dir, 'sources'));
  const {json: {operation}} = await begin(server);
  await call(server, 'PUT', source(operation), {body: DATA});
  await call(server, 'DELETE', `/api/import/${operation}`);
  assert.deepEqual(files(), []);
  const {json: {operation: again}} = await begin(server);
  await call(server, 'PUT', source(again), {body: DATA});
  await begin(server);
  assert.deepEqual(files(), []);
}));

test('spazio insufficiente all\'inizio, su un file o alla conclusione: NO_SPACE e archivio vuoto', async () => {
  await withServer(async server => {
    assert.equal((await begin(server, {expected: 0, size: 1e18})).json.code, 'NO_SPACE');
  });
  await withServer(async server => {
    const {json: {operation}} = await begin(server);
    assert.equal((await call(server, 'PUT', source(operation), {body: DATA})).json.code, 'NO_SPACE');
    assert.deepEqual(fs.readdirSync(path.join(server.dir, 'sources')), []);
  }, {wrapper: 'import os,errno\ndef full(fd): raise OSError(errno.ENOSPC,"pieno")\nos.fsync=full'});
  await withServer(async server => {
    const {json: {operation}} = await begin(server);
    await call(server, 'PUT', source(operation), {body: DATA});
    const nights = [{...NIGHT, channels: {big: 'x'.repeat(2e6)}}];
    assert.equal((await commit(server, operation, {nights})).json.code, 'NO_SPACE');
    assert.deepEqual(await catalog(server), []);
    assert.equal(await revision(server), 0);
  }, {wrapper: 'import sqlite3\nreal=sqlite3.connect\ndef small(*a,**k):\n db=real(*a,**k); db.execute("PRAGMA max_page_count=64"); return db\nsqlite3.connect=small'});
});

test('un archivio di un\'altra versione non parte e non viene toccato', async () => {
  for (const [version, message] of [[11, /più recente/], [1, /versione di prova/]]) {
    const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
    const db = new DatabaseSync(file);
    db.exec('PRAGMA user_version=' + version);
    db.close();
    const before = fs.readFileSync(file);
    await assert.rejects(startServer({dir}), e => message.test(e.output));
    assert.deepEqual(fs.readFileSync(file), before);
    assert.deepEqual(fs.readdirSync(dir), ['archive.sqlite']);
  }
});

test('gli originali conclusi restano dopo un nuovo import scartato, superato o concluso', () => withServer(async server => {
  const files = () => fs.readdirSync(path.join(server.dir, 'sources')).sort();
  const sources = async () => (await call(server, 'GET', '/api/sources')).json;
  const {json: {operation: first}} = await begin(server);
  await call(server, 'PUT', source(first), {body: DATA});
  assert.deepEqual(await sources(), []);
  await commit(server, first);
  const saved = [{operation: first, path: PATH, name: 'A_BRP.edf', size: DATA.length, sha256: sha(DATA),
    reader: 'resmed-edf-v1', imported: 1, revision: 1, keys: [NIGHT.key]}];
  assert.deepEqual(await sources(), saved);
  // Lo scarto di un'operazione conclusa, per esempio dopo una risposta persa, non tocca nulla.
  await call(server, 'DELETE', `/api/import/${first}`);
  const other = Buffer.from('versione nuova');
  const next = {expected: 1, size: other.length};
  const {json: {operation: dropped}} = await begin(server, next);
  await call(server, 'PUT', source(dropped, other), {body: other});
  await call(server, 'DELETE', `/api/import/${dropped}`);
  const {json: {operation: abandoned}} = await begin(server, next);
  await call(server, 'PUT', source(abandoned, other), {body: other});
  const {json: {operation: second}} = await begin(server, next);
  assert.deepEqual(await sources(), saved);
  assert.deepEqual(files(), [sha(DATA)]);
  assert.deepEqual((await call(server, 'GET', `/api/import/${first}/source?path=${PATH}`)).raw, DATA);
  await call(server, 'PUT', source(second, other), {body: other});
  assert.equal((await commit(server, second, {expected: 0, nights: []})).status, 409);
  const night = {...NIGHT, usage: 4};
  assert.equal((await commit(server, second, {expected: 1, nights: [night]})).status, 200);
  assert.deepEqual(await catalog(server), [night]);
  assert.equal(await revision(server), 2);
  assert.deepEqual((await sources()).map(s => s.revision).sort(), [1, 2]);
  assert.deepEqual(files(), [sha(DATA), sha(other)].sort());
  // Un'operazione scartata con lo stesso contenuto di un originale concluso non ne cancella il file.
  const {json: {operation: copy}} = await begin(server, {expected: 2, size: DATA.length});
  await call(server, 'PUT', source(copy), {body: DATA});
  await call(server, 'DELETE', `/api/import/${copy}`);
  assert.deepEqual(files(), [sha(DATA), sha(other)].sort());
  // Senza notti cambiate il catalogo resta com'è.
  const {json: {operation: third}} = await begin(server, {expected: 2, size: 1});
  await call(server, 'PUT', source(third), {body: DATA});
  await call(server, 'PUT', source(third, DATA, {path: 'DATALOG/NON_ELENCATO.EDF'}), {body: DATA});
  assert.equal((await commit(server, third, {expected: 2, nights: []})).json.code, 'MISSING');
  const sources_ = [PATH, 'DATALOG/NON_ELENCATO.EDF'].map(p => ({path: p, keys: []}));
  assert.equal((await commit(server, third, {expected: 2, nights: [], sources: sources_})).status, 200);
  assert.deepEqual(await catalog(server), [night]);
}));

test('due server sulla stessa cartella: il secondo non parte', () => withServer(async server => {
  await assert.rejects(startServer({dir: server.dir}), e => /già aperto/.test(e.output));
}));

test('una cartella sincronizzata o un ascolto su tutte le interfacce sono rifiutati', async () => {
  for (const name of ['Library/Mobile Documents/x', 'Library/CloudStorage/Drive/x', 'Dropbox/x', 'Dropbox (Studio)/x']) {
    const dir = path.join(tempDir(), name);
    await assert.rejects(startServer({dir}), e => /sincronizzata/.test(e.output), name);
    assert.equal(fs.existsSync(dir), false);
  }
  if (!fs.existsSync('/.dockerenv')) {
    await assert.rejects(startServer({args: ['--allow-unencrypted', '--bind', '0.0.0.0']}), e => /Docker/.test(e.output));
  }
});

test('con FileVault spento non parte, salvo l\'opzione per le prove', async () => {
  const bin = tempDir(), dir = path.join(tempDir(), 'dati');
  const fake = text => fs.writeFileSync(path.join(bin, 'fdesetup'), `#!/bin/sh\necho "${text}"\n`, {mode: 0o755});
  const env = {PATH: bin + path.delimiter + process.env.PATH};
  fake('FileVault is Off.');
  await assert.rejects(startServer({dir, args: [], env}), e => /FileVault/.test(e.output));
  assert.equal(fs.existsSync(dir), false);
  await withServer(async () => {}, {env});
  fake('FileVault is On.');
  await withServer(async () => {}, {args: [], env});
});

test('le richieste riusano la connessione, anche dopo un rifiuto', () => withServer(async server => {
  // Un import lungo fa migliaia di richieste: una connessione nuova per ciascuna esaurisce le porte del Mac.
  const agent = new http.Agent({keepAlive: true, maxSockets: 1});
  const send = (method, url, options) => call(server, method, url, {agent, ...options});
  try {
    await send('GET', '/api/status');
    const refused = await send('POST', '/api/import', {body: {expected: 0, size: 1}, headers: {origin: 'http://evil.example'}});
    assert.deepEqual([refused.status, refused.reused], [403, true]);
    const next = await send('GET', '/api/status');
    assert.deepEqual([next.status, next.reused], [200, true]);
  } finally { agent.destroy(); }
}));

test('dopo un arresto durante una scrittura il server riparte e l\'archivio è vuoto', async () => {
  const dir = tempDir();
  await withServer(async () => {}, {dir});
  // Una transazione troncata come da uno spegnimento: resta il file di recupero accanto al database.
  execFileSync('python3', ['-c', `import os,sqlite3,sys
db=sqlite3.connect(sys.argv[1],isolation_level=None)
db.execute('PRAGMA cache_size=1')
db.execute('BEGIN IMMEDIATE')
for i in range(200): db.execute('INSERT INTO catalog VALUES (?,?)',(str(i),'x'*4000))
os._exit(0)`, path.join(dir, 'archive.sqlite')]);
  assert.ok(fs.existsSync(path.join(dir, 'archive.sqlite-journal')));
  await withServer(async server => assert.deepEqual(await catalog(server), []), {dir});
});

test('un arresto subito dopo aver salvato un originale non lascia file senza riferimento', async () => {
  const dir = tempDir();
  const crash = 'import os\nreal=os.replace\ndef stop(a,b):\n real(a,b); os._exit(1)\nos.replace=stop';
  await withServer(async server => {
    const {json: {operation}} = await begin(server);
    await assert.rejects(call(server, 'PUT', source(operation), {body: DATA}));
  }, {dir, wrapper: crash});
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sources')), [sha(DATA)]);
  await withServer(async server => {
    await begin(server);
    assert.deepEqual(fs.readdirSync(path.join(dir, 'sources')), []);
  }, {dir});
});

test('l\'intestazione serve anche con un indirizzo in forma assoluta', () => withServer(async server => {
  assert.equal((await call(server, 'GET', 'http://x/api/status', {headers: {'x-sleep-guardian': ''}})).status, 403);
}));

test('un JSON troppo annidato riceve un rifiuto', () => withServer(async server => {
  assert.equal((await call(server, 'POST', '/api/import', {body: Buffer.from('['.repeat(200000))})).status, 400);
}));

const RESULT = {key: NIGHT.key, version: 'glasgow-9-v1', status: 'ok', overall: 1.5};
const saved = async server => (await call(server, 'GET', '/api/glasgow')).json;
const save = (server, expected, result = RESULT) => call(server, 'POST', '/api/glasgow', {body: {expected, result}});
async function imported(server, extra, expected = 0) {
  const {json: {operation}} = await begin(server, {expected, size: DATA.length});
  await call(server, 'PUT', source(operation), {body: DATA});
  return commit(server, operation, {expected, ...extra});
}

test('un risultato Glasgow si salva solo sulla revisione attesa e per una notte in catalogo', async () => {
  const dir = tempDir();
  await withServer(async server => {
    await imported(server);
    assert.deepEqual(await saved(server), []);
    assert.equal((await save(server, 0)).json.code, 'CONFLICT');
    for (const result of [{...RESULT, key: '2026-12-21'}, {...RESULT, key: '../x'}, {status: 'ok'}, 3])
      assert.equal((await save(server, 1, result)).status, 400, JSON.stringify(result));
    assert.deepEqual(await saved(server), []);
    assert.equal((await save(server, 1)).status, 200);
    assert.equal((await save(server, 1, {...RESULT, overall: 2})).status, 200);
    // Il risultato è un dato derivato: la revisione non cambia.
    assert.equal(await revision(server), 1);
  }, {dir});
  await withServer(async server => assert.deepEqual(await saved(server), [{...RESULT, overall: 2}]), {dir});
});

test('la conclusione elimina solo i risultati indicati, e nessuno se è rifiutata', () => withServer(async server => {
  const other = {...NIGHT, key: '2026-12-21'};
  await imported(server, {sources: [{path: PATH, keys: [NIGHT.key, other.key]}], nights: [NIGHT, other]});
  await save(server, 1);
  await save(server, 1, {...RESULT, key: other.key});
  const {json: {operation}} = await begin(server, {expected: 1, size: DATA.length});
  await call(server, 'PUT', source(operation), {body: DATA});
  assert.equal((await commit(server, operation, {expected: 1, stale: [NIGHT.key], sources: [{path: 'DATALOG/MANCA.EDF', keys: []}]})).status, 409);
  assert.equal((await commit(server, operation, {expected: 1, stale: ['ieri']})).status, 400);
  assert.equal((await saved(server)).length, 2);
  assert.equal((await commit(server, operation, {expected: 1, stale: [NIGHT.key]})).status, 200);
  assert.deepEqual((await saved(server)).map(r => r.key), [other.key]);
}));

const ROW = {id: 'a'.repeat(64), night: NIGHT.key, hidden: false, summary: {meanHR: 60}};
const recordings = async server => (await call(server, 'GET', '/api/polar')).json;
const savePolar = (server, expected, row = ROW) => call(server, 'POST', '/api/polar', {body: {expected, row}});
const CSV = Buffer.from('timestamp_unix_ns,hr_bpm');
const POLAR = `POLAR/${ROW.id}/000_hr.csv`;

test('la registrazione Polar entra con i suoi originali o non entra, poi si aggiorna sulla revisione attesa', async () => {
  const dir = tempDir();
  await withServer(async server => {
    await imported(server);
    assert.deepEqual(await recordings(server), []);
    const {json: {operation}} = await begin(server, {expected: 1, size: CSV.length});
    await call(server, 'PUT', source(operation, CSV, {path: POLAR}), {body: CSV});
    const add = row => commit(server, operation, {expected: 1, nights: [], sources: [{path: POLAR, keys: []}], polar: row});
    for (const row of [{...ROW, night: '2026-12-21'}, {...ROW, id: '../x'}, 3])
      assert.equal((await add(row)).status, 400, JSON.stringify(row));
    assert.deepEqual(await recordings(server), []);
    assert.equal((await add(ROW)).status, 200);
    assert.deepEqual(await recordings(server), [ROW]);
    assert.equal(await revision(server), 2);

    assert.equal((await savePolar(server, 1)).json.code, 'CONFLICT');
    for (const row of [{...ROW, id: 'b'.repeat(64)}, {...ROW, night: '2026-12-21'}])
      assert.equal((await savePolar(server, 2, row)).status, 400, JSON.stringify(row));
    assert.equal((await savePolar(server, 2, {...ROW, hidden: true})).status, 200);
    assert.equal(await revision(server), 3);

    const read = query => call(server, 'GET', `/api/import/${operation}/source?path=${POLAR}${query}`);
    assert.deepEqual((await read('&at=10&length=4')).raw, CSV.subarray(10, 14));
    assert.deepEqual((await read('')).raw, CSV);
    for (const query of ['&at=20&length=100', '&at=-1&length=2', '&at=1'])
      assert.equal((await read(query)).status, 400, query);
  }, {dir});
  await withServer(async server => assert.deepEqual(await recordings(server), [{...ROW, hidden: true}]), {dir});
});

test('un archivio di versione 3 si converte senza toccare il resto', async () => {
  const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
  await withServer(async server => { await imported(server); await save(server, 1); }, {dir});
  let db = new DatabaseSync(file);
  db.exec('DROP TABLE polar; DROP TABLE excluded; DROP TABLE annotations; PRAGMA user_version=3');
  db.close();
  await withServer(async server => {
    assert.deepEqual(await recordings(server), []);
    assert.deepEqual(await saved(server), [RESULT]);
    assert.deepEqual(await catalog(server), [NIGHT]);
  }, {dir});
  db = new DatabaseSync(file, {readOnly: true});
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
  db.close();
});

test('un archivio di versione 2 si converte senza toccare originali e catalogo, o resta com\'era', async () => {
  const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
  await withServer(imported, {dir});
  const db = new DatabaseSync(file);
  db.exec('DROP TABLE glasgow; DROP TABLE polar; DROP TABLE excluded; DROP TABLE annotations; PRAGMA user_version=2');
  db.close();
  const read = () => {
    const db = new DatabaseSync(file, {readOnly: true});
    const result = ['meta', 'sources', 'catalog'].map(t => db.prepare(`SELECT * FROM ${t}`).all().map(row => ({...row})));
    result.push(db.prepare('PRAGMA user_version').get().user_version, db.prepare("SELECT name FROM sqlite_master WHERE name IN ('glasgow', 'polar', 'excluded', 'annotations')").all().length);
    db.close();
    return result;
  };
  const before = read();
  // Interrotta all'ultimo passo, la conversione non lascia niente.
  const wrapper = `import sqlite3
real=sqlite3.connect
class Broken(sqlite3.Connection):
 def execute(self,sql,*a):
  if sql.startswith('PRAGMA user_version ='): raise sqlite3.OperationalError('interrotta')
  return super().execute(sql,*a)
sqlite3.connect=lambda *a,**k:real(*a,factory=Broken,**k)`;
  await assert.rejects(startServer({dir, wrapper}), e => /interrotta/.test(e.output));
  assert.deepEqual(read(), before);
  await withServer(async server => assert.deepEqual(await saved(server), []), {dir});
  assert.deepEqual(read(), [...before.slice(0, 3), 10, 4]);
});

const excluded = async server => (await call(server, 'GET', '/api/excluded')).json;
const exclude = (server, expected, key = NIGHT.key, excluded = true) => call(server, 'POST', '/api/excluded', {body: {expected, key, excluded}});

test('una notte si esclude e si ripristina solo sulla revisione attesa, e l\'elenco resta dopo il riavvio', async () => {
  const dir = tempDir();
  await withServer(async server => {
    await imported(server);
    assert.deepEqual(await excluded(server), []);
    assert.equal((await exclude(server, 0)).json.code, 'CONFLICT');
    for (const args of [['2026-12-21'], ['domani'], [3], [NIGHT.key, 'si'], [NIGHT.key, false]])
      assert.equal((await exclude(server, 1, ...args)).status, 400, JSON.stringify(args));
    assert.deepEqual(await excluded(server), []);
    assert.equal(await revision(server), 1);
    assert.equal((await exclude(server, 1)).status, 200);
    assert.deepEqual(await excluded(server), [NIGHT.key]);
    assert.equal(await revision(server), 2);
  }, {dir});
  await withServer(async server => {
    assert.deepEqual(await excluded(server), [NIGHT.key]);
    // Il catalogo conserva la riga: il filtro è nel client.
    assert.deepEqual(await catalog(server), [NIGHT]);
    assert.equal((await exclude(server, 2, NIGHT.key, false)).status, 200);
    assert.deepEqual(await excluded(server), []);
    assert.equal(await revision(server), 3);
  }, {dir});
});

test('un archivio di versione 4 si converte senza toccare il resto', async () => {
  const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
  await withServer(async server => { await imported(server); await save(server, 1); }, {dir});
  const db = new DatabaseSync(file);
  db.exec('DROP TABLE excluded; PRAGMA user_version=4');
  db.close();
  await withServer(async server => {
    assert.deepEqual(await excluded(server), []);
    assert.deepEqual(await saved(server), [RESULT]);
    assert.deepEqual(await catalog(server), [NIGHT]);
  }, {dir});
});

test('un import aperto prima di un\'esclusione non si conclude', () => withServer(async server => {
  await imported(server);
  const {json: {operation}} = await begin(server, {expected: 1, size: DATA.length});
  await call(server, 'PUT', source(operation), {body: DATA});
  await exclude(server, 1);
  assert.equal((await commit(server, operation, {expected: 1})).json.code, 'CONFLICT');
  assert.deepEqual(await excluded(server), [NIGHT.key]);
}));

const PHOTO = Buffer.from('foto sintetica');
const NOTE = {id: '11111111-1111-4111-8111-111111111111', night: NIGHT.key, start: 1, end: 2, title: 'Sintetico', text: '',
  media: [{name: 'foto.jpg', type: 'image/jpeg', size: PHOTO.length, sha256: sha(PHOTO)}]};
const OTHER = {...NOTE, id: '22222222-2222-4222-8222-222222222222'};
const upload = (server, data = PHOTO, hash = sha(data)) => call(server, 'PUT', `/api/media/${hash}`, {body: data});
const notes = async server => (await call(server, 'GET', `/api/annotations?night=${NIGHT.key}`)).json;
const annotate = (server, expected, row = NOTE) => call(server, 'POST', '/api/annotations', {body: {expected, row}});
const drop = (server, expected, id = NOTE.id) => call(server, 'DELETE', `/api/annotations/${id}?expected=${expected}`);
const mediaFiles = dir => fs.readdirSync(path.join(dir, 'media'));

test('una nota con allegato resta dopo il riavvio e non cambia la revisione dell\'archivio', async () => {
  const dir = tempDir();
  await withServer(async server => {
    await imported(server);
    assert.deepEqual(await notes(server), []);
    assert.equal((await upload(server)).status, 200);
    assert.equal((await annotate(server, 0)).status, 200);
    assert.equal(await revision(server), 1);
  }, {dir});
  await withServer(async server => {
    assert.deepEqual(await notes(server), [{...NOTE, revision: 1}]);
    assert.deepEqual((await call(server, 'GET', `/api/media/${sha(PHOTO)}`)).raw, PHOTO);
    assert.deepEqual((await call(server, 'GET', '/api/annotations?night=2026-12-21')).json, []);
    assert.equal((await call(server, 'GET', `/api/media/${'0'.repeat(64)}`)).json.code, 'MEDIA_LOST');
    assert.match((await call(server, 'GET', '/app/')).headers['content-security-policy'], /img-src 'self' blob:; media-src 'self' blob:/);
  }, {dir});
});

test('una nota si scrive e si rimuove solo sulla sua revisione, e i dati non validi non scrivono', () => withServer(async server => {
  await imported(server);
  await upload(server);
  for (const row of [{...NOTE, id: '../x'}, {...NOTE, night: '2026-12-21'}, {...NOTE, night: 'ieri'}, {...NOTE, media: [{sha256: '../x', size: 1}]},
    {...NOTE, media: [{...NOTE.media[0], sha256: '0'.repeat(64)}]}, {...NOTE, media: [{...NOTE.media[0], size: 1}]}, 3])
    assert.ok((await annotate(server, 0, row)).status >= 400, JSON.stringify(row));
  assert.deepEqual(await notes(server), []);
  assert.equal((await annotate(server, 1)).json.code, 'CONFLICT');
  assert.equal((await annotate(server, 0)).status, 200);
  assert.equal((await annotate(server, 0)).json.code, 'CONFLICT');
  assert.equal((await annotate(server, 1, {...NOTE, title: 'Due'})).status, 200);
  assert.deepEqual((await notes(server)).map(n => [n.title, n.revision]), [['Due', 2]]);
  assert.equal((await drop(server, 1)).json.code, 'CONFLICT');
  assert.equal((await drop(server, 2)).status, 200);
  assert.equal((await drop(server, 2)).json.code, 'CONFLICT');
  assert.deepEqual(await notes(server), []);
}));

test('un allegato condiviso resta finché una nota lo usa', () => withServer(async server => {
  await imported(server);
  await upload(server);
  await annotate(server, 0);
  await annotate(server, 0, OTHER);
  await drop(server, 1);
  assert.deepEqual(mediaFiles(server.dir), [sha(PHOTO)]);
  await annotate(server, 1, {...OTHER, media: []});
  assert.deepEqual(mediaFiles(server.dir), []);
}));

test('un allegato troppo grande, alterato o senza spazio non resta', async () => {
  await withServer(async server => {
    const huge = await call(server, 'PUT', `/api/media/${sha(PHOTO)}`, {headers: {'content-length': 200 * 1024 * 1024 + 1}});
    assert.equal(huge.status, 413);
    assert.equal((await upload(server, PHOTO, sha(DATA))).status, 400);
    assert.deepEqual(mediaFiles(server.dir), []);
  });
  await withServer(async server => {
    assert.equal((await upload(server)).json.code, 'NO_SPACE');
    assert.deepEqual(mediaFiles(server.dir), []);
  }, {wrapper: 'import os,errno\ndef full(fd): raise OSError(errno.ENOSPC,"pieno")\nos.fsync=full'});
});

test('all\'avvio si tolgono gli allegati senza nota, mai gli originali', async () => {
  const dir = tempDir();
  await withServer(async server => {
    await imported(server);
    await upload(server);
    await annotate(server, 0);
    await upload(server, CSV);
  }, {dir});
  // Una cartella messa lì a mano non ferma l'avvio.
  fs.mkdirSync(path.join(dir, 'media', 'estranea'));
  await withServer(async () => {}, {dir});
  assert.deepEqual(mediaFiles(dir).sort(), [sha(PHOTO), 'estranea'].sort());
  assert.deepEqual(fs.readdirSync(path.join(dir, 'sources')), [sha(DATA)]);
});

test('un archivio di versione 5 si converte senza toccare il resto', async () => {
  const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
  await withServer(async server => { await imported(server); await exclude(server, 1); }, {dir});
  const db = new DatabaseSync(file);
  db.exec('DROP TABLE annotations; PRAGMA user_version=5');
  db.close();
  await withServer(async server => {
    assert.deepEqual(await notes(server), []);
    assert.deepEqual(await excluded(server), [NIGHT.key]);
    assert.deepEqual(await catalog(server), [NIGHT]);
  }, {dir});
});

test('un archivio di versione 7 si converte senza toccare il resto', async () => {
  const dir = tempDir(), file = path.join(dir, 'archive.sqlite');
  await withServer(imported, {dir});
  let db = new DatabaseSync(file);
  db.exec('PRAGMA user_version=7');
  db.close();
  await withServer(async server => assert.deepEqual(await catalog(server), [NIGHT]), {dir});
  db = new DatabaseSync(file, {readOnly: true});
  assert.equal(db.prepare('PRAGMA user_version').get().user_version, 10);
  db.close();
});

// La cartella sincronizzata (ADR 0006): il server sposta byte opachi e tiene lo stato di questo Mac.
const HEADER = {format: 'sleep-guardian', version: 1, id: 'a'.repeat(32), key: 'x'};
const NAME = 'ab' + '1'.repeat(62), BLOCK = `blocks/ab/${NAME}`, MANIFEST = 'revisions/' + '2'.repeat(64);

async function withFolder(run, {data = tempDir()} = {}) {
  const folder = tempDir(), pick = path.join(tempDir(), 'scelta');
  fs.writeFileSync(pick, folder);
  const options = {dir: data, wrapper: PICKER, env: {SG_PICK: pick}};
  await withServer(server => run(server, {folder, pick, data, options}), options);
}
const choose = server => call(server, 'POST', '/api/folder/choose', {body: {}});
const link = async (server, header = HEADER) => { await choose(server); return call(server, 'POST', '/api/folder/connect', {body: {header}}); };
const fileUrl = (name, extra = '') => '/api/folder/file?path=' + encodeURIComponent(name) + extra;
const put = (server, name, data) => call(server, 'PUT', fileUrl(name), {body: data});
const folderState = async server => (await call(server, 'GET', '/api/folder')).json;
const list = async server => (await call(server, 'GET', '/api/folder/list')).json;

test('la cartella si sceglie, si collega e riceve solo i file del formato', () => withFolder(async (server, {folder, pick}) => {
  assert.equal((await folderState(server)).folder, null);
  fs.writeFileSync(path.join(folder, '.DS_Store'), '');
  assert.deepEqual((await choose(server)).json, {folder: fs.realpathSync(folder), empty: true});
  // Finché non è collegata non si scrive.
  assert.equal((await put(server, BLOCK, DATA)).status, 409);
  assert.equal((await call(server, 'POST', '/api/folder/connect', {body: {header: HEADER}})).status, 200);
  assert.equal((await put(server, BLOCK, DATA)).status, 200);
  assert.equal((await put(server, 'latest', Buffer.from('x'))).status, 200);
  assert.equal((await put(server, MANIFEST, DATA)).status, 200);
  assert.deepEqual(fs.readFileSync(path.join(folder, BLOCK)), DATA);
  assert.deepEqual((await call(server, 'GET', fileUrl(BLOCK))).raw, DATA);
  assert.equal((await call(server, 'GET', fileUrl('archive.json'))).status, 404);
  for (const bad of ['../fuori', 'blocks/ab/../../x', `blocks/cd/${NAME}`, 'latest (1)', 'altro', '/etc/passwd', 'revisions/abc']) {
    assert.equal((await put(server, bad, DATA)).status, 400, bad);
    assert.equal((await call(server, 'GET', fileUrl(bad))).status, 400, bad);
  }
  assert.deepEqual(fs.readdirSync(folder).sort(), ['.DS_Store', 'blocks', 'latest', 'revisions']);
  assert.deepEqual(fs.readdirSync(path.join(folder, 'blocks/ab')), [NAME]);
  assert.equal((await put(server, BLOCK, DATA)).status, 200);
  // Annullata la finestra: nessuna scelta.
  fs.writeFileSync(pick, '');
  assert.deepEqual((await choose(server)).json, {folder: null});
}));

test('un collegamento simbolico nella cartella non si segue', () => withFolder(async (server, {folder}) => {
  await link(server);
  const outside = tempDir();
  fs.symlinkSync(outside, path.join(folder, 'revisions'));
  assert.equal((await put(server, MANIFEST, DATA)).status, 400);
  assert.deepEqual(fs.readdirSync(outside), []);
}));

test('la cartella dei dati, o che la contiene, non si può scegliere', () => withFolder(async (server, {data, pick}) => {
  for (const chosen of [data, path.join(data, 'sources'), path.dirname(data)]) {
    fs.writeFileSync(pick, chosen);
    assert.equal((await choose(server)).status, 409, chosen);
  }
}));

test('la cartella scelta e i blocchi scritti restano dopo il riavvio; i blocchi alterati non contano', () => withFolder(async (server, {folder, options}) => {
  await link(server);
  await put(server, BLOCK, DATA);
  await put(server, MANIFEST, DATA);
  fs.writeFileSync(path.join(folder, 'revisions', '3'.repeat(64) + ' (conflicted copy)'), 'x');
  assert.deepEqual(await list(server), {revisions: [MANIFEST.slice(10)], blocks: [NAME], intact: [NAME], parents: {}, aside: []});
  await server.stop();
  await withServer(async second => {
    assert.equal((await folderState(second)).folder, fs.realpathSync(folder));
    fs.truncateSync(path.join(folder, BLOCK), 3);
    assert.deepEqual((await list(second)).intact, []);
    assert.deepEqual((await list(second)).blocks, [NAME]);
    await call(second, 'POST', '/api/folder/parents', {body: {[MANIFEST.slice(10)]: []}});
    assert.deepEqual((await list(second)).parents, {[MANIFEST.slice(10)]: []});
  }, options);
}));

test('le modifiche si contano, e con la cartella bloccata si rifiutano tutte tranne Glasgow', () => withFolder(async server => {
  await link(server);
  await imported(server);
  let state = await folderState(server);
  assert.notEqual(state.changes, state.published);
  await call(server, 'POST', '/api/folder/published', {body: {base: '2'.repeat(64), changes: state.changes}});
  state = await folderState(server);
  assert.deepEqual([state.base, state.changes === state.published], ['2'.repeat(64), true]);
  await save(server, 1);
  assert.equal((await folderState(server)).changes, state.changes, 'Glasgow non fa partire una pubblicazione');
  await call(server, 'POST', '/api/folder/blocked', {body: {blocked: true}});
  const refused = [await begin(server, {expected: 1, size: 1}), await exclude(server, 1),
    await call(server, 'POST', '/api/annotations', {body: {expected: 0, row: NOTE}}),
    await call(server, 'DELETE', `/api/annotations/${NOTE.id}?expected=1`), await savePolar(server, 1, ROW)];
  for (const response of refused) assert.deepEqual([response.status, response.json.code], [409, 'NOT_EDITOR']);
  assert.equal((await save(server, 1)).status, 200);
  assert.equal((await folderState(server)).changes, state.changes);
  await call(server, 'POST', '/api/folder/blocked', {body: {blocked: false}});
  assert.equal((await exclude(server, 1)).status, 200);
  assert.equal((await folderState(server)).changes, state.changes + 1);
}));

// Ciò che un altro Mac ha pubblicato, in forma di righe.
const REMOTE = () => {
  const night = {...NIGHT, key: '2026-12-21'};
  const row = {operation: 'f'.repeat(32), path: 'DATALOG/20261221/B_BRP.EDF', name: 'B_BRP.edf', size: DATA.length, sha256: sha(DATA), reader: 'resmed-edf-v1', imported: 5, revision: 4, keys: [night.key]};
  const lost = {...row, path: 'DATALOG/20261221/PERSO.EDF', sha256: 'c'.repeat(64)};
  return {meta: {revision: 4, device: 'PAP', serial: 'S1', imported: 5}, base: '2'.repeat(64), blocks: [NAME], lost: [lost.sha256],
    tables: {sources: [row, lost], catalog: [night], glasgow: [], polar: [], annotations: [{...NOTE, night: night.key, revision: 3}], excluded: []}};
};
async function adopt(server, body, changes) {
  const {json: {operation}} = await call(server, 'POST', '/api/import', {body: {expected: (await revision(server)), size: 1, adopt: true}});
  await call(server, 'PUT', source(operation), {body: DATA});
  await call(server, 'PUT', `/api/media/${sha(PHOTO)}`, {body: PHOTO});
  return call(server, 'POST', `/api/import/${operation}/adopt`, {body: {...body, changes: changes ?? (await folderState(server)).changes}});
}

test('il caricamento sostituisce l\'archivio in un colpo solo, e solo se non è cambiato', () => withFolder(async (server, {folder, data}) => {
  await link(server);
  await imported(server);
  await put(server, BLOCK, DATA);
  await call(server, 'POST', '/api/folder/blocked', {body: {blocked: true}});
  const before = await catalog(server);
  assert.equal((await adopt(server, REMOTE(), -1)).json.code, 'CONFLICT');
  assert.deepEqual(await catalog(server), before);
  for (const bad of [{sources: [{...REMOTE().tables.sources[0], sha256: '../../x'}]}, {annotations: [{...NOTE, media: [{sha256: '..'}]}]}])
    assert.equal((await adopt(server, {...REMOTE(), tables: {...REMOTE().tables, ...bad}})).status, 400);
  assert.deepEqual(await catalog(server), before);
  assert.equal((await adopt(server, REMOTE())).status, 200);
  assert.deepEqual((await catalog(server)).map(n => n.key), ['2026-12-21']);
  assert.equal(await revision(server), 5);
  const state = await folderState(server);
  assert.deepEqual([state.base, state.blocked, state.changes === state.published], ['2'.repeat(64), false, true]);
  assert.deepEqual((await saved(server)), []);
  assert.deepEqual((await call(server, 'GET', '/api/sources')).json.map(s => s.path), ['DATALOG/20261221/B_BRP.EDF', 'DATALOG/20261221/PERSO.EDF']);
  assert.deepEqual((await call(server, 'GET', '/api/folder/have')).json, {sources: [sha(DATA)], media: [sha(PHOTO)]});
  const lost = await call(server, 'GET', `/api/import/${'f'.repeat(32)}/source?path=DATALOG/20261221/PERSO.EDF`);
  assert.deepEqual([lost.status, lost.json.code], [404, 'MISSING']);
  assert.deepEqual(fs.readdirSync(path.join(data, 'sources')), [sha(DATA)]);
  assert.deepEqual((await list(server)).intact, [NAME]);
}));

test('se la base non si può segnare, il caricamento non cambia niente', () => withFolder(async (server, {data, options}) => {
  await link(server);
  await imported(server);
  const before = await catalog(server), state = await folderState(server);
  await server.stop();
  const wrapper = PICKER + `
import sqlite3
real=sqlite3.connect
class Broken(sqlite3.Connection):
 def execute(self,sql,*a):
  if sql.startswith('UPDATE publication SET base'): raise sqlite3.OperationalError('interrotta')
  return super().execute(sql,*a)
sqlite3.connect=lambda *a,**k:real(*a,factory=Broken,**k)`;
  await withServer(async broken => {
    assert.equal((await adopt(broken, REMOTE())).status, 500);
    assert.deepEqual(await catalog(broken), before);
    assert.deepEqual(await folderState(broken), state);
  }, {...options, wrapper});
}));

test('il caricamento interrotto lascia l\'archivio di prima', () => withFolder(async (server, {data, options}) => {
  await link(server);
  await imported(server);
  const before = await catalog(server), state = await folderState(server);
  const {json: {operation}} = await call(server, 'POST', '/api/import', {body: {expected: 1, size: 1, adopt: true}});
  await call(server, 'PUT', source(operation), {body: DATA});
  await server.stop('SIGKILL');
  await withServer(async second => {
    assert.deepEqual(await catalog(second), before);
    assert.deepEqual(await folderState(second), state);
    assert.equal((await adopt(second, REMOTE())).status, 200);
    await second.stop('SIGKILL');
  }, options);
  await withServer(async third => assert.deepEqual((await catalog(third)).map(n => n.key), ['2026-12-21']), options);
}));

// Proton Drive, Google Drive e Dropbox: il percorso tipico di ciascuno e il nome che dà alle copie in conflitto.
const PROVIDERS = [
  ['Library/CloudStorage/ProtonDrive-utente@proton.me-folder/Archivio', ' (# Name clash 2026-12-26 abc #)'],
  ['Library/CloudStorage/GoogleDrive-utente@gmail.com/Il mio Drive/Archivio', ' (1)'],
  ['Dropbox/Archivio', ' (copia in conflitto di Utente 2026-12-26)'],
];
for (const [place, suffix] of PROVIDERS) test(`cartella di ${place.split('/').at(-2)}: si collega, e le copie in conflitto non sono versioni`, () => withFolder(async (server, {folder, pick}) => {
  const chosen = path.join(folder, place);
  fs.mkdirSync(chosen, {recursive: true});
  fs.writeFileSync(pick, chosen + '/\n');
  assert.equal((await link(server)).status, 200);
  await put(server, 'latest', Buffer.from('x'));
  await put(server, BLOCK, DATA);
  await put(server, MANIFEST, DATA);
  for (const name of ['latest', BLOCK, MANIFEST]) fs.copyFileSync(path.join(chosen, name), path.join(chosen, name + suffix));
  assert.deepEqual(await list(server), {revisions: [MANIFEST.slice(10)], blocks: [NAME], intact: [NAME], parents: {}, aside: []});
}));

test('un originale di un caricamento interrotto non conta come presente, e senza i file la versione non si adotta', () => withFolder(async server => {
  await link(server);
  await imported(server);
  const {json: {operation}} = await call(server, 'POST', '/api/import', {body: {expected: 1, size: 1, adopt: true}});
  const other = Buffer.from('altro originale');
  await call(server, 'PUT', source(operation, other), {body: other});
  assert.ok(!(await call(server, 'GET', '/api/folder/have')).json.sources.includes(sha(other)));
  const before = await catalog(server);
  const request = REMOTE();
  request.tables.sources[0] = {...request.tables.sources[0], sha256: sha(other), size: other.length};
  const {json: {operation: second}} = await call(server, 'POST', '/api/import', {body: {expected: 1, size: 1, adopt: true}});
  await call(server, 'PUT', `/api/media/${sha(PHOTO)}`, {body: PHOTO});
  const refused = await call(server, 'POST', `/api/import/${second}/adopt`, {body: {...request, changes: (await folderState(server)).changes}});
  assert.deepEqual([refused.status, refused.json.code], [409, 'MISSING']);
  assert.deepEqual(await catalog(server), before);
}));

test('le versioni lasciate da parte si ricordano', () => withFolder(async server => {
  await link(server);
  assert.equal((await call(server, 'POST', '/api/folder/aside', {body: ['../x']})).status, 400);
  assert.equal((await call(server, 'POST', '/api/folder/aside', {body: [MANIFEST.slice(10)]})).status, 200);
  assert.deepEqual((await list(server)).aside, [MANIFEST.slice(10)]);
}));

// Il backup indipendente (ADR 0007).
const backupUrl = (name, folder) => '/api/backup/file?' + new URLSearchParams({path: name, folder: fs.existsSync(folder) ? fs.realpathSync(folder) : folder});
const chooseBackup = server => call(server, 'POST', '/api/backup/choose', {body: {}});
const HEADER2 = {...HEADER, id: 'b'.repeat(32)};

test('il backup va nella cartella scelta, solo con i file del formato, e mostra lo spazio', () => withFolder(async (server, {folder, pick, data}) => {
  assert.equal((await call(server, 'PUT', backupUrl('latest', folder), {body: DATA})).status, 409);
  const chosen = (await chooseBackup(server)).json;
  assert.deepEqual([chosen.folder, chosen.empty, chosen.same_disk, chosen.free > 0], [fs.realpathSync(folder), true, true, true]);
  assert.equal((await call(server, 'PUT', backupUrl(BLOCK, folder), {body: DATA})).status, 200);
  assert.deepEqual((await call(server, 'GET', backupUrl(BLOCK, folder))).raw, DATA);
  assert.equal((await call(server, 'GET', backupUrl('latest', folder))).status, 404);
  for (const bad of ['../fuori', '/etc/passwd', 'altro']) {
    assert.equal((await call(server, 'PUT', backupUrl(bad, folder), {body: DATA})).status, 400, bad);
    assert.equal((await call(server, 'GET', backupUrl(bad, folder))).status, 400, bad);
  }
  fs.symlinkSync(tempDir(), path.join(folder, 'revisions'));
  assert.equal((await call(server, 'PUT', backupUrl(MANIFEST, folder), {body: DATA})).status, 400);
  // La cartella sincronizzata scelta intanto non sposta il backup.
  const synced = tempDir();
  fs.writeFileSync(pick, synced);
  await link(server);
  assert.equal((await call(server, 'PUT', backupUrl('latest', folder), {body: DATA})).status, 200);
  assert.deepEqual([fs.existsSync(path.join(folder, 'latest')), fs.readdirSync(synced)], [true, []]);
  assert.deepEqual((await list(server)).intact, []);
  // Né la cartella sincronizzata né quella dei dati.
  fs.mkdirSync(path.join(synced, 'dentro'));
  for (const refused of [synced, path.join(synced, 'dentro'), data]) {
    fs.writeFileSync(pick, refused);
    assert.equal((await chooseBackup(server)).status, 409, refused);
  }
  // Un'altra scheda sceglie un altro posto: il backup di prima si ferma, senza scrivere lì.
  const other = tempDir();
  fs.writeFileSync(pick, other);
  await chooseBackup(server);
  assert.equal((await call(server, 'PUT', backupUrl(BLOCK, folder), {body: DATA})).json.code, 'NO_FOLDER');
  assert.equal((await call(server, 'GET', backupUrl(BLOCK, folder))).json.code, 'NO_FOLDER');
  assert.deepEqual(fs.readdirSync(other), []);
  fs.writeFileSync(pick, folder);
  await chooseBackup(server);
  const place = fs.realpathSync(folder);
  fs.renameSync(folder, folder + '-staccato');
  assert.equal((await call(server, 'PUT', backupUrl('latest', place), {body: DATA})).json.code, 'NO_FOLDER');
}));

test('la chiave del backup resta dopo il riavvio e non sostituisce quella della cartella sincronizzata', () => withFolder(async (server, {options}) => {
  assert.equal((await call(server, 'POST', '/api/backup/header', {body: {header: HEADER}})).status, 200);
  await server.stop();
  await withServer(async second => {
    const state = (await call(second, 'GET', '/api/backup')).json;
    assert.deepEqual([state.header, state.folder, state.free > 0], [HEADER, null, true]);
    assert.equal((await call(second, 'GET', '/api/folder/list')).status, 409);
    assert.equal((await link(second)).status, 200);
    assert.equal((await call(second, 'POST', '/api/backup/header', {body: {header: HEADER2}})).json.code, 'OTHER_ARCHIVE');
    assert.deepEqual((await folderState(second)).header, HEADER);
  }, options);
}));

const restored = (server, header = HEADER) => adopt(server, {...REMOTE(), restore: header});
test('un backup si ripristina solo in un archivio vuoto, e la cartella dello stesso archivio resta da confrontare', () => withFolder(async server => {
  await link(server);
  assert.equal((await restored(server, HEADER2)).json.code, 'OTHER_ARCHIVE');
  assert.equal(await revision(server), 0);
  assert.equal((await restored(server)).status, 200);
  assert.deepEqual((await catalog(server)).map(n => n.key), ['2026-12-21']);
  const state = await folderState(server);
  assert.deepEqual([state.base, state.published, state.blocked, state.header], [null, -1, false, HEADER]);
  assert.notEqual(state.changes, state.published);
  const before = await catalog(server);
  assert.equal((await restored(server)).json.code, 'NOT_EMPTY');
  assert.deepEqual(await catalog(server), before);
}));

test('un ripristino annullato o interrotto lascia l\'archivio vuoto, senza file', () => withFolder(async (server, {data, options}) => {
  const start = async server => {
    const {json: {operation}} = await call(server, 'POST', '/api/import', {body: {expected: 0, size: 1, adopt: true}});
    await call(server, 'PUT', source(operation), {body: DATA});
    await call(server, 'PUT', `/api/media/${sha(PHOTO)}`, {body: PHOTO});
    return operation;
  };
  const files = () => [...fs.readdirSync(path.join(data, 'sources')), ...fs.readdirSync(path.join(data, 'media'))];
  await call(server, 'DELETE', `/api/import/${await start(server)}`);
  assert.deepEqual(files(), []);
  await start(server);
  await server.stop('SIGKILL');
  await withServer(async second => {
    assert.deepEqual([await revision(second), await catalog(second)], [0, []]);
    assert.equal((await restored(second)).status, 200);
    await second.stop('SIGKILL');
  }, options);
  await withServer(async third => assert.deepEqual((await catalog(third)).map(n => n.key), ['2026-12-21']), options);
}));

test('disco del backup pieno: NO_SPACE e nessun file a metà', async () => {
  const folder = tempDir(), pick = path.join(tempDir(), 'scelta');
  fs.writeFileSync(pick, folder);
  await withServer(async server => {
    await chooseBackup(server);
    assert.equal((await call(server, 'PUT', backupUrl('latest', folder), {body: DATA})).json.code, 'NO_SPACE');
    assert.deepEqual(fs.readdirSync(folder), []);
  }, {env: {SG_PICK: pick}, wrapper: PICKER + '\nimport errno\ndef full(fd): raise OSError(errno.ENOSPC,"pieno")\nos.fsync=full'});
});
