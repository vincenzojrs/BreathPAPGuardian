#!/usr/bin/env python3
# SPDX-License-Identifier: GPL-3.0-or-later
"""Controlla una registrazione nel formato di scambio dei sensori (ADR 0004).

python3 tools/validate_sensor.py <cartella|zip>
Esce con 0 se è valida, altrimenti con 1 e scrive un problema per riga.
"""
import hashlib
import io
import json
import re
import sys
import zipfile
import zoneinfo
from pathlib import Path

NUMBER = re.compile(r'[+-]?(\d+(\.\d*)?|\.\d+)([eE][+-]?\d+)?\Z', re.ASCII)
INTEGER = re.compile(r'-?\d+\Z', re.ASCII)
SHOWN = 20
LIMIT = 128 * 1024 * 1024
# Come il lettore dell'app: oltre il 2100 un istante è un errore di scrittura.
MAX_NS = 4_100_000_000 * 1_000_000_000
# Canali regolari: byte per campione.
DTYPES = {'int16': 2, 'uint16': 2, 'int32': 4, 'float32': 4, 'float64': 8}


def is_name(value):
    return isinstance(value, str) and value not in ('', '.', '..') and '/' not in value and '\\' not in value


def table(data, required, optional, check, problems, where):
    """Controlla un CSV. Restituisce il numero di righe di dati."""
    try:
        text = data.decode('utf-8-sig')
    except UnicodeDecodeError:
        problems.append(f'{where}: non è UTF-8')
        return None
    header, count, found = None, 0, []
    for number, line in enumerate(io.StringIO(text, newline=None), 1):
        line = line.rstrip('\n')
        if not line or line.startswith('#'):
            continue
        # Come il lettore dell'app: una virgola tra virgolette separa lo stesso.
        row = [f[1:-1] if len(f) > 1 and f[0] == f[-1] == '"' else f for f in line.split(',')]
        if header is None:
            header = row
            if len(set(row)) != len(row) or not set(required) <= set(row) or set(row) - set(required) - set(optional):
                problems.append(f'{where}: colonne attese {",".join(required)}, facoltative {",".join(optional)}')
                return None
            continue
        count += 1
        if len(row) != len(header):
            found.append(f'riga {number}: numero di colonne errato')
            continue
        message = check(dict(zip(header, row)))
        if message:
            found.append(f'riga {number}: {message}')
    if header is None:
        problems.append(f'{where}: manca l\'intestazione')
        return None
    problems.extend(f'{where} {message}' for message in found[:SHOWN])
    if len(found) > SHOWN:
        problems.append(f'{where}: altri {len(found) - SHOWN} problemi')
    return count


def series_check():
    last = [None]

    def check(row):
        stamp = row['timestamp_unix_ns']
        if not INTEGER.match(stamp):
            return 'il tempo non è un intero in nanosecondi'
        if abs(int(stamp)) >= MAX_NS:
            return 'il tempo è fuori dall\'intervallo ammesso'
        if last[0] is not None and int(stamp) < last[0]:
            return 'il tempo torna indietro'
        last[0] = int(stamp)
        if row['value'] and not NUMBER.match(row['value']):
            return 'il valore non è un numero'
        if row.get('quality', '') not in ('', '0', '1'):
            return 'la qualità è 0 oppure 1'
    return check


def event_check(row):
    start, end = row['start_unix_ns'], row.get('end_unix_ns', '')
    if not INTEGER.match(start) or (end and not INTEGER.match(end)):
        return 'il tempo non è un intero in nanosecondi'
    if any(abs(int(n)) >= MAX_NS for n in (start, end or start)):
        return 'il tempo è fuori dall\'intervallo ammesso'
    if end and int(end) < int(start):
        return 'la fine viene prima dell\'inizio'
    if not row['type']:
        return 'manca il tipo'


def part(files, entry, required, optional, check, problems, where):
    """Un file citato dal manifest: percorso, impronta, contenuto e numero di righe."""
    if not isinstance(entry, dict) or not is_name(entry.get('path')):
        problems.append(f'{where}: percorso non valido (un nome di file, senza cartelle)')
        return
    where = entry['path']
    data = files.get(where)
    if data is None:
        problems.append(f'{where}: file mancante')
        return
    data = data()
    if hashlib.sha256(data).hexdigest() != entry.get('sha256'):
        problems.append(f'{where}: l\'impronta sha256 non corrisponde')
    count = table(data, required, optional, check, problems, where)
    if count is not None and count != entry.get('rows'):
        problems.append(f'{where}: attese {entry.get("rows")} righe, trovate {count}')


def whole(value):
    # Come il lettore dell'app: 1000.0 è un intero, oltre 2^53 non lo è con certezza.
    return type(value) in (int, float) and 0 < value < 2 ** 53 and value == int(value)


def regular(files, channel, problems, where):
    """Un canale regolare: tipo, frequenza e tratti binari in ordine di tempo."""
    dtype, rate = channel.get('dtype'), channel.get('rate')
    size = DTYPES.get(dtype) if isinstance(dtype, str) else None
    if size is None:
        problems.append(f'{where}: dtype è uno tra {", ".join(DTYPES)}')
    if not (isinstance(rate, dict) and whole(rate.get('num')) and whole(rate.get('den'))):
        problems.append(f'{where}: rate è una frazione {{"num":…,"den":…}} di interi positivi')
        rate = None
    entries = channel.get('files')
    if not isinstance(entries, list) or not entries:
        problems.append(f'{where}: manca l\'elenco dei file')
        return
    # Inizio e campioni del tratto precedente.
    previous = None
    for entry in entries:
        if not isinstance(entry, dict) or not is_name(entry.get('path')):
            problems.append(f'{where}: percorso non valido (un nome di file, senza cartelle)')
            continue
        path, count, start = entry['path'], entry.get('count'), str(entry.get('start_unix_ns', ''))
        if not whole(count):
            problems.append(f'{path}: count è un intero positivo')
            continue
        if not isinstance(entry.get('start_unix_ns'), str) or not INTEGER.match(start) or abs(int(start)) >= MAX_NS:
            problems.append(f'{path}: start_unix_ns è un intero in nanosecondi, scritto come stringa')
            continue
        start = int(start)
        if previous and rate and (start - previous[0]) * int(rate['num']) < (previous[1] - 1) * int(rate['den']) * 1_000_000_000:
            problems.append(f'{path}: i tratti si sovrappongono o non sono in ordine di tempo')
        previous = (start, int(count))
        data = files.get(path)
        if data is None:
            problems.append(f'{path}: file mancante')
            continue
        data = data()
        if hashlib.sha256(data).hexdigest() != entry.get('sha256'):
            problems.append(f'{path}: l\'impronta sha256 non corrisponde')
        elif size and len(data) != int(count) * size:
            problems.append(f'{path}: attesi {int(count) * size} byte, trovati {len(data)}')


def validate(files):
    """files: {nome: funzione che ne restituisce i byte} -> elenco dei problemi."""
    if 'manifest.json' not in files:
        return ['manifest.json: file mancante']
    try:
        manifest = json.loads(files['manifest.json']().decode('utf-8-sig'))
    except ValueError:
        return ['manifest.json: non è JSON valido']
    if not isinstance(manifest, dict) or manifest.get('format') != 'sleep-guardian-sensor':
        return ['manifest.json: non è un manifest di Sleep Guardian']
    if manifest.get('version') != 1:
        return ['manifest.json: versione non supportata']
    problems = []
    if not re.match(r'[A-Za-z0-9._-]{1,100}\Z', str(manifest.get('id', ''))):
        problems.append('manifest.json: id mancante o non valido')
    try:
        zoneinfo.ZoneInfo(manifest['time_zone'])
    except Exception:
        problems.append('manifest.json: time_zone mancante o sconosciuto')
    if not INTEGER.match(str(manifest.get('applied_shift_ns', '0'))):
        problems.append('manifest.json: applied_shift_ns non è un intero')
    channels = manifest.get('channels')
    if not isinstance(channels, list) or not channels or not all(isinstance(c, dict) for c in channels):
        return problems + ['manifest.json: manca l\'elenco dei canali']
    idents = [c.get('id') for c in channels]
    if len(set(map(str, idents))) != len(idents) or not all(idents):
        problems.append('manifest.json: ogni canale ha un id diverso')
    for channel in channels:
        where = f'canale {channel.get("id")}'
        if not isinstance(channel.get('name'), str) or not channel['name'] or not isinstance(channel.get('unit'), str):
            problems.append(f'{where}: mancano name o unit')
        rate, valid = channel.get('rate_hz'), channel.get('valid_range')
        if rate is not None and not (isinstance(rate, (int, float)) and rate > 0):
            problems.append(f'{where}: rate_hz è un numero positivo')
        if valid is not None and not (isinstance(valid, list) and len(valid) == 2
                                      and all(type(v) in (int, float) for v in valid) and valid[0] < valid[1]):
            problems.append(f'{where}: valid_range è [minimo, massimo]')
        if channel.get('kind') == 'regular':
            regular(files, channel, problems, where)
            continue
        if channel.get('kind') != 'series':
            problems.append(f'{where}: tipo {channel.get("kind")} non ancora supportato')
            continue
        entries = channel.get('files')
        if not isinstance(entries, list) or not entries:
            problems.append(f'{where}: manca l\'elenco dei file')
            continue
        # L'ordine dei tempi vale per tutto il canale, anche tra un file e l'altro.
        check = series_check()
        for entry in entries:
            part(files, entry, ('timestamp_unix_ns', 'value'), ('quality',), check, problems, where)
    if 'events' in manifest:
        part(files, manifest['events'], ('start_unix_ns', 'type'), ('end_unix_ns', 'value', 'quality', 'segment'),
             event_check, problems, 'events')
    return problems


def open_files(path):
    if path.is_dir():
        return {f.name: f.read_bytes for f in path.iterdir() if f.is_file()}
    archive = zipfile.ZipFile(path)
    return {name: (lambda n=name: archive.read(n)) for name in archive.namelist() if not name.endswith('/')}


def main():
    if len(sys.argv) != 2:
        sys.exit('Uso: python3 tools/validate_sensor.py <cartella|zip>')
    try:
        files = open_files(Path(sys.argv[1]))
        total = sum(len(read()) for read in files.values())
        problems = [f'La registrazione supera {LIMIT // 1048576} MB'] if total > LIMIT else validate(files)
    except (OSError, zipfile.BadZipFile) as error:
        problems = [f'{sys.argv[1]}: {error}']
    print('\n'.join(problems) or 'valido')
    sys.exit(1 if problems else 0)


if __name__ == '__main__':
    main()
