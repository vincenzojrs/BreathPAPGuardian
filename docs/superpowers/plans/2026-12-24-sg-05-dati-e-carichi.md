# SG-05 · Notte sintetica e carichi: piano di implementazione

> **Per gli agenti:** eseguire un task alla volta con `tdd` e `ponytail`, secondo l'esecuzione concordata (`subagent-driven-development` oppure `executing-plans`).

**Obiettivo:** dati finti con risultati noti in anticipo e le misure della v1 su 30, 365, 730 e 1.825 notti.

**Architettura:** ogni campione è una funzione pura di notte, segnale e indice, così file fisici e finestre su richiesta nascono dalla stessa definizione. Un generatore scrive i file nei formati che la v1 legge. Uno script avvia la v1 estratta da `legacy/portable` e la guida con Chromium, senza modificarla.

**Strumenti:** Node 22, `node:test`, Playwright (solo sviluppo), `server.py` della v1.

**Specifica:** [specifica di prodotto](../specs/2026-12-22-sleep-guardian-2.md) · [verifiche e misure](2026-12-22-engineering.md#verifiche-e-misure) · issue #22.

## Decisioni del proprietario (2026-12-24)

1. Misure con il Chromium di Playwright.
2. Playwright come sola dipendenza di sviluppo, versione fissata, fuori da CI e app.
3. Mac di riferimento: Mac mini `Mac16,11`, Apple M4 Pro, 24 GB.
4. Notti di durata intera. Se la v1 non regge un carico, il limite è il risultato.
5. PAP in ogni notte. Polar con ECG solo nelle 10 più recenti. EMG a 1 kHz generato senza riferimento v1.

## Vincoli

- Solo dati sintetici. Nessun percorso, hash, testo o dato personale reale.
- I file generati stanno fuori dalla repo. `.gitignore` vieta già `*.edf`, `*.csv`, `session.json`: non si allenta.
- I risultati attesi sono numeri scritti a mano nel test, ricavati dalle formule. Mai calcolati dal lettore sotto prova.
- `node --test tests/*.test.js` gira senza `npm install`.
- La v1 non si modifica. La si legge con `git archive origin/legacy/portable`.
- Testi in italiano, trattino `-`, niente emoji.

## Casi da controllare in revisione

- La v1 risponde senza errori ma lascia un grafico vuoto (canvas troppo largo): la misura deve segnare "non disegnato", non un tempo.
- Una prova supera il tempo massimo o la memoria: il rapporto la riporta come limite e lo script passa alla successiva.
- La cartella di destinazione contiene già file: il generatore si rifiuta di scrivere.
- Lo stesso comando ripetuto produce file identici byte per byte.
- Due prove "a cache vuota" consecutive partono davvero da zero: nessuna riusa l'archivio dell'altra.

## Punti di test da confermare

Si prova ai confini di `tests/synthetic/` (file e valori prodotti) e, in locale, leggendo la notte campione con `web/core.js` della v1. Lo script di misura ha un solo controllo automatico: il riconoscimento di un grafico vuoto.

## La notte campione

| Parte | Contenuto | Risultato atteso |
|---|---|---|
| PAP | 3 tratti (BRP, PLD, SAD) di 3.600, 5.400 e 1.800 s. SAD senza misure valide | 3,0 ore di uso |
| Pressione | `Press.2s` costante per tratto: 6, 8, 10 cmH2O | min 6, mediana 8, p95 10, media 23/3 |
| Flusso | Onda quadra di ±0,5 L/s, periodo 4 s | min -30, max 30, media 0 L/min |
| Perdite | `Leak.2s` fissa a 0,1 L/s | media 6 L/min |
| Eventi | Un EVE con 4 apnee e 6 ipopnee | 4 e 6, indice 10/3 per ora |
| STR | Uno, con la notte campione e la precedente con solo riepilogo | 2 notti, la seconda senza segnali |
| Polar | 9 frammenti per ciascuno dei 6 tipi (ecg, hr, rr, hrv, events, clock), 60 s l'uno, HR fissa a 60 | 54 CSV, FC media 60 |
| Note | 4 titoli con JPEG, note vuote, un audio WAV e un video WebM | 4 marcatori, contenuti identici byte per byte |
| Frammento mancante PAP | Senza il secondo BRP | 1,5 ore di uso, statistiche di `Press.2s` invariate |
| Frammento mancante Polar | Senza `004_ecg.csv` | un vuoto di 60 s nell'ECG, gli altri 8 tratti invariati |
| Ora legale | Sessione Polar a cavallo del 2026-10-25, `Europe/Rome` | la v1 la rifiuta: linea del tempo non monotona |

**Lettura da confermare.** Il piano dice "54 CSV logici su 59 file fisici". Lo leggo così: 54 CSV, più `session.json` e i 4 JPEG.

I "due record derivati" sono i file `_retained_` che la v1 crea cancellando una notte che condivide lo STR: servono a SG-20 e SG-29, qui si ottengono eseguendo quella cancellazione sulla v1.

## File

| File | Compito |
|---|---|
| `tests/synthetic/signals.js` | Valori deterministici, catalogo di N notti |
| `tests/synthetic/edf.js` | Scrittura di BRP, PLD, SAD, EVE, STR |
| `tests/synthetic/polar.js` | Scrittura di `session.json` e CSV |
| `tests/synthetic/sample-night.js` | La notte campione e le sue varianti |
| `tests/synthetic/media.js` | JPEG, WAV, WebM minimi e i marcatori |
| `tests/synthetic/philips.js` | Copia di `philips-fixtures.js` della v1, con intestazione e provenienza, per la sessione a copertura parziale |
| `tests/synthetic.test.js` | Prove dei generatori |
| `tools/generate.js` | `node tools/generate.js <cartella> <notti>` |
| `tools/check-v1.js` | Legge la notte campione con la v1 e confronta i risultati attesi |
| `tools/bench-v1.js` | Misure sulla v1 |
| `docs/benchmarks/2026-12-v1.md`, `.json` | Rapporto e misure grezze |
| `package.json`, `package-lock.json`, `.gitignore` | Playwright e `node_modules/` |

---

## Task 1: segnali e catalogo

**File:** `tests/synthetic/signals.js`, `tests/synthetic.test.js`.

**Produce:**
- `sample(night, signal, index) -> number`, con `night` numero da 0 e `signal` etichetta EDF, `ecg` o `emg`
- `window(night, signal, from, count) -> Float64Array`
- `catalog(n) -> [{key: 'YYYY-MM-DD', segments: [{start: ms, seconds}]}]`, ultima notte 2026-12-20, giorni consecutivi

- [ ] Prova rossa:

```js
test('una finestra coincide con i singoli campioni', () => {
  assert.deepEqual([...S.window(3, 'Flow.40ms', 100, 4)], [100, 101, 102, 103].map(i => S.sample(3, 'Flow.40ms', i)));
});
test('il flusso è un\'onda quadra di periodo 4 s', () => {
  assert.equal(S.sample(0, 'Flow.40ms', 0), 0.5);
  assert.equal(S.sample(0, 'Flow.40ms', 50), -0.5);
});
test('il catalogo quinquennale finisce il 2026-12-20', () => {
  const c = S.catalog(1825);
  assert.equal(c.length, 1825);
  assert.equal(c.at(-1).key, '2026-12-20');
  assert.equal(new Set(c.map(n => n.key)).size, 1825);
});
```

- [ ] `node --test tests/*.test.js`: fallisce per modulo mancante.
- [ ] Implementare. Le notti del catalogo hanno 8 ore di uso. L'EMG è `Int16`, 1.000 campioni al secondo.
- [ ] Test verdi, commit `test: add deterministic synthetic signals (SG-05)`.

## Task 2: file ResMed e notte campione PAP

**File:** `tests/synthetic/edf.js`, `tests/synthetic/sample-night.js`, `tools/check-v1.js`.

**Produce:**
- `writeEDF({start, recordSeconds, signals: [{label, unit, pmin, pmax, dmin, dmax, values}]}) -> Buffer`
- `writeEVE({start, events: [{onset, duration, text}]}) -> Buffer`
- `sampleNight({missing} = {}) -> [{path, data: Buffer}]`, `missing` vale `'brp'` o `'ecg'`

- [ ] Prova rossa: l'intestazione dichiara `256 + 256 * segnali` byte, la dimensione è intestazione più record, ci sono 3 BRP, 3 PLD, 3 SAD, 1 EVE, 1 STR, e con `missing: 'brp'` i BRP sono 2.

```js
test('la notte campione ha i file previsti', () => {
  const names = sampleNight().map(f => f.path);
  for (const [kind, n] of [['BRP', 3], ['PLD', 3], ['SAD', 3], ['EVE', 1]])
    assert.equal(names.filter(p => p.endsWith(`_${kind}.edf`)).length, n, kind);
  assert.equal(names.filter(p => p === 'STR.edf').length, 1);
  assert.equal(sampleNight({missing: 'brp'}).filter(f => f.path.endsWith('_BRP.edf')).length, 2);
});
```

- [ ] Scrivere `tools/check-v1.js` con i valori della tabella, letti con `readEDF`, `buildNights`, `stats` della v1. Eseguirlo: deve fallire.
- [ ] Implementare. Record da 60 s, scala a passi esatti di 0,01, percorsi `DATALOG/AAAAMMGG/AAAAMMGG_HHMMSS_TIPO.edf`.
- [ ] Test verdi e `node tools/check-v1.js` senza differenze, anche sulla variante senza BRP. Commit.

## Task 3: Polar

**File:** `tests/synthetic/polar.js`, estende `sample-night.js` e `check-v1.js`.

**Produce:** `writePolar({night, start, fragments, fragmentSeconds, timeZone}) -> [{path, data}]`.

- [ ] Prova rossa: 54 CSV più `session.json`, tempi in ns interi crescenti, `004_ecg.csv` assente con `missing: 'ecg'`.
- [ ] Implementare con le colonne che `web/polar.js` richiede. ECG a 130 Hz.
- [ ] `check-v1.js`: FC media 60, 9 tratti ECG, 8 senza il frammento, rifiuto della sessione sull'ora legale.
- [ ] Test verdi, commit.

## Task 4: note, media e Philips

**File:** `tests/synthetic/media.js`, `tests/synthetic/philips.js`.

**Produce:** `markers(night) -> [{time, title, note, media: [{name, type, data}]}]`.

- [ ] Prova rossa: 4 marcatori con JPEG (inizio `FF D8 FF`), almeno uno con nota vuota, un WAV (`RIFF`) e un WebM (`1A 45 DF A3`).
- [ ] Implementare. WAV generato dal codice. JPEG e WebM minimi come costanti base64.
- [ ] Copiare la fixture Philips della v1 e provare che la v1 la segnala a copertura parziale in `check-v1.js`.
- [ ] Test verdi, commit.

## Task 5: generatore dei carichi

**File:** `tools/generate.js`.

**Produce:** `node tools/generate.js <cartella> <notti>` scrive `pap/`, `polar/<data>/` per le 10 notti più recenti, `emg/` (una notte, `Int16` più un JSON con frequenza e inizio, formato solo di prova: quello vero si decide in SG-22).

- [ ] Prova rossa: con 2 notti i file si generano due volte identici, e una cartella non vuota o interna alla repo viene rifiutata.
- [ ] Implementare scrivendo una notte alla volta.
- [ ] Generare 30 notti e annotare dimensione e tempo. Commit.

## Task 6: script di misura

**File:** `tools/bench-v1.js`, `package.json`, `package-lock.json`, `.gitignore`.

**Produce:** `node tools/bench-v1.js <cartella dati> <file risultati.json>`.

- [ ] `npm install --save-dev --save-exact playwright`, aggiungere `node_modules/` a `.gitignore`.
- [ ] Importare i dati una volta per carico nella v1 estratta in una cartella temporanea, tempo massimo 2 ore. Conservare quell'archivio come copia pulita.
- [ ] Scenari, 30 ripetizioni ciascuno: avvio fino ai trend, cambio notte fino al primo grafico, due minuti di ECG, aggiornamento del trend, movimento del cursore, salvataggio di un testo.
- [ ] Cache vuota: copia nuova dell'archivio senza i risultati di analisi. Cache calda: riapertura dopo il completamento delle analisi.
- [ ] Per ogni prova: mediana e P95, richieste e byte letti, memoria di picco (Chromium e server), grafici disegnati, cioè canvas con pixel diversi dallo sfondo, con la loro larghezza.
- [ ] Prova del rilevatore: un canvas bianco risulta "non disegnato", uno con una linea "disegnato".
- [ ] Commit.

## Task 7: misure e rapporto

**File:** `docs/benchmarks/2026-12-v1.md`, `2026-12-v1.json`, `README.md`.

- [ ] Eseguire i carichi 30, 365, 730, 1.825 a densità 2×.
- [ ] La v1 portatile carica tutti i record PAP in una sola risposta JSON: può fermarsi già sotto le 365 notti. In quel caso aggiungere il numero massimo di notti intere che riesce ad aprire, cercato dimezzando l'intervallo, e misurare lì.
- [ ] Rapporto: macchina, browser, densità, profilo energetico, revisioni, dimensioni, tabella dei tempi, limiti, comandi per ripetere. Niente nomi di utenti o percorsi personali.
- [ ] `verification-before-completion`, revisione indipendente sul commit finale, PR che chiude #22.

## Ritorno

La PR aggiunge solo strumenti e documenti: si annulla con un revert, senza dati da convertire.
