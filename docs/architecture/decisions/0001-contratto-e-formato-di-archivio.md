# 0001. Contratto e formato di archivio

**Stato:** approvata
**Sostituisce:** nessuna

Chiavi, cifratura e minacce: [0002](0002-chiavi-e-modello-di-minaccia.md). Operazioni e invarianti dei dati: [specifica](../../superpowers/specs/2026-12-22-sleep-guardian-2.md).

## Contesto

La 2.0 ha tre archivi: browser, portatile e server UE. La v1 ha formati diversi per cartella sincronizzata, backup e browser, e non ne cifra nessuno.

## Alternative

- Una logica per ogni archivio: si scrive e si collauda tre volte, con risultati che possono divergere.
- Logica nel server Python: il browser e il server cifrato non potrebbero usarla.
- Continuare il formato v1: evita una migrazione, ma non è cifrato.
- Sincronizzare il database SQLite: un database aperto in una cartella sincronizzata può corrompersi.

## Scelta

### Contratto

Un solo contratto JavaScript, con tre implementazioni. Le operazioni sono quelle della tabella "Componenti e contratti proposti" della specifica: `listNights`, `getTrend`, `getNight`, `getSignalWindow`, `saveAnnotation`, `importSources` ed `exportArchive`.

- Lettori, notti, statistiche e Glasgow stanno in `engine/`, in JavaScript.
- Ogni scrittura è atomica: avviene tutta o non avviene.
- Ogni scrittura parte da una revisione attesa. Se l'archivio è andato avanti, il risultato è un conflitto esplicito. Vale anche per le operazioni di scrittura aggiunte in seguito.
- Solo un'operazione conclusa può sostituire l'archivio attivo.
- Il server Python locale conserva e restituisce righe e file, senza logica sui dati.

### Copia di lavoro

Portatile: SQLite e file locali. Browser: IndexedDB. Entrambe sono in chiaro (vedi 0002).

### Formato pubblicato

Cartella sincronizzata, server e backup usano lo stesso formato:

| Elemento | Contenuto |
|---|---|
| Intestazione | Versione del formato, identificativo casuale dell'archivio, chiave dell'archivio avvolta (0002). In chiaro |
| Blocco | Un pezzo di originali, dati interpretati, indici, note, allegati o risultati. Compresso, cifrato, immutabile |
| Manifesto | Identificativo della revisione, revisione precedente e riferimenti a tutti i blocchi che la compongono. Cifrato, immutabile |
| Puntatore | Ultima revisione pubblicata |

- Si scrivono prima i blocchi, poi il manifesto, per ultimo il puntatore. Un blocco già presente non si riscrive.
- Una revisione si apre solo se manifesto e blocchi richiesti si autenticano. Se manca qualcosa resta valida l'ultima revisione completa.
- Due manifesti con la stessa revisione precedente sono due versioni divergenti: si conservano entrambe.
- Una versione del formato sconosciuta blocca le scritture.
- Il formato v1 si legge solo per migrare.

La disposizione esatta dei byte, i nomi dei file, la dimensione dei blocchi e i vettori di prova si fissano in SG-26, con il proprietario, prima del codice.

## Motivazione

La logica scritta una volta dà gli stessi numeri nei tre archivi. Con blocchi immutabili si pubblicano solo le differenze, e spostare l'archivio significa copiare blocchi.

## Conseguenze

- Il server UE vede solo blocchi e riferimenti opachi: ricerche per data e canale si risolvono sul client.
- Un backup si apre solo con Sleep Guardian e la chiave.
- Pubblicare richiede l'app aperta (0002). L'app mostra le modifiche non ancora pubblicate.
- I blocchi non più usati restano finché non si fa pulizia, da progettare a parte.

## Test

- Gli stessi test del contratto girano sulle tre implementazioni.
- Pubblicazione interrotta dopo ogni passo: resta leggibile la revisione precedente.
- Blocco mancante, versione sconosciuta e versioni divergenti danno un errore esplicito senza scritture.
- Salvare un testo non rilegge e non riscrive gli allegati storici.

## Ritorno

Prima di SG-26 non esistono dati in questo formato: si sostituisce l'ADR. Dopo, serve una nuova versione del formato con conversione su copia, conservando la sorgente.
