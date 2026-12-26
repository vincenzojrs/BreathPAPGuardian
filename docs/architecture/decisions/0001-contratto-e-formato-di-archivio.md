# 0001. Contratto e formato di archivio

**Stato:** approvata
**Sostituisce:** nessuna
**Completata da:** [0005](0005-formato-pubblicato.md), [0006](0006-cartella-sincronizzata.md), [0007](0007-backup-e-ripristino.md)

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
- Ogni scrittura parte da una revisione attesa. Se l'archivio è andato avanti, il risultato è un conflitto esplicito. Vale anche per le operazioni di scrittura aggiunte in seguito. Per le note la revisione attesa è quella della singola nota: non cambia quella dell'archivio, così annotare non interrompe import e calcoli (SG-21).
- Solo un'operazione conclusa può sostituire l'archivio attivo.
- Il server Python locale non interpreta i dati. Nella stessa transazione della scrittura verifica però la revisione attesa e che l'operazione sia conclusa, e altrimenti rifiuta.

### Copia di lavoro

Portatile: SQLite e file locali. Browser: IndexedDB. Entrambe sono in chiaro (vedi 0002). Anche la copia di lavoro ha un numero di versione: se è sconosciuto, le scritture si bloccano. Lo schema si fissa nei piani di SG-12 e SG-13.

### Formato pubblicato

Cartella sincronizzata, server e backup usano lo stesso formato:

| Elemento | Contenuto |
|---|---|
| Intestazione | Versione del formato, identificativo casuale dell'archivio, chiave madre avvolta (0002). In chiaro |
| Blocco | Un pezzo di originali, dati interpretati, indici, note, allegati o risultati. Compresso, cifrato, immutabile |
| Manifesto | Identificativo della revisione, revisioni precedenti e riferimenti, diretti o tramite blocchi indice, a tutti i blocchi che la compongono. Cifrato, immutabile |
| Puntatore | Ultima revisione pubblicata |

- Si scrivono prima i blocchi, poi il manifesto, per ultimo il puntatore. Una pubblicazione interrotta riprende dal manifesto già scritto.
- Un blocco valido non si riscrive. Se manca, ha una dimensione diversa da quella attesa o non si autentica, si riscrive dalla copia locale. Il controllo completo è quello programmato.
- Una revisione nuova si adotta solo se manifesto e catalogo si autenticano e tutti i blocchi sono presenti. Altrimenti resta valida l'ultima revisione completa.
- Segnali e allegati si autenticano alla lettura: un blocco guasto produce un errore localizzato, senza bloccare il resto.
- Due revisioni di cui nessuna discende dall'altra sono divergenti: si conservano entrambe. La scelta dell'utente crea un manifesto che le cita entrambe come precedenti.
- Una versione del formato sconosciuta blocca le scritture.
- Il formato v1 si legge solo per migrare.

La disposizione esatta dei byte, i nomi dei file, la dimensione dei blocchi e i vettori di prova si fissano in SG-26, con il proprietario, prima del codice.

## Motivazione

La logica scritta una volta dà gli stessi numeri nei tre archivi. Con blocchi immutabili si pubblicano solo le differenze, e spostare l'archivio significa copiare blocchi.

## Conseguenze

- Il server UE vede solo blocchi e riferimenti opachi: ricerche per data e canale si risolvono sul client.
- Un backup si apre solo con Sleep Guardian e la chiave.
- Pubblicare richiede l'app aperta (0002). L'app mostra le modifiche non ancora pubblicate.
- I blocchi non più usati restano finché non si fa pulizia. Quali siano lo calcola il client con la chiave, perché il server vede riferimenti opachi. La pulizia si progetta in SG-37.

## Test

- Gli stessi test del contratto girano sulle tre implementazioni.
- Pubblicazione interrotta dopo ogni passo: resta leggibile la revisione precedente.
- Blocco mancante, versione sconosciuta e versioni divergenti danno un errore esplicito senza scritture.
- Un blocco mancante o troncato viene riscritto alla pubblicazione successiva. Uno alterato a parità di dimensione, dopo il controllo completo o una lettura fallita.
- Una pubblicazione interrotta e ripresa non crea divergenze. Un conflitto risolto non si ripresenta.
- Due scritture dalla stessa revisione: la seconda riceve un conflitto.
- Salvare un testo non rilegge e non riscrive gli allegati storici.

## Ritorno

Prima di SG-26 non esistono dati in questo formato: si sostituisce l'ADR. Dopo, serve una nuova versione del formato con conversione su copia, conservando la sorgente.
