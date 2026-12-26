#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Server locale di Sleep Guardian: serve l'app e conserva l'archivio portatile.

Non interpreta i dati: la logica sta in JavaScript. Verifica però che ogni conclusione sia atomica.
"""
import argparse
import errno
import fcntl
import hashlib
import json
import os
import re
import shutil
import signal
import sqlite3
import subprocess
import sys
import tempfile
import threading
import uuid
from contextlib import contextmanager
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlsplit

SCHEMA = 9
ROOT = Path(__file__).resolve().parent.parent
TYPES = {'.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css'}
FILES = {'/' + f.relative_to(ROOT).as_posix(): f
         for folder in ('app', 'archive', 'engine') for f in (ROOT / folder).rglob('*') if f.suffix in TYPES}
FILES['/app/'] = FILES['/app/index.html']
CSP = "default-src 'self'; img-src 'self' blob:; media-src 'self' blob:; object-src 'none'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'"
JSON_LIMIT, SOURCE_LIMIT, MEDIA_LIMIT = 64 * 1024 * 1024, 512 * 1024 * 1024, 200 * 1024 * 1024
CHUNK = 1024 * 1024


class Refused(Exception):
    def __init__(self, status, code, message):
        super().__init__(message)
        self.status, self.code = status, code


def no_space(size=None):
    needed = '' if size is None else f': servono {size // 1000000 + 1} MB'
    return Refused(507, 'NO_SPACE', f'Spazio insufficiente sul disco{needed}.')


def check_folder(folder):
    parts = [part.lower() for part in folder.parts]
    cloud = any(a == 'library' and b in ('mobile documents', 'cloudstorage') for a, b in zip(parts, parts[1:]))
    if cloud or any(re.match(r'dropbox($| )', part) for part in parts):
        sys.exit(f'La cartella dei dati è sincronizzata con il cloud: {folder}. Scegline una locale con --data-dir.')


def check_encryption():
    # La copia di lavoro è in chiaro: FileVault è obbligatorio (ADR 0002). Fuori dal Mac non c'è fdesetup.
    tool = shutil.which('fdesetup')
    if not tool and sys.platform != 'darwin':
        return
    state = subprocess.run([tool or '/usr/bin/fdesetup', 'status'], stdout=subprocess.PIPE, universal_newlines=True).stdout
    if not state.startswith('FileVault is On'):
        sys.exit('FileVault risulta spento: i dati resterebbero in chiaro sul disco. '
                 'Attivalo in Impostazioni di Sistema > Privacy e sicurezza > FileVault e riavvia.')


class Store:
    def __init__(self, folder):
        self.folder, database = folder, folder / 'archive.sqlite'
        # La versione si controlla prima di scrivere qualsiasi cosa.
        if database.exists():
            # Non in sola lettura: dopo un arresto SQLite deve poter applicare il file di recupero.
            db = sqlite3.connect(database)
            version = db.execute('PRAGMA user_version').fetchone()[0]
            db.close()
            if version > SCHEMA:
                sys.exit('L\'archivio è di una versione più recente di Sleep Guardian: non viene toccato.')
            if version == 1:
                sys.exit(f'L\'archivio in {folder} è di una versione di prova precedente: non viene toccato. '
                         'Spostalo altrove e reimporta la scheda SD.')
        self.sources = folder / 'sources'
        self.sources.mkdir(parents=True, exist_ok=True)
        # Allegati delle note, a parte: a differenza degli originali si cancellano.
        self.media = folder / 'media'
        self.media.mkdir(exist_ok=True)
        self.handle = open(folder / 'archive.lock', 'a')
        try:
            fcntl.flock(self.handle, fcntl.LOCK_EX | fcntl.LOCK_NB)
        except OSError:
            sys.exit(f'Questo archivio è già aperto da un altro server: {folder}')
        self.lock = threading.RLock()
        self.db = sqlite3.connect(database, check_same_thread=False, isolation_level=None)
        with self.transaction() as db:
            db.execute('CREATE TABLE IF NOT EXISTS meta (id INTEGER PRIMARY KEY CHECK (id = 1), revision INTEGER NOT NULL, '
                       'operation TEXT NOT NULL, device TEXT NOT NULL, serial TEXT NOT NULL, imported INTEGER NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS sources (operation TEXT NOT NULL, path TEXT NOT NULL, name TEXT NOT NULL, '
                       'size INTEGER NOT NULL, sha256 TEXT NOT NULL, reader TEXT NOT NULL, imported INTEGER NOT NULL, '
                       'revision INTEGER NOT NULL, keys TEXT, PRIMARY KEY (operation, path))')
            db.execute('CREATE TABLE IF NOT EXISTS catalog (key TEXT PRIMARY KEY, payload TEXT NOT NULL)')
            db.execute('CREATE TABLE IF NOT EXISTS pending (operation TEXT PRIMARY KEY, expected INTEGER NOT NULL)')
            # Versione 3: risultati Glasgow. Un archivio 2 riceve solo la tabella vuota, nella stessa transazione.
            db.execute('CREATE TABLE IF NOT EXISTS glasgow (key TEXT PRIMARY KEY, payload TEXT NOT NULL)')
            # Versione 4: registrazioni Polar. Anche qui solo la tabella vuota.
            db.execute('CREATE TABLE IF NOT EXISTS polar (id TEXT PRIMARY KEY, payload TEXT NOT NULL)')
            # Versione 5: notti escluse, in un elenco a parte: un import che riscrive il catalogo non le riabilita.
            db.execute('CREATE TABLE IF NOT EXISTS excluded (key TEXT PRIMARY KEY)')
            # Versione 6: note sulle notti.
            db.execute('CREATE TABLE IF NOT EXISTS annotations (id TEXT PRIMARY KEY, night TEXT NOT NULL, '
                       'revision INTEGER NOT NULL, payload TEXT NOT NULL)')
            db.execute(f'PRAGMA user_version = {SCHEMA}')
        self.remove_temporary()
        # Resti di un salvataggio interrotto prima della nota.
        with self.transaction() as db:
            self.remove_unused(db, [file.name for file in self.media.iterdir() if file.is_file()])

    @contextmanager
    def transaction(self):
        with self.lock:
            self.db.execute('BEGIN IMMEDIATE')
            try:
                yield self.db
                self.db.execute('COMMIT')
            except BaseException:
                if self.db.in_transaction:
                    self.db.execute('ROLLBACK')
                raise

    def revision(self, db):
        row = db.execute('SELECT revision FROM meta').fetchone()
        return row[0] if row else 0

    def require(self, db, operation):
        row = db.execute('SELECT expected FROM pending WHERE operation = ?', (operation,)).fetchone()
        if not row:
            raise Refused(409, 'SUPERSEDED', 'Un altro import è iniziato: questo non è stato salvato.')
        return row[0]

    def remove_temporary(self):
        for file in self.sources.glob('.tmp-*'):
            file.unlink()

    def remove_unused(self, db, hashes):
        used = {media['sha256'] for row in db.execute('SELECT payload FROM annotations') for media in json.loads(row[0])['media']}
        for sha256 in set(hashes) - used:
            try:
                (self.media / sha256).unlink()
            except FileNotFoundError:
                pass

    def note(self, db, ident):
        row = db.execute('SELECT revision, payload FROM annotations WHERE id = ?', (ident,)).fetchone()
        return (row[0], json.loads(row[1])['media']) if row else (0, [])

    def annotations(self, night):
        with self.transaction() as db:
            rows = (db.execute('SELECT payload FROM annotations') if night is None
                    else db.execute('SELECT payload FROM annotations WHERE night = ?', (night,)))
            return '[' + ','.join(row[0] for row in rows) + ']'

    def save_annotation(self, expected, row):
        if not re.fullmatch(r'[0-9a-f-]{36}', row['id']) or not all(re.fullmatch(r'[0-9a-f]{64}', m['sha256']) for m in row['media']):
            raise ValueError('Nota non valida.')
        with self.lock:
            with self.transaction() as db:
                revision, before = self.note(db, row['id'])
                if expected != revision:
                    raise Refused(409, 'CONFLICT', 'La nota è cambiata nel frattempo.')
                if not db.execute('SELECT 1 FROM catalog WHERE key = ?', (row['night'],)).fetchone():
                    raise ValueError('Notte non presente nel catalogo.')
                for media in row['media']:
                    file = self.media / media['sha256']
                    if not file.is_file() or file.stat().st_size != media['size']:
                        raise Refused(409, 'MEDIA_LOST', 'Un allegato non è arrivato: riprova.')
                payload = json.dumps({**row, 'revision': revision + 1}, allow_nan=False, separators=(',', ':'))
                db.execute('INSERT OR REPLACE INTO annotations VALUES (?, ?, ?, ?)', (row['id'], row['night'], revision + 1, payload))
            # Solo a nota conclusa: ciò che ha tolto e che nessun'altra usa.
            with self.transaction() as db:
                self.remove_unused(db, [m['sha256'] for m in before])

    def remove_annotation(self, ident, expected):
        with self.lock:
            with self.transaction() as db:
                revision, before = self.note(db, ident)
                if not revision or expected != revision:
                    raise Refused(409, 'CONFLICT', 'La nota è cambiata nel frattempo.')
                db.execute('DELETE FROM annotations WHERE id = ?', (ident,))
            with self.transaction() as db:
                self.remove_unused(db, [m['sha256'] for m in before])

    @contextmanager
    def received(self, folder, body, sha256):
        """Il corpo in un file temporaneo verificato. Chi lo usa lo sposta al suo posto."""
        temporary = tempfile.NamedTemporaryFile(dir=folder, prefix='.tmp-', delete=False)
        try:
            digest, size = hashlib.sha256(), 0
            with temporary:
                for block in body:
                    temporary.write(block)
                    digest.update(block)
                    size += len(block)
                temporary.flush()
                os.fsync(temporary.fileno())
            if digest.hexdigest() != sha256:
                raise Refused(400, 'BAD_SOURCE', 'Il file ricevuto non corrisponde alla sua impronta.')
            yield temporary.name, size
        finally:
            try:
                os.unlink(temporary.name)
            except FileNotFoundError:
                pass

    def save_media(self, sha256, body):
        with self.received(self.media, body, sha256) as (temporary, _):
            with self.lock:
                os.replace(temporary, self.media / sha256)

    def forget(self, db, operation):
        hashes = [row[0] for row in db.execute('SELECT sha256 FROM sources WHERE operation = ?', (operation,))]
        db.execute('DELETE FROM sources WHERE operation = ?', (operation,))
        db.execute('DELETE FROM pending WHERE operation = ?', (operation,))
        for sha256 in hashes:
            if not db.execute('SELECT 1 FROM sources WHERE sha256 = ?', (sha256,)).fetchone():
                try:
                    (self.sources / sha256).unlink()
                except FileNotFoundError:
                    pass

    def status(self):
        with self.transaction() as db:
            device, serial = db.execute('SELECT device, serial FROM meta').fetchone() or ('', '')
            return {'app': 'sleep-guardian', 'version': SCHEMA, 'revision': self.revision(db), 'device': device,
                    'serial': serial, 'dataDir': str(self.folder), 'docker': Path('/.dockerenv').exists()}

    def saved(self):
        # Solo le versioni definitive: quelle dell'operazione aperta non contano.
        names = ('operation', 'path', 'name', 'size', 'sha256', 'reader', 'imported', 'revision', 'keys')
        with self.transaction() as db:
            rows = db.execute(f'SELECT {", ".join(names)} FROM sources '
                              'WHERE operation NOT IN (SELECT operation FROM pending)').fetchall()
        return [{**dict(zip(names, row)), 'keys': json.loads(row[-1])} for row in rows]

    def catalog(self, start, end):
        with self.transaction() as db:
            rows = db.execute('SELECT payload FROM catalog WHERE key >= ? AND key <= ? ORDER BY key', (start, end))
            return '[' + ','.join(row[0] for row in rows) + ']'

    def glasgow(self):
        with self.transaction() as db:
            rows = db.execute('SELECT payload FROM glasgow ORDER BY key')
            return '[' + ','.join(row[0] for row in rows) + ']'

    def save_glasgow(self, expected, result):
        payload = json.dumps(result, allow_nan=False, separators=(',', ':'))
        with self.transaction() as db:
            if expected != self.revision(db):
                raise Refused(409, 'CONFLICT', 'L\'archivio è cambiato nel frattempo.')
            if not db.execute('SELECT 1 FROM catalog WHERE key = ?', (result['key'],)).fetchone():
                raise ValueError('Notte non presente nel catalogo.')
            db.execute('INSERT OR REPLACE INTO glasgow VALUES (?, ?)', (result['key'], payload))

    def polar(self):
        with self.transaction() as db:
            rows = db.execute('SELECT payload FROM polar ORDER BY id')
            return '[' + ','.join(row[0] for row in rows) + ']'

    def put_polar(self, db, row):
        if not re.fullmatch(r'[0-9a-f]{64}', row['id']):
            raise ValueError('Registrazione non valida.')
        if not db.execute('SELECT 1 FROM catalog WHERE key = ?', (row['night'],)).fetchone():
            raise ValueError('Notte non presente nel catalogo.')
        db.execute('INSERT OR REPLACE INTO polar VALUES (?, ?)',
                   (row['id'], json.dumps(row, allow_nan=False, separators=(',', ':'))))

    def save_polar(self, expected, row):
        # Solo una registrazione che c'è già: le nuove entrano con i loro originali.
        with self.transaction() as db:
            if expected != self.revision(db):
                raise Refused(409, 'CONFLICT', 'L\'archivio è cambiato nel frattempo.')
            if not db.execute('SELECT 1 FROM polar WHERE id = ?', (row['id'],)).fetchone():
                raise ValueError('Registrazione non presente.')
            self.put_polar(db, row)
            db.execute('UPDATE meta SET revision = revision + 1')

    def excluded(self):
        with self.transaction() as db:
            return [row[0] for row in db.execute('SELECT key FROM excluded ORDER BY key')]

    def save_excluded(self, expected, key, excluded):
        if not re.fullmatch(r'\d{4}-\d{2}-\d{2}', key) or not isinstance(excluded, bool):
            raise ValueError('Richiesta non valida.')
        with self.transaction() as db:
            if expected != self.revision(db):
                raise Refused(409, 'CONFLICT', 'L\'archivio è cambiato nel frattempo.')
            table = 'catalog' if excluded else 'excluded'
            if not db.execute(f'SELECT 1 FROM {table} WHERE key = ?', (key,)).fetchone():
                raise ValueError('Notte non presente.')
            db.execute('INSERT OR IGNORE INTO excluded VALUES (?)' if excluded else 'DELETE FROM excluded WHERE key = ?', (key,))
            db.execute('UPDATE meta SET revision = revision + 1')

    def begin(self, expected, size):
        with self.transaction() as db:
            current = self.revision(db)
            if expected != current:
                raise Refused(409, 'CONFLICT', 'L\'archivio è cambiato nel frattempo.')
            # Resti di un import interrotto o superato. Le operazioni concluse non si toccano.
            for (operation,) in db.execute('SELECT operation FROM pending').fetchall():
                self.forget(db, operation)
            self.remove_temporary()
            if size > shutil.disk_usage(self.folder).free:
                raise no_space(size)
            operation = uuid.uuid4().hex
            db.execute('INSERT INTO pending VALUES (?, ?)', (operation, expected))
            return {'operation': operation}

    def save(self, operation, source, body):
        sha256 = source['sha256']
        with self.received(self.sources, body, sha256) as (temporary, size):
            with self.lock:
                # Prima il riferimento, poi il file: un arresto in mezzo non lascia originali sconosciuti.
                with self.transaction() as db:
                    revision = self.require(db, operation) + 1
                    db.execute('INSERT OR REPLACE INTO sources VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)',
                               (operation, source['path'], source['name'], size, sha256, source['reader'],
                                int(source['imported']), revision))
                os.replace(temporary, self.sources / sha256)

    def load(self, operation, path, at=None, length=None):
        with self.transaction() as db:
            row = db.execute('SELECT sha256 FROM sources WHERE operation = ? AND path = ?', (operation, path)).fetchone()
            if not row:
                self.require(db, operation)
                raise Refused(404, 'MISSING', 'Originale non trovato.')
            file = self.sources / row[0]
            if at is None and length is None:
                return file.read_bytes()
            at, length = int(at), int(length)
            if at < 0 or length < 0 or at + length > file.stat().st_size:
                raise ValueError('Tratto fuori dal file.')
            with file.open('rb') as stream:
                stream.seek(at)
                return stream.read(length)

    def commit(self, operation, request):
        nights, sources, stale = request['nights'], request['sources'], request.get('stale', [])
        day = re.compile(r'\d{4}-\d{2}-\d{2}')
        keys = [night['key'] for night in nights] + [key for source in sources for key in source['keys']] + stale
        if not sources or not all(day.fullmatch(key) for key in keys):
            raise ValueError('Conclusione incompleta.')
        with self.transaction() as db:
            expected = self.require(db, operation)
            if not request['expected'] == expected == self.revision(db):
                raise Refused(409, 'CONFLICT', 'L\'archivio è cambiato nel frattempo.')
            # Un archivio nuovo senza notti non esiste.
            if not expected and not nights:
                raise ValueError('Conclusione incompleta.')
            stored = {path: (sha256, size) for path, sha256, size in
                      db.execute('SELECT path, sha256, size FROM sources WHERE operation = ?', (operation,))}
            for source in sources:
                path = source['path']
                file = self.sources / stored[path][0] if path in stored else None
                if not file or not file.is_file() or file.stat().st_size != stored[path][1]:
                    raise Refused(409, 'MISSING', f'Originale mancante: {path}')
                db.execute('UPDATE sources SET keys = ? WHERE operation = ? AND path = ?',
                           (json.dumps(source['keys']), operation, path))
            # Un originale salvato ma non elencato resterebbe senza i suoi giorni.
            if db.execute('SELECT 1 FROM sources WHERE operation = ? AND keys IS NULL', (operation,)).fetchone():
                raise Refused(409, 'MISSING', 'Originali non elencati nella conclusione.')
            # Flusso cambiato: il risultato di prima non vale più.
            db.executemany('DELETE FROM glasgow WHERE key = ?', [(key,) for key in stale])
            for night in nights:
                db.execute('INSERT OR REPLACE INTO catalog VALUES (?, ?)',
                           (night['key'], json.dumps(night, allow_nan=False, separators=(',', ':'))))
            if 'polar' in request:
                self.put_polar(db, request['polar'])
            db.execute('INSERT OR REPLACE INTO meta VALUES (1, ?, ?, ?, ?, ?)',
                       (expected + 1, operation, str(request['device']), str(request['serial']), int(request['imported'])))
            db.execute('DELETE FROM pending')

    def discard(self, operation):
        with self.transaction() as db:
            # Solo l'operazione ancora aperta: quelle concluse o superate non si toccano.
            if db.execute('SELECT 1 FROM pending WHERE operation = ?', (operation,)).fetchone():
                self.forget(db, operation)


class Handler(BaseHTTPRequestHandler):
    timeout = 60
    store = None
    # Connessioni riusate: un import lungo fa migliaia di richieste.
    protocol_version = 'HTTP/1.1'
    # Intestazioni e corpo partono separati: senza questo ogni risposta può aspettare 40 ms.
    disable_nagle_algorithm = True

    def log_message(self, *args):
        pass

    def reply(self, status, data=b'', content_type='application/json', headers=()):
        self.send_response(status)
        for name, value in (('Content-Type', content_type), ('Content-Length', str(len(data))),
                            ('Content-Security-Policy', CSP), ('X-Content-Type-Options', 'nosniff'),
                            ('Referrer-Policy', 'no-referrer'), ('Cache-Control', 'no-store'), *headers):
            self.send_header(name, value)
        self.end_headers()
        self.wfile.write(data)

    def json(self, value, status=200):
        self.reply(status, json.dumps(value).encode())

    def body(self):
        while self.remaining:
            block = self.rfile.read(min(CHUNK, self.remaining))
            if not block:
                raise ValueError('Richiesta incompleta.')
            self.remaining -= len(block)
            yield block

    def request_json(self):
        return json.loads(b''.join(self.body()))

    def check(self):
        port = self.server.server_address[1]
        hosts = (f'localhost:{port}', f'127.0.0.1:{port}')
        if self.headers.get('Host') not in hosts:
            raise Refused(403, 'FORBIDDEN', 'Host non consentito.')
        if urlsplit(self.path).path.startswith('/api/') and self.headers.get('X-Sleep-Guardian') != '1':
            raise Refused(403, 'FORBIDDEN', 'Richiesta non consentita.')
        origin = self.headers.get('Origin')
        if self.command != 'GET' and origin is not None and origin not in [f'http://{host}' for host in hosts]:
            raise Refused(403, 'FORBIDDEN', 'Origine non consentita.')

    def route(self):
        url = urlsplit(self.path)
        query = {name: values[0] for name, values in parse_qs(url.query).items()}
        command, path = self.command, url.path
        if command == 'GET' and path == '/':
            return self.reply(302, headers=[('Location', '/app/')])
        if command == 'GET' and path in FILES:
            return self.reply(200, FILES[path].read_bytes(), TYPES[FILES[path].suffix])
        if command == 'GET' and path == '/api/status':
            return self.json(self.store.status())
        if command == 'GET' and path == '/api/catalog':
            return self.reply(200, self.store.catalog(query.get('from', ''), query.get('to', '9999')).encode())
        if command == 'GET' and path == '/api/sources':
            return self.json(self.store.saved())
        if command == 'GET' and path == '/api/glasgow':
            return self.reply(200, self.store.glasgow().encode())
        if command == 'POST' and path == '/api/glasgow':
            request = self.request_json()
            self.store.save_glasgow(request['expected'], request['result'])
            return self.json({})
        if command == 'GET' and path == '/api/polar':
            return self.reply(200, self.store.polar().encode())
        if command == 'POST' and path == '/api/polar':
            request = self.request_json()
            self.store.save_polar(request['expected'], request['row'])
            return self.json({})
        if command == 'GET' and path == '/api/excluded':
            return self.json(self.store.excluded())
        if command == 'POST' and path == '/api/excluded':
            request = self.request_json()
            self.store.save_excluded(request['expected'], request['key'], request['excluded'])
            return self.json({})
        if command == 'GET' and path == '/api/annotations':
            return self.reply(200, self.store.annotations(query.get('night')).encode())
        if command == 'POST' and path == '/api/annotations':
            request = self.request_json()
            self.store.save_annotation(request['expected'], request['row'])
            return self.json({})
        match = re.fullmatch(r'/api/annotations/([0-9a-f-]{36})', path)
        if match and command == 'DELETE':
            self.store.remove_annotation(match.group(1), int(query['expected']))
            return self.json({})
        match = re.fullmatch(r'/api/media/([0-9a-f]{64})', path)
        if match and command == 'PUT':
            self.store.save_media(match.group(1), self.body())
            return self.json({})
        if match and command == 'GET':
            file = self.store.media / match.group(1)
            if not file.is_file():
                raise Refused(404, 'MEDIA_LOST', 'L\'allegato non è più disponibile.')
            return self.reply(200, file.read_bytes(), 'application/octet-stream')
        if command == 'POST' and path == '/api/import':
            request = self.request_json()
            return self.json(self.store.begin(request['expected'], request['size']))
        match = re.fullmatch(r'/api/import/([0-9a-f]{32})(/source|/commit)?', path)
        if match:
            operation, part = match.groups()
            if command == 'PUT' and part == '/source':
                self.store.save(operation, query, self.body())
                return self.json({})
            if command == 'GET' and part == '/source':
                return self.reply(200, self.store.load(operation, query['path'], query.get('at'), query.get('length')),
                                  'application/octet-stream')
            if command == 'POST' and part == '/commit':
                self.store.commit(operation, self.request_json())
                return self.json({})
            if command == 'DELETE' and not part:
                self.store.discard(operation)
                return self.json({})
        raise Refused(404, 'NOT_FOUND', 'Non trovato.')

    def handle_request(self):
        self.remaining = 0
        try:
            length = int(self.headers.get('Content-Length') or 0)
            media = urlsplit(self.path).path.startswith('/api/media/')
            limit = (MEDIA_LIMIT if media else SOURCE_LIMIT) if self.command == 'PUT' else JSON_LIMIT
            if not 0 <= length <= limit:
                self.close_connection = True
                return self.json({'code': 'TOO_LARGE', 'message': 'Richiesta troppo grande.'}, 413)
            self.remaining = length
            try:
                self.check()
                self.route()
            except Refused as error:
                self.fail(error)
            except (OSError, sqlite3.Error) as error:
                full = getattr(error, 'errno', None) in (errno.ENOSPC, errno.EDQUOT) or 'disk is full' in str(error)
                self.fail(no_space() if full else Refused(500, 'SERVER', f'Errore del server: {error}'))
        except (ValueError, KeyError, TypeError, RecursionError) as error:
            self.close_connection = True
            self.fail(Refused(400, 'BAD_REQUEST', str(error)))
        # Byte non letti verrebbero scambiati per la richiesta successiva.
        if self.remaining or self.headers.get('Transfer-Encoding'):
            self.close_connection = True

    def fail(self, error):
        # Chi invia legge la risposta solo dopo aver finito di spedire.
        try:
            for _ in self.body():
                pass
        except (ValueError, OSError):
            pass
        self.json({'code': error.code, 'message': str(error)}, error.status)

    do_GET = do_POST = do_PUT = do_DELETE = handle_request


def main():
    parser = argparse.ArgumentParser(description='Sleep Guardian, server locale.')
    parser.add_argument('--port', type=int, default=8766)
    parser.add_argument('--bind', choices=['127.0.0.1', '0.0.0.0'], default='127.0.0.1')
    parser.add_argument('--data-dir', default='~/Library/Application Support/SleepGuardian')
    parser.add_argument('--allow-unencrypted', action='store_true', help='solo per le prove con dati sintetici')
    args = parser.parse_args()
    if args.bind != '127.0.0.1' and not Path('/.dockerenv').exists():
        sys.exit('L\'ascolto su tutte le interfacce è consentito solo dentro Docker.')
    folder = Path(args.data_dir).expanduser().resolve()
    check_folder(folder)
    if not args.allow_unencrypted:
        check_encryption()
    Handler.store = Store(folder)
    try:
        server = ThreadingHTTPServer((args.bind, args.port), Handler)
    except OSError as error:
        sys.exit(f'Porta {args.port} non disponibile, forse Sleep Guardian è già avviato: {error}')
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(0))
    print(f'Sleep Guardian: http://localhost:{server.server_address[1]}/app/\nDati: {folder}\n'
          'Lascia aperta questa finestra. Per chiudere premi Ctrl+C.', flush=True)
    try:
        server.serve_forever()
    except KeyboardInterrupt:
        print('\nSleep Guardian chiuso.')


if __name__ == '__main__':
    main()
