# SG-12 - Riaprire i trend PAP nel browser

## Context

In parole semplici: oggi il motore sa leggere la SD e fare i calcoli, ma non esiste ancora una pagina né un posto dove salvare. Con questo ticket scegli la cartella della SD ResMed, l'app salva tutto nel browser e prepara un riassunto per notte. Alla riapertura legge solo i riassunti: niente originali, niente campioni. È il rimedio alla lentezza della v1, che rilegge tutto e impiega 7-8 s già a 30 notti.

Issue #29. Prerequisiti SG-04 e SG-06 uniti. SG-11 è su `main` (PR #71). L'ADR 0001 affida a questo piano lo schema della copia nel browser: **approvando il piano approvi quel formato**.

Criteri di accettazione:

- dopo un import, riaprire da IndexedDB usando solo il catalogo;
- date, copertura e riepiloghi uguali alla lettura precedente.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Vista | Tabella delle notti. Il grafico arriva con SG-15 |
| File rovinato | Si importa il resto e si elencano i file esclusi con il motivo |
| Secondo import | Rifiutato con un messaggio, archivio intatto. L'aggiunta è SG-14 |
| Prove | Chromium con Playwright anche in CI: cambia `verify.yml` |

## Scelte da approvare con questo piano

1. **Originali salvati così come sono, non compressi.** In parole semplici: una notte di 8 ore pesa circa 3,3 MB, cinque anni circa 6 GB. Un file EDF non compresso si può leggere a pezzi, utile a SG-16 per lo zoom. Prima dell'import si controlla lo spazio disponibile.
2. **Solo ResMed (`.edf`, `.tgt`), da cartella.** SG-12 dipende solo da SG-06. File Philips: rifiuto esplicito. Gli altri file sono contati come ignorati. Propongo Philips in SG-17 e lo ZIP della SD in SG-14, che oggi non li citano: li annoto nella PR.
3. **L'interfaccia sta in `app/`**, come da specifica: `web/index.html` si sposta lì. Nuova cartella `archive/`.
4. **Avvio provvisorio** con `python3 -m http.server 8766 --bind 127.0.0.1` dalla radice, poi `http://localhost:8766/app/`. Il server vero, con i controlli su `Host` e `Origin`, è SG-13.
5. **Esecuzione diretta** in questa sessione (`executing-plans`), revisione finale indipendente.

## Formato nel browser

Database IndexedDB `sleep-guardian`, versione 1. Una versione più recente viene rifiutata da IndexedDB stesso: la pagina lo spiega e non scrive nulla.

| Archivio | Chiave | Contenuto |
|---|---|---|
| `meta` | `'archive'` | `{id:'archive', revision:1, operation, device, imported}`. Esiste solo a import concluso |
| `sources` | `[operation, path]` | `{operation, path, name, size, sha256, reader, imported, blob}`; `path` è il percorso logico come nella v1 (da `DATALOG` o `SETTINGS` in giù, maiuscolo) |
| `catalog` | `key` (data) | `{key, usage, intervals, events, channels}` |

Nel catalogo, per ogni notte:

- `events`: `{apnea, hypopnea}`, oppure `null` se manca un file EVE leggibile. Mai 0 al posto di "non so";
- `channels[label]`: `{unit, all, withoutZeros}` con i risultati di `stats`, unità di `displayUnit`. `withoutZeros` solo per `RespRate`, `TidVol` e `MinVent`, come nella v1.

Circa 2 KB a notte, meno di 4 MB per cinque anni. Impostazioni, eventi singoli ed episodi sopra soglia restano fuori: si ricavano dagli originali quando servono (SG-15, SG-16, SG-17).

## File

| File | Modifica |
|---|---|
| `engine/catalog.js` (nuovo) | `nightKeys(parsed)`, `summarizeNight(night, files)`, `buildNight(key, files)` |
| `engine/edf.js` | Solo `export const VERSION='resmed-edf-v1'` |
| `archive/browser.js` (nuovo) | `openArchive()` con `listNights`, `getTrend`, `importSources` |
| `app/index.html`, `app/app.js`, `app/import-worker.js`, `app/style.css` | Pagina, tabella, import in un Web Worker, colori e spazi in un solo punto |
| `tests/catalog.test.js` (nuovo) | Test in Node |
| `tests/browser/archive.test.js` (nuovo) | Test in Chromium, senza server: Playwright serve i file dal disco |
| `tests/repo.test.js` | Nuovo percorso della pagina |
| `tools/check-v1.js` | Confronto dei riepiloghi del catalogo con la v1 |
| `.github/workflows/verify.yml` | `npm ci`, installazione di Chromium, prove del browser |
| `README.md`, `docs/superpowers/plans/2026-12-25-sg-12-trend-browser.md` | Istruzioni e questo piano |

Nessuna dipendenza nuova. Si riusano `readEDF`, `readTags`, `buildNights`, `nightKey`, `stats`, `displayUnit`.

## Comportamento

**Import** (`importSources(files, {onProgress})`, `files` = `[{path, file}]`):

1. Prende un Web Lock: due schede non importano insieme. Se `meta` esiste, errore `ARCHIVE_EXISTS`.
2. Controlla lo spazio con `navigator.storage.estimate()`; la pagina chiede prima `persist()` e avvisa se il browser non lo concede. Cancella i resti di import interrotti.
3. Un file alla volta: impronta SHA-256, lettura, salvataggio in `sources`, giorni toccati. In memoria restano solo STR ed etichette.
4. Una notte alla volta: rilegge i file che la toccano, la costruisce e la riassume.
5. **Una sola transazione finale** ricontrolla che `meta` non esista, poi scrive catalogo e `meta`. Prima di quel momento l'archivio risulta vuoto.

Restituisce `{nights, saved, ignored, empty, errors:[{path, message}]}`. File con sola intestazione: contati in `empty`. Percorso logico ripetuto: vale il primo, il secondo è segnalato. Nessuna notte leggibile, due numeri di serie, file Philips o spazio insufficiente: errore e nessun archivio attivo.

**Costruire una notte per volta.** Tenere cinque anni di campioni in memoria non è possibile. `buildNight` passa a `buildNights` solo i file che toccano quel giorno, nell'ordine d'origine, e dello STR il solo record del giorno. Il risultato deve coincidere con quello ottenuto da tutti i file insieme: è il test principale.

**Lettura.**

- `listNights({from, to})`: `[{key, usage, intervals, channels}]` in ordine di data, `channels` come elenco di nomi. Il cursore a pagine della specifica si aggiunge quando serve, con il server.
- `getTrend({from, to}, metrics, {excludeZeros})`: `{units, rows}`, righe `{key, [metrica]: valore | null}` già adatte a `movingMean`. Metriche: `usage`, `apnea`, `hypopnea`, `mean:<canale>`.

**Pagina.** Testi in italiano. Pulsante per la cartella, avanzamento, esito con file esclusi, tabella dalla notte più recente: data, uso, dati (numero di segnali o "solo riepilogo"), apnee, ipopnee, medie di pressione, perdite e limitazione di flusso con unità. Un valore assente è `-`, mai 0. I nomi dei file si inseriscono solo come testo.

## Passi (con `tdd` e `ponytail`)

Punti di test: le esportazioni di `engine/catalog.js`, il contratto di `archive/browser.js`, la pagina, il codice di uscita di `check-v1.js`.

0. `git fetch`, ramo `feat/sg-12-trend-browser` da `origin/main`, piano nella repository. Commit `docs: plan browser archive and trend reopening (SG-12)`.
1. **Riepilogo della notte** (Node). Notte campione: uso 3 h, 4 apnee e 6 ipopnee, pressione media 23/3, perdite medie 6 L/min; `2026-12-19` solo STR con uso 4 h e nessun canale. EVE senza eventi dà 0, EVE assente dà `null`. Commit `feat: summarize a night for the catalog (SG-12)`.
2. **Notte per notte uguale a tutto insieme** (Node). Notte campione, tutti i `CASES` di `edge-cases.js`, STR di più giorni, EVE con un evento dopo le 12. In `check-v1.js` gli stessi riepiloghi contro `stats` della v1. Commit `feat: build one night at a time (SG-12)`.
3. **Archivio** (Chromium). Import e rilettura uguali. Secondo import rifiutato e dati invariati. Interruzione prima della transazione finale: archivio vuoto alla riapertura e nuovo import riuscito senza resti. File rovinato, file vuoto, percorso ripetuto, due numeri di serie, spazio insufficiente, versione futura del database. Byte e impronta degli originali identici alla sorgente. Commit `feat: store sources and catalog in the browser (SG-12)`.
4. **Pagina** (Chromium). Import dalla cartella, tabella, chiusura e nuova apertura con la stessa tabella. Alla riapertura si registrano gli archivi IndexedDB aperti: solo `meta` e `catalog`, mai `sources`, nessuna lettura di blob e nessun worker. Commit `feat: reopen PAP nights from the catalog (SG-12)`.
5. **CI e README.** Le prove del browser entrano nel job `verify` esistente, con limite di tempo. Commit `ci: run browser tests (SG-12)`.
6. **Sensibilità, in locale.** Alterare un punto alla volta e vedere fallire i test: leggere `sources` all'avvio, attivare prima della fine, scambiare `null` con 0, saltare un file a cavallo delle 12.
7. `verification-before-completion`, push e PR con `Closes #29`. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

Dalla radice, con Node 22.24.0:

- `node --test tests/*.test.js`, `node tools/check-v1.js` e `node --test tests/browser/*.test.js` tutti verdi, CI verde sul commit finale;
- prova a mano: dati da `tools/generate.js`, import, chiusura e riapertura della scheda;
- misure in locale, con `caffeinate -dis`: import di 30 notti da 8 ore; riapertura con 1.825 notti (accorciate, il catalogo pesa uguale) confrontata con l'obiettivo di 2 s. Tempi e memoria nella PR.

Stima dell'import dalla misura di oggi: circa 70 ms di calcolo a notte di 8 ore, quindi 2-3 minuti per cinque anni, più la scrittura su disco.

## Fuori perimetro

Server locale e SQLite (SG-13), reimport e ripresa (SG-14), grafico e filtri (SG-15), apertura della notte (SG-16), Philips, Glasgow, backup e gestione completa dello spazio (SG-28).

## Rischi e ritorno

- **Il browser può cancellare i dati** se manca spazio o se si puliscono i dati del sito. `persist()` riduce il rischio, non lo elimina: la pagina lo dice e la SD va conservata.
- **Formato persistente nuovo.** Fino al rilascio contiene solo dati di prova: un errore si corregge con una nuova versione del database.
- Ritorno: revert della PR. La v1 non viene toccata, perché usa un'altra porta e un altro database.
