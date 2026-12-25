# SG-14 - Aggiungere una notte dalla SD e riprendere dopo un errore

## Context

In parole semplici: oggi si può importare una volta sola. Con questo ticket si rilegge la SD quando si vuole: entrano solo le cose nuove, si ricalcolano solo le notti toccate, e se qualcosa si interrompe quello che c'era resta com'era.

Issue #31. Il prerequisito SG-13 (PR #74) è su `main`. Spec: `docs/superpowers/specs/2026-12-22-sleep-guardian-2.md`, invarianti 1, 2 e 6.

Criteri di accettazione:

- SD ripetuta senza duplicati;
- un file aggiornato rigenera solo le notti coinvolte;
- ripresa dopo interruzione con le fonti precedenti disponibili.

## Scelte da approvare con questo piano

1. **Ripresa = rifare l'import.** In parole semplici: se si interrompe, si risceglie la cartella; il vecchio archivio è intatto e i file copiati a metà si buttano. Alternativa scartata: ripartire dal punto esatto (più codice e più casi da provare).
2. **File cambiato = nuova versione, quella vecchia si conserva.** Vale l'ultima importata, anche se arriva da una copia più vecchia della SD. La pagina dice quanti file ha sostituito.
3. **STR, giorno per giorno.** In parole semplici: il riepilogo del ventilatore cambia a ogni lettura, quindi si ricalcolano solo le notti il cui giorno è cambiato. Un giorno sparito dallo STR nuovo resta preso da quello vecchio.
4. **File aggiornato ma illeggibile** (copia troncata): si segnala e resta la versione precedente.
5. **Altro apparecchio** (numero di serie diverso da quello dell'archivio): import rifiutato. Se la cartella non contiene il numero di serie, si accetta.
6. **Formato persistente nuovo (versione 2), senza conversione.** In parole semplici: gli archivi creati con SG-13 contengono solo prove, quindi l'app li rifiuta senza toccarli; si cancellano a mano e si reimporta. I dati reali entrano solo da SG-31.
7. **Due test cambiano risultato atteso:** "un secondo import è rifiutato" e "due import insieme, uno rifiutato" diventano "il secondo non aggiunge nulla".
8. **Esecuzione diretta** in questa sessione (`executing-plans`), revisione finale indipendente.

## Formato versione 2

SQLite (`PRAGMA user_version = 2`):

| Tabella | Cambia |
|---|---|
| `sources` | aggiunge `revision` (intero) e `keys` (JSON, giorni toccati). Chiave invariata `(operation, path)` |
| `meta` | aggiunge `serial` (testo, anche vuoto) |
| `catalog`, `pending` | invariate |

IndexedDB passa alla versione 2: stessi campi in `sources` e `meta`; l'operazione aperta è la riga `meta` con `id: 'pending'`.

Una versione di un file è `(operation, path)`. È definitiva quando la sua operazione non è più quella aperta.

## Comportamento

`importSources(files)` in `archive/archive.js`:

1. Legge l'elenco delle versioni salvate e, per ogni file della SD, calcola l'impronta. Impronta uguale alla versione attuale dello stesso file: è già presente. Un percorso senza `DATALOG` (scelta la cartella di una notte) indica il file salvato con lo stesso nome.
2. Nessun file nuovo: nessuna operazione, nessuna scrittura, revisione invariata.
3. Altrimenti apre l'operazione (spazio richiesto: **solo i file nuovi**) e li salva.
4. Notti coinvolte: i giorni dei file nuovi; per lo STR solo i giorni con valori diversi.
5. Ogni notte coinvolta si ricostruisce dagli originali salvati, ordinati per percorso. Per lo STR vale l'ultima versione che contiene quel giorno, per gli altri l'ultima versione.
6. Una sola transazione: sostituisce quelle notti, aumenta la revisione, chiude l'operazione. Le altre notti non si riscrivono.

Risultato: `{added, updated, saved, replaced, present, ignored, empty, errors}` (notti aggiunte, notti aggiornate, file salvati, di cui sostituiti, file già presenti). `NO_NIGHTS` solo se l'archivio è vuoto. `ARCHIVE_EXISTS` sparisce.

Contratto del backend, cosa cambia:

| Operazione | Dopo |
|---|---|
| `exists()` | diventa `state(): {revision, serial, device}` |
| nuova `sources()` | versioni definitive: `{operation, path, name, size, sha256, reader, imported, revision, keys}` |
| `load(operation, path)` | legge anche le versioni definitive |
| `begin(size)` e `discard` | cancellano **solo** i resti dell'operazione aperta |
| `commit(operation, meta, nights)` | controlla la revisione attesa, sostituisce le notti date (può essere una lista vuota se l'archivio esiste) |

Server: nuova `GET /api/sources`; il resto delle richieste non cambia. La riapertura della pagina continua a chiedere solo `status` e `catalog`.

## File

| File | Modifica |
|---|---|
| `archive/archive.js` | Confronto con il salvato, notti coinvolte, ricostruzione |
| `engine/catalog.js` | Esporta `onlyDay` per confrontare i giorni dello STR |
| `archive/browser.js`, `archive/portable.js` | Nuovo contratto del backend |
| `local/server.py` | Versione 2, `sources`, pulizia solo dell'operazione aperta, conclusione su archivio esistente |
| `app/app.js` | Messaggio con notti aggiunte e aggiornate |
| `tests/browser/archive.test.js`, `helpers.js`, `page.test.js`, `tests/server.test.js` | Prove sui due archivi |
| `README.md`, questo piano | Uso ripetuto della SD, archivi di prova da cancellare |

Nessuna dipendenza nuova, nessuna modifica a `verify.yml`.

## Review Focus

Cosa può fare male a chi usa l'app, in ordine; ognuno ha la sua prova.

1. **Interruzione durante il secondo import.** In parole semplici: non si deve perdere nulla di ciò che c'era. Originali e catalogo identici a prima, anche dopo SIGKILL.
2. **SD che non contiene più le notti vecchie.** In parole semplici: la scheda può averle cancellate. Restano in archivio, e una notte aggiornata usa anche i file non più presenti.
3. **Copia più vecchia della SD.** Le versioni precedenti restano salvate e il conteggio dei sostituiti è visibile.
4. **Scelta di una sottocartella** (percorsi senza `DATALOG`). I file identici risultano già presenti, niente doppioni.
5. **Risposta persa dopo la conclusione.** Lo scarto successivo non cancella nulla di definitivo.

## Passi (con `tdd` e `ponytail`)

Punti di test: `openArchive().importSources` sui due archivi, richieste HTTP del server, pagina.

- [ ] 0. Piano nella repository. Commit `docs: plan adding nights (SG-14)`.
- [ ] 1. **Formato 2 e pulizia sicura.** Rosso e verde per: archivio di versione 1 rifiutato senza modifiche; `begin` e `discard` che non toccano le versioni definitive; `sources`; conclusione su archivio esistente con revisione sbagliata. Commit `feat: keep committed originals across imports (SG-14)`.
- [ ] 2. **SD ripetuta.** `la stessa SD due volte non aggiunge nulla`: `saved 0`, `present` = numero dei file, contenuto salvato identico; `due import insieme`; Review Focus 4; altro numero di serie rifiutato. Commit `feat: skip files already in the archive (SG-14)`.
- [ ] 3. **Solo le notti coinvolte.** `metà SD e poi tutta dà lo stesso catalogo di un import unico`; `un file aggiornato rigenera solo la sua notte` (le altre righe non vengono riscritte né i loro originali riletti); `STR cambiato in un giorno rigenera solo quel giorno`; file aggiornato illeggibile; Review Focus 2 e 3. Commit `feat: rebuild only the affected nights (SG-14)`.
- [ ] 4. **Ripresa.** Review Focus 1 (scheda chiusa, server ucciso, disco pieno alla conclusione) e 5; poi l'import rifatto dà il catalogo atteso. Commit `test: resume an interrupted import (SG-14)`.
- [ ] 5. **Pagina e README.** Import, secondo import con una notte in più, messaggio e tabella. Commit `feat: add nights from the page (SG-14)`.
- [ ] 6. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: pulizia di tutte le operazioni; confronto STR tolto; revisione non controllata.
- [ ] 7. `verification-before-completion`, push e PR con `Closes #31`. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

Dalla radice, con Node 22.24.0:

- `node --test tests/*.test.js`, `node tools/check-v1.js`, `node --test tests/browser/*.test.js` verdi; prove del server anche con `/usr/bin/python3`; CI verde sul commit finale.
- In locale con `caffeinate -dis`, poi `pmset -g log`: su 30 notti, tempo di una SD invariata e di una notte in più, nella PR accanto al primo import.

## Fuori perimetro

Se la versione attuale di un file non tocca più una notte che resta senza altri dati, la notte conserva il riepilogo di prima: toglierla è il lavoro di SG-20.

Se dalla sola cartella di una notte si salva un file, e poi si sceglie una cartella con due copie diverse con quel nome, il secondo import identico salva ancora un file; dal terzo è stabile e nessun originale si perde.

Eliminare notti (SG-20), note (SG-21), import Philips e Polar dalla pagina, rimozione delle versioni vecchie, ricalcolo al cambio di versione del lettore.

## Rischi e ritorno

- **Gli originali si accumulano:** ogni STR cambiato è una copia in più (pochi MB). La pulizia non è in questo ticket.
- **Ritorno:** revert della PR; un archivio versione 2 viene rifiutato dal codice di SG-13 senza essere toccato.
