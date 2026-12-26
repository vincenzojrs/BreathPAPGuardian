# SG-26 - Cifrare l'archivio e recuperarlo su un secondo dispositivo

> **Per chi esegue:** `executing-plans` in questa sessione, con `tdd` e `ponytail`; poi un revisore indipendente.

## Context

In parole semplici: oggi l'archivio è leggibile da chiunque abbia i file. Questo ticket crea la copia cifrata, che si apre solo con la chiave giusta, e dimostra che un secondo dispositivo la riapre offline con la sola chiave di recupero. Serve prima di mettere qualsiasi cosa su Drive (SG-27), nei backup (SG-28) o sul server (SG-33).

Issue #43. Prerequisiti SG-04 e SG-13 su `main`. Gli ADR 0001 e 0002 affidano a questo ticket byte, nomi, dimensione dei blocchi e vettori di prova: **approvando il piano approvi il formato qui sotto**.

Criteri di accettazione:

- modello di minaccia e gestione chiavi approvati: valgono quelli dell'ADR 0002, invariati;
- sblocco offline di un archivio sintetico nuovo con la chiave di recupero;
- chiave errata o blocco alterato non espongono dati parziali.

## Decisioni già prese da te (2026-12-26)

| Tema | Scelta |
|---|---|
| Perimetro | Motore e prove automatiche. Nessuna schermata: mostrare e far riscrivere la chiave arriva con SG-27 |
| Chiave di recupero | 56 caratteri in 14 gruppi da 4, senza I, L, O, U, con controllo degli errori di battitura |
| Blocchi | Al massimo 1 MB (1.048.576 byte) prima della compressione |

## Formato pubblicato, versione 1 (da approvare)

In parole semplici: una cartella con un'intestazione, tanti file cifrati dai nomi illeggibili e un puntatore all'ultima versione.

```
archive.json          intestazione in chiaro
blocks/ab/<nome>      blocchi; ab = prime due cifre del nome
revisions/<nome>      manifesti
latest                nome dell'ultimo manifesto, testo
```

1. **File cifrato** (blocco o manifesto): `SLGD`, versione (1 byte, vale 1), tipo (1 byte: 1 blocco, 2 manifesto), nonce casuale (12 byte), poi testo cifrato AES-256-GCM con autenticazione da 16 byte. Contenuto compresso `deflate` prima di cifrare. Dati autenticati aggiuntivi: i primi 6 byte più i 16 byte dell'identificativo dell'archivio.
2. **Nome**: HMAC-SHA-256 di tipo più contenuto non compresso, 64 cifre esadecimali. Dopo l'apertura si ricalcola e deve coincidere: così si scoprono anche due blocchi scambiati fra loro.
3. **Intestazione**: `{"format":"sleep-guardian","version":1,"id":"<32 hex>","key":"<base64>"}`. `key` è nonce più chiave madre avvolta con AES-256-GCM, autenticata insieme a versione e identificativo.
4. **Chiavi**: HKDF-SHA-256, `salt` = identificativo dell'archivio, `info` = `sleep-guardian/1/encrypt`, `/names` (dalla chiave madre) e `/wrap` (dalla chiave di recupero).
5. **Chiave di recupero scritta**: 32 byte casuali più 3 byte di controllo (inizio di SHA-256 di `sleep-guardian/1/recovery` più chiave), in Base32 di Crockford. In lettura si ignorano spazi, trattini e maiuscole; O vale 0, I e L valgono 1.
6. **Manifesto** (JSON): `{created, parents, state:{revision, device, serial}, tables}`. Il suo nome è l'identificativo della revisione. `tables` elenca `catalog`, `sources`, `glasgow`, `polar`, `annotations`, `excluded`, divise per mese: `{"catalog":{"2026-12":["<nome>", ...]}}`. Una notte nuova riscrive solo i mesi toccati.
   - Mese: della notte; per `sources`, della data di import; `excluded` ha un solo gruppo.
   - Ogni gruppo è un JSON di righe ordinate, tagliato in blocchi da 1 MB come ogni file.
   - Le righe sono quelle dell'archivio locale. Sorgenti e allegati hanno in più `chunks`, l'elenco dei loro blocchi.
7. **Ordine di scrittura**: intestazione, blocchi, manifesto, `latest`.

Finisce in un nuovo ADR 0005, che completa 0001 e 0002 senza sostituirli. La chiave madre resta sul dispositivo in un database IndexedDB separato (`sleep-guardian-keys`), non esportabile: gli archivi locali restano alla versione 9.

Verificato ora in Node 22.24 e Chromium: la chiave madre si sblocca già in forma non esportabile, si conserva in IndexedDB e deriva le altre due.

## Interfacce

```js
// archive/seal.js (nuovo): solo cifratura, nessun accesso ai dati
createKeys()                         // -> {header, recovery, master}  recovery: testo da mostrare
unlock(header, recovery)             // -> master, CryptoKey non esportabile
openSeal(header, master)             // -> {seal(type, bytes) -> {name, data}, open(type, name, data) -> bytes}

// archive/keys.js (nuovo): chiavi di questo dispositivo
saveKey(id, master); loadKey(id)

// archive/published.js (nuovo)
publish(backend, {header, master}, target, parents)  // -> nome della revisione
openPublished(source, master)        // -> archivio in sola lettura, stesso contratto

// target e source: {write(percorso, byte), read(percorso) -> byte oppure null}
// archive/archive.js: exportArchive(target, keys, parents)
```

`openPublished` fornisce a `createArchive` un backend cifrato: `listNights`, `getTrend`, `getNight`, `getSignalWindow`, note e allegati funzionano senza riscriverli. Le scritture danno `READ_ONLY`.

Errori, sempre senza dati: `BAD_KEY` (battitura), `WRONG_KEY` (chiave di un altro archivio o intestazione alterata), `DAMAGED`, `MISSING`, `ARCHIVE_NEWER`.

## File

| File | Modifica |
|---|---|
| `archive/seal.js`, `archive/keys.js`, `archive/published.js` (nuovi) | Cifratura, chiavi del dispositivo, scrittura e lettura della copia cifrata |
| `archive/archive.js` | `exportArchive`: una scrittura per volta (`writing`), errore se la revisione cambia nel frattempo |
| `tests/seal.test.js`, `tests/published.test.js`, `tests/vectors/sealed-v1.json` (nuovi) | Prove in Node |
| `tests/browser/published.test.js` (nuovo) | Due dispositivi, sui due archivi |
| ADR 0005 (nuovo), indice degli ADR, rimandi in 0001 e 0002, `README.md`, `docs/superpowers/plans/2026-12-26-sg-26-cifratura.md` | Documenti |

Si riusano `through` e `hex` (`engine/polar-blocks.js`), `createArchive` e `fail` (`archive/archive.js`), `BACKENDS` e `encode` (`tests/browser/helpers.js`), i dati di `tests/synthetic/`. Nessuna dipendenza nuova. `local/server.py` non cambia: serve già i nuovi moduli.

## Review Focus

1. **Percorso della cartella nel manifesto:** lo stato del server locale contiene `dataDir`, con il nome utente. Si copiano solo `revision`, `device` e `serial`.
2. **Blocco sbagliato ma autentico:** due blocchi dello stesso archivio scambiati di nome devono dare `DAMAGED`, non dati di un'altra notte.
3. **File su più blocchi con l'ultimo guasto:** nessun byte dei precedenti arriva a chi legge; le altre notti si aprono.
4. **Finestra a cavallo di due blocchi:** gli stessi byte dell'originale, leggendo solo i blocchi toccati.
5. **Notte esclusa e versioni vecchie dei file:** restano nella copia, e la notte resta nascosta anche sul secondo dispositivo.

## Passi

Punti di test: funzioni esportate di `seal.js` e `published.js`, contratto dell'archivio in Chromium. Per ogni passo: prova che fallisce, codice minimo, prova verde, commit. Durante lo sviluppo solo le prove toccate (regola in memoria).

- [ ] **0. Avvio.** `git fetch`, ramo `feat/sg-26-cifratura` da `origin/main` (contiene la PR #88), piano nella repository. Commit `docs: plan the encrypted archive (SG-26)`.

- [ ] **1. Formato.** ADR 0005 e vettori con chiavi di prova dichiarate tali, prodotti con `node:crypto` (codice indipendente da `seal.js`). Commit `docs: define the published format (SG-26)`.

- [ ] **2. Chiavi e cifratura.** Commit `feat: seal blocks and unlock with a recovery key (SG-26)`. Prove:
  - i vettori si aprono; ciò che scrive `seal.js` si apre con un lettore scritto in `node:crypto`;
  - chiave di recupero: minuscole, spazi, O e I accettati; un carattere sbagliato o mancante `BAD_KEY`; quella di un altro archivio `WRONG_KEY`;
  - ogni byte alterato, file troncato in ogni punto, tipo cambiato, blocco di un altro archivio, blocchi scambiati: errore e nessun dato;
  - versione 2: `ARCHIVE_NEWER`; stesso contenuto due volte: stesso nome, byte diversi; chiave madre non esportabile.

- [ ] **3. Pubblicazione e lettura.** Commit `feat: publish and read an encrypted revision (SG-26)`. Prove in Node con backend e destinazione in memoria:
  - tutte le tabelle, le versioni vecchie e gli allegati tornano identici; file vuoto, di 1 MB esatti e di 1 MB più un byte;
  - tratto a cavallo di due blocchi, contando le letture;
  - blocco mancante o guasto: errore localizzato, il resto si legge; manifesto guasto: non si apre;
  - interruzione dopo ogni scrittura: `latest` non esiste finché la revisione non è completa;
  - revisione cambiata durante la copia: errore, `latest` non scritto;
  - in file, nomi e intestazione nessuna data, nome, numero di serie, testo o percorso della sorgente sintetica.

- [ ] **4. Secondo dispositivo.** Commit `test: unlock a synthetic archive on a second device offline (SG-26)`. In Chromium, per archivio browser e portatile:
  - primo contesto: import di notte, Polar, sensore, nota con allegato, notte esclusa; poi copia cifrata;
  - secondo contesto separato e offline, con i soli file cifrati e la chiave di recupero: stessi trend, notte, finestra di flusso, ECG, nota e allegato;
  - riaperto senza chiave di recupero: basta quella conservata, e non si può esportare;
  - chiave errata: nessun dato e nessuna chiave salvata.

- [ ] **5. Documenti.** README: cosa c'è e che non è ancora usabile dalla pagina; l'archivio locale resta in chiaro. Commit `docs: describe the encrypted archive (SG-26)`.

- [ ] **6. Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: nome non ricalcolato, dati autenticati senza identificativo o tipo, nonce fisso, `dataDir` nel manifesto, chiave esportabile, `latest` scritto per primo.

- [ ] **7. Consegna.** `verification-before-completion`, push, PR con `Closes #43`. Revisore indipendente di fascia alta, contesto pulito, `ponytail-review` sul commit finale, con attenzione alla crittografia; massimo tre cicli. Il merge resta a te.

## Verifica

- Dalla radice, con `caffeinate -dis`, prima della consegna: `node --test tests/*.test.js`, `node tools/check-v1.js`, `node --test tests/browser/*.test.js`, `bash tools/check-docker.sh` (se Docker è spento lo esegue la CI). CI verde sul commit finale.
- Misure nella PR, su dati sintetici: tempo, numero di file e dimensione per 30 notti e per una notte EMG da 8 ore a 1 kHz; apertura della copia cifrata fino ai trend.

## Fuori perimetro

- Schermate, scelta della cartella, pubblicazione delle sole differenze, ripresa, divergenze e avviso di versione vecchia: SG-27. Il formato li prevede già (`parents`, nomi stabili, mesi).
- Ripristino in un archivio modificabile e backup: SG-28. Pulizia dei blocchi non usati: SG-37.

## Rischi e ritorno

- **Chiave persa, dati cifrati persi:** è la scelta dell'ADR 0002. Finché esiste la copia locale si ripubblica con una chiave nuova.
- **Originale o allegato già perso in locale:** la copia si ferma e dice quale file manca. Se pubblicare comunque, con la mancanza dichiarata, lo decidi in SG-27.
- **Il primo import di cinque anni** mette in un solo mese tutte le righe di `sources`: diversi MB prima della compressione, da leggere per aprire una notte, non per i trend. Lo misuro e, se pesa, te lo segnalo prima del merge.
- **Provato in Chromium e Node**, non in Safari o Firefox.
- **Ritorno:** revert della PR; nessun archivio esistente cambia. Dopo il primo uso reale un cambio di formato richiede una versione 2.
