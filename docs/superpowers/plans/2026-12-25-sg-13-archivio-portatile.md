# SG-13 - Riaprire i trend PAP dall'archivio portatile

## Context

In parole semplici: oggi l'app salva le notti dentro il browser, che può cancellarle. Con questo ticket un piccolo programma sul Mac conserva i dati in una cartella tua, con la stessa pagina e gli stessi numeri. Alla riapertura arrivano alla pagina solo i riassunti delle notti, quindi resta veloce.

Issue #30. Il prerequisito SG-12 (PR #72) è su `main`. L'ADR 0001 affida a questo piano lo schema dell'archivio portatile: **approvando il piano approvi quel formato**.

Criteri di accettazione:

- medesima vista da SQLite senza scaricare originali, media o vettori PAP;
- avvio dell'app su Mac e con Docker.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Dati con Docker | Volume separato di Docker: archivio distinto da quello del Mac |
| Archivio usato | Con il server locale sempre quello del Mac. Quello nel browser resta collaudato e si apre con `python3 -m http.server` |
| FileVault spento | L'app non parte. Solo per le prove: `--allow-unencrypted` |

## Scelte da approvare con questo piano

1. **Originali come file, il resto in SQLite.** In parole semplici: il database resta piccolo e un file EDF si potrà leggere a pezzi per lo zoom (SG-16). Ogni file prende il nome dalla sua impronta.
2. **Cartella dati** `~/Library/Application Support/SleepGuardian`, modificabile con `--data-dir`. Rifiutata se sta in iCloud Drive, `Library/CloudStorage` o Dropbox (ADR 0002). La sincronizzazione iCloud di Scrivania e Documenti non è riconoscibile dal percorso: lo dice il README.
3. **La logica di import si scrive una volta sola.** Oggi sta in `archive/browser.js`: la sposto in un modulo comune usato dai due archivi. Il formato nel browser non cambia.
4. **Avvio con doppio clic**: un file per il Mac e uno per Docker.
5. **Cambia `verify.yml`**: costruzione dell'immagine Docker e prova di avvio. Immagine base `python:3.14-alpine` fissata con la sua impronta. Nessun'altra dipendenza: solo libreria standard, da Python 3.9 in su (quello di macOS).
6. **Esecuzione diretta** in questa sessione (`executing-plans`), revisione finale indipendente.

## Formato dell'archivio portatile

```
SleepGuardian/
  archive.sqlite      catalogo e riferimenti
  archive.lock        un solo server per cartella
  sources/<sha256>    originali, byte per byte
```

`PRAGMA user_version = 1`. Una versione più recente: il server non parte e non scrive.

| Tabella | Colonne |
|---|---|
| `meta` | una sola riga: `revision, operation, device, imported`. Esiste solo a import concluso |
| `sources` | `operation, path, name, size, sha256, reader, imported`, chiave `(operation, path)` |
| `catalog` | `key` (data), `payload` (lo stesso JSON del catalogo nel browser) |
| `pending` | l'unica operazione aperta: `operation, expected` |

## File

| File | Modifica |
|---|---|
| `archive/archive.js` (nuovo) | Logica comune da `browser.js`: `listNights`, `getTrend`, `importSources`, percorsi logici, errori |
| `archive/browser.js` | Solo IndexedDB: spazio, salva e rileggi originale, concludi, scarta |
| `archive/portable.js` (nuovo) | Le stesse operazioni via `fetch` |
| `archive/open.js` (nuovo) | Sceglie l'archivio |
| `local/server.py` (nuovo) | Server e conservazione in SQLite |
| `app/app.js`, `app/import-worker.js`, `app/index.html` | Usano `open.js`; il testo dice dove stanno i dati |
| `Avvia-SleepGuardian.command`, `Avvia-con-Docker.command`, `Dockerfile`, `.dockerignore` (nuovi) | Avvio |
| `tests/server.test.js` (nuovo) | Server avviato davvero, interrogato con `node:http` |
| `tests/browser/helpers.js`, `archive.test.js`, `page.test.js` | Gli stessi test sui due archivi |
| `.github/workflows/verify.yml`, `README.md`, `docs/superpowers/plans/2026-12-25-sg-13-archivio-portatile.md` | CI, istruzioni, questo piano |

Si riusano senza modifiche `engine/` e i dati di `tests/synthetic/`. Dalla v1 (`server.py`, `portable_store.py`) riprendo i controlli su `Host` e `Origin`, il blocco della cartella e le intestazioni di sicurezza, non il formato.

## Comportamento

**Scelta dell'archivio.** `open.js` chiede `/api/status`. Risposta valida: archivio del Mac. 404: nessun server Sleep Guardian, quindi browser. Qualsiasi altro esito è un errore visibile: mai passare in silenzio al browser.

**Richieste al server**

| Richiesta | Effetto |
|---|---|
| `GET /api/status` | Versione, revisione, cartella |
| `GET /api/catalog?from=&to=` | Riassunti delle notti |
| `POST /api/import` | Apre un'operazione: revisione attesa e spazio richiesto |
| `PUT` e `GET /api/import/<id>/source?path=` | Salva o rilegge un originale |
| `POST /api/import/<id>/commit` | Conclude |
| `DELETE /api/import/<id>` | Scarta |

**Sicurezza**

- Ascolta su `127.0.0.1:8766`; su tutte le interfacce solo dentro Docker, che pubblica la porta sul solo `127.0.0.1`.
- Ogni richiesta: `Host` locale. Ogni `/api/`: anche l'intestazione `X-Sleep-Guardian: 1`. Ogni scrittura: `Origin`, se presente, locale.
- File serviti: solo `.html`, `.js` e `.css` di `app/`, `archive/` ed `engine/`, da un elenco creato all'avvio. `/` porta ad `/app/`.
- CSP limitata alla stessa origine, `no-store`, `nosniff`. Nessun registro delle richieste. Limiti di dimensione per ogni corpo.

**Atomicità**

- Un originale va in un file temporaneo, si controlla l'impronta, si forza su disco, poi si rinomina e si registra.
- La conclusione è una sola transazione: verifica operazione aperta, revisione attesa e presenza di tutti gli originali dichiarati, poi scrive catalogo e `meta`. Altrimenti rifiuta. Il server non interpreta i dati.
- Un nuovo import rimuove i resti di quello interrotto. Se due browser importano insieme, vale l'ultimo che ha iniziato: l'altro riceve un errore e non attiva nulla.
- Disco pieno, durante i file o alla fine: `NO_SPACE`, archivio ancora vuoto.

Restano come in SG-12: un solo import, solo ResMed da cartella, stessi messaggi.

## Passi (con `tdd` e `ponytail`)

Punti di test: contratto di `openArchive` sui due archivi, richieste HTTP del server, pagina, avvio dell'immagine Docker.

0. `git fetch`, ramo `feat/sg-13-archivio-portatile` da `origin/main`, piano nella repository. Commit `docs: plan the portable archive (SG-13)`.
1. **Logica comune.** Refactoring a comportamento invariato, coperto dai test del browser esistenti. Commit `refactor: share the import logic between archives (SG-13)`.
2. **Server.** Rosso e verde per: `Host`, `Origin` e intestazione estranei; percorsi con `..` e file fuori elenco (`/.git/config`, `/local/server.py`); impronta errata; corpo troncato o troppo grande; conclusione con originali mancanti, revisione diversa o operazione superata; versione futura; seconda istanza sulla stessa cartella; cartella sincronizzata; FileVault spento (con un `fdesetup` finto nel `PATH`). Commit `feat: add the local server and SQLite archive (SG-13)`.
3. **Contratto sui due archivi.** `archive.test.js` gira su browser e portatile, con le sole prove di IndexedDB lasciate al browser. In più: server ucciso con SIGKILL a metà import e riavviato, archivio vuoto e nuovo import senza resti; trend identici nei due archivi. Commit `feat: import and reopen nights from the portable archive (SG-13)`.
4. **Pagina.** Import, chiusura, riavvio del server, riapertura con la stessa tabella. Alla riapertura si registrano tutte le richieste: solo file dell'app, `status` e `catalog`; nessun originale, worker o database del browser. Commit `feat: open the portable archive from the page (SG-13)`.
5. **Avvio, Docker, CI, README.** Contenitore con utente non privilegiato, sola lettura tranne il volume, nessun privilegio. Il file di avvio Docker controlla FileVault sul Mac. In CI: costruzione, avvio, `status` e pagina che rispondono, dato conservato dopo il riavvio del contenitore. Commit `ci: build and start the Docker image (SG-13)`.
6. **Sensibilità, in locale.** Alterare un punto alla volta e vedere fallire i test: togliere il controllo su `Origin`, quello sulla revisione, quello sugli originali mancanti; scaricare un originale alla riapertura.
7. `verification-before-completion`, push e PR con `Closes #30`. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

Dalla radice, con Node 22.24.0:

- `node --test tests/*.test.js`, `node tools/check-v1.js`, `node --test tests/browser/*.test.js` verdi; prove del server anche con `/usr/bin/python3` (3.9.6); CI verde sul commit finale.
- A mano, con dati da `tools/generate.js`: doppio clic sui due file di avvio, import, chiusura, riavvio, stessa tabella. **Per Docker serve che tu apra Docker Desktop**, ora spento.
- Misure in locale con `caffeinate -dis`, poi `pmset -g log`: import di 30 notti da 8 ore; riapertura con 1.825 notti accorciate, obiettivo sotto 2 s. Risultati nella PR accanto a quelli di SG-12.

## Fuori perimetro

Reimport e ripresa (SG-14), grafico (SG-15), lettura a pezzi degli originali (SG-16), cifratura e cartella sincronizzata (SG-26, SG-27), backup (SG-28), migrazione dalla v1 (SG-29). Passaggio dei dati dal browser al Mac: sono solo dati di prova.

## Rischi e ritorno

- **Eliminare il volume di Docker elimina quell'archivio.** Lo dicono README e file di avvio.
- **Formato persistente nuovo.** Fino al rilascio contiene solo dati di prova: un errore si corregge con una nuova versione.
- **macOS può bloccare il doppio clic** su file scaricati da internet: il README riporta anche il comando da Terminale.
- Ritorno: revert della PR. La v1 non viene toccata: altra cartella e altra porta.
