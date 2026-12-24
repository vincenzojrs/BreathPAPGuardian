# SG-07 - Lettori Philips DreamStation 1 e 2: piano di implementazione

> **Per gli agenti:** eseguire un task alla volta con `tdd` e `ponytail`, secondo l'esecuzione concordata (`executing-plans` + revisione indipendente `ponytail-review` sul commit finale).

**Obiettivo:** portare nel motore nuovo (`engine/`) i lettori Philips DreamStation 1 (PRS1 F0V6) e DreamStation 2 (busta cifrata Web Crypto), completare `engine/nights.js` con i rami Philips rimandati da SG-06 (sessioni, coperture eventi, intervalli `step`) e verificare la parità con la v1 su eventi, coperture, unità, dati corrotti e AHI mancante.

**Architettura:** due moduli ES puri (`engine/philips.js` e `engine/dreamstation2.js`) portati fedelmente da `web/philips.js` e `web/dreamstation2.js` di `origin/legacy/portable`, più il completamento di `engine/nights.js` con i rami Philips di `web/core.js`. Forma di ingresso e di uscita identica alla v1, così il confronto `deepStrictEqual` è diretto e non serve conversione per la migrazione.

**Base di partenza:** `origin/main` a `3d3c5db` (PR #65 di SG-06 già unita).

**Strumenti:** Node 22, `node:test`, Web Crypto nativo (`globalThis.crypto.subtle`), `node:crypto` solo nel fixture sintetico indipendente DS2. Nessuna dipendenza aggiunta.

**Specifica:** [specifica di prodotto](../specs/2026-12-22-sleep-guardian-2.md#regole-invarianti-dei-dati) - [dettagli Philips v1](../../philips-dreamstation.md) - [piano SG-06](2026-12-24-sg-06-lettore-resmed.md).

## Scelte approvate

1. **Perimetro rispetto a `web/import-files.js`:** in SG-07 si portano solo i moduli puri del motore (`engine/philips.js`, `engine/dreamstation2.js`, rami Philips in `engine/nights.js`), il fixture DS2 indipendente (`tests/synthetic/dreamstation2.js`), i test e il confronto locale in `tools/check-v1.js`. Restano ai ticket successivi: `import-files.js` (`prepare`, ZIP, preflight dispositivo unico, coerenza `.00x`/`.B0x` e `PNA` DreamStation 2 da `PROP.BIN`, `validateArchive`) in SG-14/SG-28/SG-30; `stats` ponderate e `sample` su intervalli `step` in SG-11/SG-16/SG-17; `removeNightFromParsed` in SG-20.
2. **Licenza `GPL-3.0-only` e attribuzioni OSCAR:** `engine/philips.js` e `engine/dreamstation2.js` conservano `SPDX-License-Identifier: GPL-3.0-only` e gli avvisi di copyright OSCAR; `THIRD_PARTY_NOTICES.md` viene aggiornato con i percorsi in `engine/`.

## Vincoli

- Stessi eventi, coperture, unità e strutture dati della v1 (`origin/legacy/portable`).
- Nessuna correzione silenziosa di comportamento durante il porting: eventuali anomalie si segnalano al proprietario.
- Nessun Glasgow da flusso Philips a 5 Hz (`PRS1.Flow` resta `Int8Array` in `L/min`).
- Dati corrotti (header, checksum 8-bit, CRC-32/MPEG-2, record sconosciuti/corti, file vuoti, tag GCM mancanti/alterati/azzerati) falliscono esplicitamente.
- AHI/eventi mancanti o parziali non diventano mai AHI = 0 (`eventsComplete: false`).
- Solo dati sintetici; testi in italiano, trattino `-`, niente emoji; errori dei lettori identici all'inglese della v1.

## Casi da controllare in revisione

- File Philips corrotti o incompleti (checksum header, CRC dati, blocco troncato, file vuoto, estensione incoerente, record sconosciuto/corto, mask-on ripetuto, mask-off senza mask-on, mask-on aperto): errore esplicito (Task 1).
- Tag GCM azzerato o byte alterato nella busta DreamStation 2 (header, chiave export o payload): errore di autenticazione, nessun recupero zero-tag (Task 2).
- Copertura eventi incompleta, assente o notte solo waveform (`.001` senza `.002`, 2 `.001` con 1 `.002`, `.005` + `.002` senza `.001`, `.001` con uso 0): `eventsComplete: false` (Task 3).
- Duplicati, file contenuti e taglio a mezzogiorno (`.001`/`.002` ripetuti, `.005` contenuto senza segmenti vuoti, sessioni, `Int8Array` e `step` singoli e multi-campione a cavallo delle 12:00): nessun raddoppio, `dt` esatto, tipo `Int8Array` preservato (Task 3).
- Compatibilità ResMed in `engine/nights.js`: nessuna regressione sui casi di `tests/nights.test.js` e `tools/check-v1.js` (Task 3 e Task 4).

## Punti di test confermati (Seam TDD)

Solo le funzioni pubbliche esportate:
- `engine/philips.js`: `VERSION`, `properties`, `chunks`, `parse`, `crc32wchar`, `ignored`, `isData`, `isProperties`
- `engine/dreamstation2.js`: `header`, `createDecoder`
- `engine/nights.js`: `nightKey`, `unionIntervals`, `coverageSeconds`, `buildNights`
- Confronto locale `assert.deepStrictEqual` con la v1 in `tools/check-v1.js` (il confronto in CI resta a SG-10).

---

## Task 1: Lettore Philips DreamStation 1 (PRS1 F0V6)

**File:** `engine/philips.js`, `tests/philips.test.js`.

**Produce:** `VERSION`, `properties`, `chunks`, `parse`, `crc32wchar`, `ignored`, `isData`, `isProperties`.

- [ ] Scrivere i test rossi in `tests/philips.test.js` su `properties`, `summary` (`.001`), `events` (`.002`, CPAP e BiLevel), `waveform` (`.005`, 1 e 2 canali), integrità fail-closed (checksum, CRC, troncamenti, vuoto, record sconosciuti/corti, mask-on/off malformati) e helper file (`isData`, `isProperties`, `ignored`).
- [ ] Eseguire `node --test tests/philips.test.js` e verificare il fallimento atteso.
- [ ] Portare `web/philips.js` da `origin/legacy/portable` in `engine/philips.js` come modulo ES con `SPDX-License-Identifier: GPL-3.0-only`.
- [ ] Rieseguire `node --test tests/philips.test.js`: tutti verdi. Commit `feat: read Philips DreamStation 1 files (SG-07)`.

## Task 2: Decifratura DreamStation 2

**File:** `engine/dreamstation2.js`, `tests/synthetic/dreamstation2.js`, `tests/dreamstation2.test.js`.

**Produce:** `header`, `createDecoder`.

- [ ] Copiare `tests/dreamstation2-fixtures.js` da `origin/legacy/portable` in `tests/synthetic/dreamstation2.js` e scrivere i test rossi in `tests/dreamstation2.test.js` (buste indipendenti OpenSSL con chiavi multiple e cache, troncamenti, bit alterati, tag payload azzerato, tag export-key azzerato, pipeline `PROP.BIN` + `.B01/.B02/.B05`).
- [ ] Eseguire `node --test tests/dreamstation2.test.js` e verificare il fallimento atteso.
- [ ] Portare `web/dreamstation2.js` da `origin/legacy/portable` in `engine/dreamstation2.js` come modulo ES con `SPDX-License-Identifier: GPL-3.0-only`.
- [ ] Rieseguire `node --test tests/dreamstation2.test.js`: tutti verdi. Commit `feat: decrypt Philips DreamStation 2 files (SG-07)`.

## Task 3: Rami Philips in `engine/nights.js`

**File:** `engine/nights.js`, `tests/philips.test.js`, `tests/dreamstation2.test.js`.

**Consuma:** `engine/philips.js`, `engine/dreamstation2.js`, `engine/edf.js`.
**Produce:** `coverageSeconds` e rami Philips in `buildNights`.

- [ ] Scrivere i test rossi di integrazione con `buildNights`: `.001` da solo, `.001`/`.002` duplicati (senza raddoppio uso/eventi/segmenti `step`), copertura parziale (2 `.001`, 1 `.002`), solo waveform (`.005` + `.002`), uso 0, `.005` contenuto senza segmenti vuoti, taglio a mezzogiorno di `.001`, `.005` (`Int8Array`) e `step` singolo e multi-campione, pipeline completa DS2 -> `buildNights`.
- [ ] Eseguire `node --test tests/philips.test.js tests/dreamstation2.test.js` e verificare il fallimento atteso.
- [ ] Portare i rami Philips di `web/core.js` in `engine/nights.js`.
- [ ] Rieseguire `node --test tests/*.test.js`: tutti verdi senza regressioni su ResMed. Commit `feat: build Philips nights and event coverage (SG-07)`.

## Task 4: Confronto con la v1 e documenti

**File:** `tools/check-v1.js`, `THIRD_PARTY_NOTICES.md`, `README.md`.

- [ ] Estendere `tools/check-v1.js` con `assert.deepStrictEqual` tra motore nuovo e v1 su DS1, DS2 e casi di confine Philips.
- [ ] Aggiornare `THIRD_PARTY_NOTICES.md` e `README.md`.
- [ ] Verificare `node --test tests/*.test.js` e `node tools/check-v1.js`. Commit `test: compare Philips DS1 and DS2 with v1 (SG-07)`.
- [ ] `verification-before-completion`, revisione indipendente `ponytail-review` sul commit finale, PR verso `main`.

## Ritorno

La PR aggiunge `engine/philips.js` e `engine/dreamstation2.js` e i soli rami `vendor === 'Philips'` / `step` in `engine/nights.js`: si annulla con un revert, senza dati da convertire.
