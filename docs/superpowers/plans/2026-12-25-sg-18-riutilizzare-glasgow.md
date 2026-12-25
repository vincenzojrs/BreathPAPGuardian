# SG-18 - Riutilizzare Glasgow alla riapertura

## Context

In parole semplici: il motore sa già calcolare Glasgow, ma nessuno lo mostra. Con questo ticket compare nell'andamento e tra i numeri della notte. Ogni notte si calcola una volta sola e il risultato resta salvato: riaprendo l'app non si rilegge il flusso, che è il file più pesante.

Issue #35. Prerequisiti SG-09 e SG-16 su `main`, con SG-17. Il ramo locale attuale (SG-14) è già unito e resta com'è: si parte da `origin/main` aggiornato (`021bf32`).

Criteri di accettazione:

- in entrambi gli archivi riaprire il trend senza rileggere il flusso invariato;
- un cambio di algoritmo o di flusso aggiorna solo i risultati interessati.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Formato | Tabella a parte, versione 3. Gli archivi versione 2 si convertono aggiungendo la tabella vuota, senza toccare originali e catalogo |
| Cosa si salva | Solo il riepilogo della notte, non il dettaglio per respiro |
| Quando | Da solo in background, all'apertura e dopo ogni import, dalle notti più recenti |
| Perimetro | Trend e numeri della notte. Il grafico Glasgow nella notte va in una issue separata |

## Scelte da approvare con questo piano

1. **Glasgow è acceso alla prima apertura**, insieme all'uso, come nella v1. Chi ha già salvato le sue metriche le ritrova uguali e lo aggiunge a mano.
2. **Nel trend solo il totale (0-9)**, come nella v1. Le nove componenti stanno nella notte.
3. **"Non calcolabile" si salva, "file non letto" no.** Una notte con flusso inadatto non si ricalcola ogni volta. Una con un originale mancante si segnala e si ritenta alla riapertura: mai un totale calcolato su una parte del flusso.
4. **Philips:** la voce non compare nel trend e la notte spiega che il flusso a 5 Hz non basta.
5. **Apro io la issue separata** per il grafico della notte (mappa, curve, statistiche per respiro della v1), da fare prima di SG-31 e SG-38.

## Come funziona

**Formato versione 3.** SQLite: tabella `glasgow (key TEXT PRIMARY KEY, payload TEXT NOT NULL)`, `user_version = 3`. IndexedDB versione 3: store `glasgow`, chiave `key`. Una riga per notte:

`{key, version, status, reason?, overall?, components?, seconds?, inspirations?, warnings}`

**Flusso cambiato.** La conclusione di un import elimina, nella stessa transazione, i risultati delle sole notti rigenerate in cui è cambiato un file che può contenere il flusso. Un PLD, un EVE o lo STR nuovi non eliminano nulla.

**Algoritmo cambiato.** Vale solo un risultato con la `VERSION` attuale di `engine/glasgow.js`. Gli altri risultano mancanti e si ricalcolano senza reimport.

**Salvataggio.** Una notte per volta, con la revisione da cui è partito il calcolo. Se nel frattempo c'è stato un import il salvataggio viene rifiutato (ADR 0001). La revisione dell'archivio non cambia: è un dato derivato e le notti in memoria restano valide.

## Interfacce

```js
// Backend (browser.js, portable.js)
glasgow()                       // -> righe salvate
saveGlasgow(expected, result)   // CONFLICT se la revisione è cambiata
commit(operation, {..., stale}, nights)  // stale: notti di cui eliminare il risultato

// archive/archive.js, uguale nei due archivi
getGlasgow()            // -> righe con la VERSION attuale. Non legge originali
analyzeGlasgow(onNight) // notti mancanti, dalla più recente: onNight({key, result} | {key, error})

// app/glasgow.js (nuovo): risultati in memoria, worker, avvisi a trend e notte
createGlasgow({onChange}) // -> {load(archive, nights), get(key), stop(), resume()}
```

Server: `GET /api/glasgow` e `POST /api/glasgow` con `{expected, result}`. Controlla data, presenza nel catalogo e revisione nella stessa transazione. Non interpreta il contenuto.

## File

| File | Modifica |
|---|---|
| `local/server.py`, `archive/browser.js`, `archive/portable.js` | Versione 3, lettura, salvataggio, eliminazione in `commit` |
| `archive/archive.js` | `getGlasgow`, `analyzeGlasgow`, elenco `stale` in `store` |
| `app/glasgow.js`, `app/glasgow-worker.js` (nuovi) | Calcolo in background |
| `app/trend.js`, `app/app.js` | Metrica, stato del calcolo, arresto durante l'import |
| `app/night.js`, `app/format.js`, `app/index.html` | Totale, ore analizzate, nove componenti, motivi in italiano |
| `tests/server.test.js`, `tests/browser/{archive,trend,night}.test.js` | Prove |
| `README.md`, `docs/glasgow-index.md`, `docs/superpowers/plans/2026-12-25-sg-18-riutilizzare-glasgow.md` | Documenti e questo piano |

Si riusano: `analyzeChannel` e `VERSION` (`engine/glasgow.js`), `latest` e `originals` (`archive/archive.js`), `buildNight` (`engine/catalog.js`), il raggruppamento dei disegni ogni 250 ms di `trend.js`, il modello di `app/episodes-worker.js`. Nessuna dipendenza nuova, `engine/` e `verify.yml` invariati.

## Review Focus

1. **Risultato vecchio su flusso nuovo:** import concluso mentre il calcolo è in corso, anche da un'altra scheda.
2. **Totale su flusso parziale:** un BRP mancante. Nel browser il file sparisce dall'elenco, quindi si confronta il numero di campioni con quello del catalogo, come fa `openNight`.
3. **Assente scambiato per zero:** in calcolo, non disponibile e 0 restano distinti nel trend e nella notte.
4. **Conversione interrotta:** l'archivio resta alla versione 2, intatto, e si riapre.
5. **Notte aperta mentre arriva il suo risultato:** i numeri compaiono, e mai quelli di un'altra notte.

## Passi (con `tdd` e `ponytail`)

Punti di test: `openArchive()` sui due archivi, il server via HTTP, la pagina. Sul Mac i lavori lunghi girano con `caffeinate -dis`.

- [ ] 0. `git fetch`, ramo `feat/sg-18-riutilizzare-glasgow` da `origin/main`, piano nella repository. Commit `docs: plan reusing Glasgow results (SG-18)`.
- [ ] 1. **Formato 3.** Archivio versione 2 convertito con originali e catalogo identici; versione 1 e versione 4 rifiutate senza modifiche; salvataggio con revisione sbagliata, notte assente o data non valida rifiutato; `commit` elimina solo le notti in `stale`, e nulla se fallisce. Commit `feat: store Glasgow results in both archives (SG-18)`.
- [ ] 2. **Calcolo e riuso.** Il risultato salvato coincide con `analyzeChannel` sulla stessa notte. Alla riapertura zero letture di originali. BRP nuovo su una di tre notti: si ricalcola solo quella. PLD o STR nuovi: nessuna. `VERSION` diversa su una riga: solo quella. Interruzione a metà: si riprende dalle mancanti. Review Focus 1 e 2. Commit `feat: compute missing Glasgow results only (SG-18)`.
- [ ] 3. **Trend.** Barra e valori, media mobile, "in calcolo" e "non disponibile", scelta iniziale, archivio Philips senza la voce. Con 90 risultati in arrivo i disegni restano molto meno di 90, a vista chiusa sono zero. Import durante il calcolo. Commit `feat: chart the Glasgow index (SG-18)`.
- [ ] 4. **Numeri della notte.** Totale, componenti, ore analizzate su ore di uso, avvisi e motivi in italiano. Review Focus 5. Commit `feat: show Glasgow figures for a night (SG-18)`.
- [ ] 5. **Documenti.** README e `docs/glasgow-index.md`. Commit `docs: describe saved Glasgow results (SG-18)`.
- [ ] 6. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: `stale` ignorato, `stale` su tutte le notti, versione non controllata, revisione non controllata, flusso parziale salvato, assente come 0.
- [ ] 7. `verification-before-completion`, push e PR con `Closes #35`, schermate sintetiche e misure. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

- `node --test tests/*.test.js`, `node tools/check-v1.js`, `node --test tests/browser/*.test.js` e `bash tools/check-docker.sh` verdi, CI verde sul commit finale.
- A mano, con dati sintetici sul server locale: import, attesa del calcolo, chiusura e riapertura (nessuna richiesta agli originali), import di un BRP cambiato, apertura della notte.
- Misure con 1.825 notti, nella PR: avvio (obiettivo < 2 s), tempo per notte del primo calcolo, fluidità del trend durante il calcolo.

## Fuori perimetro

Grafico Glasgow e statistiche per respiro nella notte (issue separata), riquadro delle ultime 7 notti della v1, ricalcolo quando cambia il lettore EDF (vale già per tutto il catalogo, vedi SG-14), PDF (SG-38).

## Rischi e ritorno

- **Primo calcolo lungo su cinque anni.** Il solo calcolo ha richiesto 36-94 ms per una notte sintetica di 8 ore su questo Mac; la rilettura dei file si misura. Le notti recenti compaiono per prime e ciò che è fatto resta.
- **Ritorno.** Revert della PR. Attenzione: un archivio già convertito alla versione 3 viene rifiutato dal codice precedente, senza essere toccato, e andrebbe reimportata la scheda. Oggi contiene solo dati di prova.
