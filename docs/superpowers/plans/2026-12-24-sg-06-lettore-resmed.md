# SG-06 · Lettore ResMed e notti: piano di implementazione

> **Per gli agenti:** eseguire un task alla volta con `tdd` e `ponytail`, secondo l'esecuzione concordata (`subagent-driven-development` oppure `executing-plans`).

**Obiettivo:** il motore nuovo legge i file ResMed e costruisce le stesse notti della v1.

**Architettura:** due moduli puri in `engine/`, copiati da `web/core.js` di `origin/legacy/portable` e ridotti alla parte ResMed. Forma di ingresso e di uscita identica alla v1, così il confronto è diretto e la migrazione non converte nulla.

**Strumenti:** Node 22, `node:test`. Nessuna dipendenza nuova.

**Specifica:** [specifica di prodotto](../specs/2026-12-22-sleep-guardian-2.md#regole-invarianti-dei-dati) · issue #23.

## Scelte da approvare

1. Moduli ES (`import`/`export`), con `engine/package.json` che contiene `{"type": "module"}`. Test e strumenti esistenti restano invariati e li caricano con `require`.
2. Solo ResMed. I rami Philips di `buildNights` (sessioni, coperture, intervalli `step`) li aggiunge SG-07 insieme ai loro test.
3. Restano fuori: statistiche (`stats`, `episodes`, SG-11), cancellazione di una notte (SG-20), importazione, file sostituiti, ZIP e conteggio dei file vuoti saltati (SG-14), conteggio degli eventi mostrato (SG-17).

## Vincoli

- Stessi segmenti, unità, riepiloghi STR e confini del giorno terapeutico della v1, inclusi i file con sola intestazione.
- Giorno terapeutico: dalle 12 locali del dispositivo alle 12 successive, estremo finale escluso.
- Nessuna correzione di comportamento durante la copia: una stranezza trovata si segnala al proprietario.
- Solo dati sintetici. Risultati attesi scritti a mano nel test.
- File nuovi con `SPDX-License-Identifier: GPL-3.0-or-later`. Testi in italiano, trattino `-`, niente emoji.
- Errori del lettore: stessi testi inglesi della v1.

## Casi da controllare in revisione

- File troncato o con dimensione incoerente: errore, mai notti parziali silenziose (Task 1).
- Stesso file ricresciuto, stesso inizio: vince quello importato dopo, senza campioni doppi (Task 2).
- Due file sovrapposti: il secondo è tagliato, l'uso non conta due volte (Task 2).
- Segnale a 0,5 Hz che attraversa le 12 fuori griglia: nessun campione perso o ripetuto (Task 2).
- STR con giorno a -1: nessuna notte inventata (Task 2).

## Punti di test da confermare

Solo le funzioni esportate: `readEDF`, `readTags`, `nightKey`, `unionIntervals`, `buildNights`. In più, in locale, il confronto campione per campione con la v1. Il confronto in CI resta a SG-10.

---

## Task 1: lettore EDF

**File:** `engine/package.json`, `engine/edf.js`, `tests/edf.test.js`.

**Produce:**
- `readEDF(buffer: ArrayBuffer, name: string) -> {name, start, duration, recordDuration, records, summary, signals, events}`, dove `signals` è `[{label, unit, dt, start, values: Float64Array, name, samplesPerRecord}]` ed `events` è `[{time, duration, text}]`
- `readTags(buffer: ArrayBuffer) -> object`, le righe `#CHIAVE valore` di `Identification.tgt` (in v1 stanno in `app.js`)

- [ ] Portare gli otto test del lettore da `tests/edf-empty.test.js` della v1. I due che provano `ingest` di `app.js` passano a SG-14.
- [ ] Aggiungere:

```js
test('un EVE riporta istanti, durate e testi', () => {
  const start = Date.UTC(2026, 11, 20, 22);
  const p = readEDF(buffer(writeEVE({start, events: [{onset: 600, duration: 12, text: 'Obstructive apnea'}]})), 'x_EVE.edf');
  assert.deepEqual(p.events, [{time: start + 600000, duration: 12, text: 'Obstructive apnea'}]);
});
test('nello STR il valore grezzo -1 è assente, altrove è un numero', () => {
  const data = writeEDF({start: 0, recordSeconds: 60, signals: [{label: 'x', unit: '', samples: 1, values: [-0.01]}]});
  assert.ok(Number.isNaN(readEDF(buffer(data), 'STR.edf').signals[0].values[0]));
  assert.equal(readEDF(buffer(data), 'x_PLD.edf').signals[0].values[0], -0.01);
});
test('Identification.tgt dà le sue etichette', () => {
  assert.deepEqual(readTags(buffer(Buffer.from('#SRN 123\r\n#PNA AirSense_10\r\n'))), {SRN: '123', PNA: 'AirSense_10'});
});
```

`buffer(data)` restituisce l'`ArrayBuffer` dei soli byte di `data`, come in `tools/check-v1.js`.

- [ ] `node --test tests/*.test.js`: fallisce per modulo mancante.
- [ ] Copiare `readEDF` e l'espressione regolare dei `.tgt`.
- [ ] Test verdi, commit `feat: read ResMed EDF files (SG-06)`.

## Task 2: notti

**File:** `engine/nights.js`, `tests/nights.test.js`.

**Consuma:** `readEDF`, `readTags`.

**Produce:**
- `nightKey(ms: number) -> 'YYYY-MM-DD'`
- `unionIntervals(intervals) -> intervals`
- `buildNights(files: [{path, imported, parsed?, tags?}]) -> {nights, device, identity, rawSettings}`. Ogni notte: `{key, device, channels, events, summary, settings, intervals, usage, origin, end}`, più i campi vuoti della v1 (`sessionSettings`, `eventCoverage`) solo se servono al confronto

- [ ] Prove rosse sulla notte campione (`sampleNight()`):
  - chiavi `['2026-12-19', '2026-12-20']`
  - `2026-12-19`: nessun canale, `usage` 4, `summary.Duration` 240, `settings` `{Mode: 7, 'S.AV.EPAP': 6, 'S.AV.MinPS': 3, 'S.AV.MaxPS': 12}`
  - `2026-12-20`: `usage` 3, tre intervalli che iniziano alle 22:00, 23:15, 01:00 e durano 3.600, 5.400, 1.800 s, 10 eventi, `Flow.40ms` in `L/s`, `Press.2s` con tre segmenti di valore 6, 8, 10, nessun `Pulse.1s` né `SpO2.1s`
  - con `missing: 'brp'`: `usage` 1.5, `Press.2s` invariato
- [ ] Prove rosse sui confini, con file costruiti da `writeEDF`:
  - 60 s a 25 Hz dalle 11:59:30 del 2026-12-20: 750 campioni in `2026-12-19`, 750 in `2026-12-20`
  - segnale a 0,5 Hz dalle 11:59:59: un campione in `2026-12-19`, il resto in `2026-12-20`, totale invariato
  - un evento alle 12:00:00 esatte sta nel giorno nuovo, `Recording starts` è ignorato
  - stesso inizio, 60 s con `imported: 1` e 120 s con `imported: 2`: un solo segmento di 120 s, anche invertendo l'ordine della lista
  - due file di 60 s sfalsati di 30 s: 90 s in totale
  - STR di due giorni con `Duration` `[-0.01, 100]`: una sola notte
  - `tags: {PNA: 'AirSense_10'}`: `device` vale `AirSense 10`, senza tag vale `PAP`
- [ ] Copiare `nightKey`, `unionIntervals` e la parte ResMed di `buildNights`. Verifica: test verdi.
- [ ] Commit `feat: build ResMed nights (SG-06)`.

## Task 3: confronto con la v1 e documenti

**File:** `tools/check-v1.js`, `README.md`.

- [ ] In `check-v1.js`, sugli stessi file (notte completa, senza BRP e i casi di confine del Task 2), `assert.deepStrictEqual` fra `buildNights` della v1 e del motore, campioni compresi. Se il confronto fallisce solo per campi Philips vuoti, tenerli nel motore.
- [ ] Verifica: `node tools/check-v1.js` stampa `v1: risultati attesi confermati`.
- [ ] README: una riga che dice cosa contiene `engine/`.
- [ ] `verification-before-completion`, revisione indipendente sul commit finale, PR che chiude #23.

## Ritorno

La PR aggiunge solo codice non ancora usato dall'app: si annulla con un revert, senza dati da convertire.
