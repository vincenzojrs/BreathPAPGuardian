# 0005. Byte del formato pubblicato, versione 1

**Stato:** approvata
**Sostituisce:** nessuna. Completa [0001](0001-contratto-e-formato-di-archivio.md) e [0002](0002-chiavi-e-modello-di-minaccia.md)
**Completata da:** [0006](0006-cartella-sincronizzata.md), [0007](0007-backup-indipendente.md)

## Contesto

0001 descrive il formato a blocchi e 0002 le chiavi. Qui si fissano byte, nomi dei file, dimensione dei blocchi e vettori di prova (SG-26).

## Alternative

- Blocchi da 4 MB: meno file, ma aprire due minuti dal telefono scarica quattro volte tanto.
- Chiave di recupero in 24 parole: serve un elenco di parole con la sua licenza.
- Un manifesto unico con tutte le righe: ogni nota riscriverebbe anni di catalogo.

## Scelta

### File

```
archive.json          intestazione in chiaro
blocks/ab/<nome>      blocchi; ab = prime due cifre del nome
revisions/<nome>      manifesti
latest                nome dell'ultimo manifesto, testo
```

Ordine di scrittura: intestazione, blocchi, manifesto, `latest`. Non si scrive in una destinazione con l'intestazione di un altro archivio, di versione sconosciuta, o con `latest` ma senza intestazione.

### File cifrato (blocco o manifesto)

| Byte | Contenuto |
|---|---|
| 0-3 | `SLGD` |
| 4 | versione: 1 |
| 5 | tipo: 1 blocco, 2 manifesto |
| 6-17 | nonce casuale |
| 18- | contenuto compresso `deflate` e cifrato con AES-256-GCM, con 16 byte di autenticazione |

Dati autenticati aggiuntivi: i byte 0-5 più i 16 byte dell'identificativo dell'archivio. Un blocco contiene al massimo 1.048.576 byte prima della compressione.

**Nome:** HMAC-SHA-256 del byte di tipo seguito dal contenuto non compresso, 64 cifre esadecimali minuscole. Dopo l'apertura si ricalcola e deve coincidere.

### Intestazione

```json
{"format":"sleep-guardian","version":1,"id":"<32 cifre esadecimali>","key":"<base64>"}
```

`key`: nonce di 12 byte seguito dalla chiave madre (32 byte) avvolta con AES-256-GCM. Dati autenticati: `SLGD`, il byte di versione, i 16 byte dell'identificativo.

### Chiavi

HKDF-SHA-256 con `salt` = identificativo dell'archivio:

| `info` | Da | Uso |
|---|---|---|
| `sleep-guardian/1/encrypt` | chiave madre | AES-256-GCM |
| `sleep-guardian/1/names` | chiave madre | HMAC-SHA-256, 256 bit |
| `sleep-guardian/1/wrap` | chiave di recupero | AES-256-GCM |

La chiave madre resta sul dispositivo, non esportabile, nel database IndexedDB `sleep-guardian-keys`.

### Chiave di recupero scritta

32 byte casuali più i primi 3 byte di SHA-256 di `sleep-guardian/1/recovery` seguito dalla chiave. Base32 di Crockford: 56 caratteri in 14 gruppi da 4. In lettura si ignorano spazi, trattini e maiuscole; O vale 0, I e L valgono 1.

### Manifesto

JSON: `{created, parents, state:{revision, device, serial}, tables}`. Il suo nome è l'identificativo della revisione.

- `tables` ha `catalog`, `sources`, `glasgow`, `polar`, `annotations`, `excluded`, divise per gruppo: `{"catalog":{"2026-12":["<nome>", ...]}}`.
- Gruppo: il mese della notte; per `sources` il mese della data di import; `excluded` ha il solo gruppo `all`.
- Ogni gruppo è un JSON di righe ordinate, tagliato in blocchi come ogni file.
- Le righe sono quelle dell'archivio locale. Le sorgenti e le voci `media` delle note hanno in più `chunks`, l'elenco dei loro blocchi.

## Motivazione

I mesi tengono piccola la riscrittura quando cambia poco. Il nome dal contenuto permette di pubblicare solo le differenze e scopre due blocchi scambiati.

## Conseguenze

- Due contenuti uguali hanno lo stesso nome: chi vede la cartella sa che un blocco si ripete, non che cosa contiene.
- La lettura controlla ogni blocco quando serve. Il controllo che tutti i blocchi ci siano, prima di adottare una revisione (0001), arriva con la pubblicazione nella cartella (SG-27).

## Test

[`tests/vectors/sealed-v1.json`](../../../tests/vectors/sealed-v1.json): chiavi di prova, intestazione, un blocco e un manifesto, prodotti con `node:crypto`.

## Ritorno

Prima del primo uso con dati reali si sostituisce questo ADR. Dopo, serve una versione 2 con ricifratura su copia, conservando la sorgente.
