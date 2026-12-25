# SG-08 - Leggere PolarPAP

## Context

In parole semplici: il motore nuovo sa leggere i ventilatori ResMed e Philips, ma non la fascia Polar. Questo ticket porta dalla v1 la lettura delle registrazioni PolarPAP (ECG, battito, intervalli R-R, HRV), da cartella o da ZIP, con gli orari allineati all'orologio del PAP. Serve a SG-10 (confronto automatico con la v1), SG-19 (vista Polar) e SG-23 (correzione degli scarti).

Issue: #25. Prerequisito SG-05 chiuso. SG-07 è già unito (PR #67, `main` a `9942da6`). Test attuali: 66 su 66 verdi.

Criterio di accettazione: "Cartella e ZIP, ordine e qualità dei segmenti, orari interi, scarto già applicato non sommato due volte, annullamento del caricamento".

## Decisioni del proprietario (2026-12-25)

Sono le sole due differenze volute dalla v1:

1. **Contatto della fascia.** Un campione FC con `sensor_contact=false` ha qualità 0 invece di 1. Valore e orario non cambiano. Colonna assente: qualità 1, come nella v1. R-R e HRV restano come nella v1 (`screen_accepted`, `usable_heuristic`).
2. **Ora ripetuta tra due file.** Se l'orologio PAP torna indietro tra un frammento e il successivo, mentre il tempo UTC avanza, si rifiuta con lo stesso errore che la v1 dà dentro un file (`Polar timeline is not monotonic...`). Frammenti sovrapposti anche in UTC, senza cambio d'ora, restano come nella v1.

Tutto il resto è identico alla v1, compresi i messaggi d'errore in inglese.

## Moduli

| File | Origine nella v1 (`origin/legacy/portable`) | Contenuto |
|---|---|---|
| `engine/csv.js` | `web/polar-csv.js` | `records`, `objects`: lettura a flusso. Separato perché servirà a SG-22 |
| `engine/zip.js` | `zipEntries` e `crc32` di `web/import-files.js` | `zipEntries(file, {include, maxEntry})`. `include` diventa obbligatorio: il filtro della SD arriva con SG-14. Riusa `ignored` di `engine/philips.js` |
| `engine/polar.js` | `web/polar-time.js` e `web/polar.js` | `parseNs`, `localWallMilliseconds`, `checkSession`, `prepare(files, deviceZone)`, `channels(record, kinds, signal)` |

- `prepare` chiama direttamente `zipEntries`, senza riceverlo come argomento.
- I canali hanno la stessa forma della v1, così il confronto `deepStrictEqual` è diretto. L'ordine UTC dei frammenti si controlla dentro `channels`, senza aggiungere campi al risultato.
- I nanosecondi si leggono come `BigInt` e solo dopo diventano millisecondi dell'orologio PAP. Gli istanti interi originali restano nei CSV conservati.
- Moduli ES, `GPL-3.0-or-later`, nessuna dipendenza nuova.

## Fuori perimetro

- SG-19: `polar-window.js` (finestre ECG), medie FC e RMSSD, associazione alla notte, interfaccia. SG-16: `sample`.
- SG-22 e SG-23: sensori generici, scarto residuo, verifica guidata del cambio d'ora.
- SG-14: `prepare` della SD e dispositivo unico.

## Passi (con `tdd` e `ponytail`)

Punti di test: solo le funzioni esportate elencate sopra.

0. `git fetch`, ramo `feat/sg-08-lettore-polar` da `origin/main`. Salvare questo piano in `docs/superpowers/plans/2026-12-25-sg-08-lettore-polar.md`. Commit `docs: plan the PolarPAP reader (SG-08)`.
1. **CSV.** `tests/csv.test.js`, dai test v1: virgolette, Unicode, a capo, BOM, righe e intestazioni malformate. Poi `engine/csv.js`. Commit `feat: stream CSV records (SG-08)`.
2. **ZIP.** `tests/synthetic/zip.js`: generatore a più file, indipendente dal lettore, con `node:zlib`. `tests/zip.test.js`: metodi 0 e 8, percorso non sicuro, archivio troncato, CRC alterato, compressione non supportata, limite di espansione, `__MACOSX`. Poi `engine/zip.js`. Commit `feat: read local ZIP files (SG-08)`.
3. **Polar.** `tests/polar.test.js`, poi `engine/polar.js`. Commit `feat: read PolarPAP recordings (SG-08)`. Casi:
   - cartella e ZIP con la stessa sessione danno canali uguali;
   - file mancante, doppio o senza `session.json`: errore;
   - segmenti divisi per connessione, vuoto o 50.000 campioni, in ordine anche con i file consegnati alla rinfusa;
   - qualità per ECG, FC, R-R e HRV, compresa la decisione 1; finestra HRV senza valore: `NaN`, mai zero;
   - precisione sotto il millisecondo, ora estiva e invernale;
   - scarto già applicato: orari uguali a `start_unix_ns` convertito, non spostati di nuovo; metadati incoerenti: errore;
   - ora ripetuta dentro un file e tra due file (decisione 2); frammenti sovrapposti in UTC ancora accettati;
   - annullamento prima e durante la lettura: `AbortError`, nessun risultato parziale; chiedendo solo FC, R-R e HRV l'ECG non viene letto.
4. **Parità e documenti.** In `tools/check-v1.js`: `deepStrictEqual` con la v1 sulla notte campione intera, con ECG mancante e da ZIP, più un'asserzione esplicita per ciascuna delle due differenze volute, così SG-10 le ritrova. Aggiornare `README.md` e, per `web/import-files.js`, `THIRD_PARTY_NOTICES.md`. Commit `test: compare PolarPAP with v1 (SG-08)`.
5. `verification-before-completion`, poi un revisore indipendente (subagente di fascia alta, contesto pulito) con `ponytail-review` sul commit finale, massimo tre cicli. Push e PR verso `main` con `Closes #25`. Il merge resta al proprietario.

## Verifica

Dalla radice, con Node 22:

- `node --test tests/*.test.js`: tutto verde, compresi i 66 test di oggi.
- `node tools/check-v1.js`: `v1: risultati attesi confermati`.
- Ogni test nuovo visto fallire prima del codice. CI `verify` verde sulla PR.

## Anomalie della v1 da segnalare nella PR, non corrette

- Un valore CSV fatto di soli spazi viene letto come 0 (provato).
- Il salto in avanti dell'ora legale appare come un vuoto di un'ora, senza avviso (provato): materia di SG-23.
- L'annullamento agisce sulla lettura dei canali, non sull'apertura dello ZIP in `prepare`.

## Rischio e ritorno

Rischio basso: moduli nuovi, non ancora collegati a interfaccia o archivio, solo dati sintetici. Si annulla con un revert della PR, senza dati da convertire.
