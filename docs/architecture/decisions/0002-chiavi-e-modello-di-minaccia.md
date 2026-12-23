# 0002. Chiavi e modello di minaccia

**Stato:** approvata
**Sostituisce:** nessuna

Formato dei dati cifrati: [0001](0001-contratto-e-formato-di-archivio.md).

## Contesto

L'archivio contiene dati sanitari che escono dal Mac verso una cartella cloud, un server o un backup. La libreria standard di Python non offre AES. La v1 non cifra.

## Alternative

- Cifrare nel server Python: richiede una dipendenza, e il server remoto vedrebbe i dati in chiaro.
- Password scelta dall'utente: più facile da indovinare, e Web Crypto non offre Argon2.
- Password a ogni avvio o copia locale cifrata: rallenta grafici e ricerche e protegge poco oltre a FileVault.
- Recupero affidato a un servizio: chi lo gestisce potrebbe aprire i dati.

## Scelta

### Cifratura

- La fa il client con Web Crypto, senza librerie esterne: AES-256-GCM, con un nonce casuale nuovo a ogni cifratura.
- Si comprime e poi si cifra. Ogni blocco e manifesto è autenticato insieme ad archivio, versione del formato e tipo: uno alterato o spostato da un altro archivio viene rifiutato.
- I nomi dei blocchi derivano dal contenuto con una funzione a chiave: non rivelano date né contenuto, e il contenuto ottenuto deve corrispondere al nome.

### Chiavi

- Una chiave casuale per archivio. Ogni report condiviso ne ha una separata.
- La chiave di recupero è casuale a 256 bit, generata dall'app. Avvolge la chiave dell'archivio; la copia avvolta sta nell'intestazione, anche nei backup.
- L'app mostra la chiave di recupero alla creazione e la fa riscrivere per conferma. Va conservata nel gestore di password o su carta, fuori dalla cartella cloud dell'archivio.
- Il dispositivo autorizzato conserva la chiave dell'archivio nel browser, in forma non esportabile. Nessuna password quotidiana.
- Un secondo dispositivo o un ripristino richiede la chiave di recupero.
- L'accesso al server (passkey, SG-33) è separato dallo sblocco dei dati.

### Modello di minaccia

| Minaccia | Protezione |
|---|---|
| Chi accede alla cartella cloud o al server, anche il fornitore o con un account rubato | Non legge. Non altera senza che il client se ne accorga |
| Versione vecchia riproposta come ultima | Il dispositivo ricorda l'ultima revisione vista e segnala se ne riceve una precedente |
| Mac rubato spento | FileVault, obbligatorio |

Limiti accettati:

- Chi usa il Mac sbloccato legge la copia locale e può aprire e pubblicare l'archivio.
- Malware sul dispositivo sbloccato e client web alterato possono leggere i dati.
- Un dispositivo nuovo non può riconoscere una versione vecchia.
- Restano visibili dimensioni, numero di blocchi, orari di modifica e, sul server, tempi di accesso.
- Chi può cancellare i file può distruggere quella copia: serve il backup indipendente.
- Gli export CSV, PDF e HTML fatti dall'utente sono in chiaro.

### Perdita e compromissione

- Senza chiave di recupero e senza dispositivi autorizzati i dati cifrati sono persi. Se resta la copia di lavoro locale, si crea una chiave nuova e si ripubblica.
- Dispositivo compromesso: il server gli nega le letture successive. In una cartella sincronizzata non è possibile. Su richiesta del proprietario si crea un archivio con chiave nuova in una destinazione nuova: protegge ciò che si pubblica da quel momento. Nessuna rotazione automatica.

## Motivazione

I dati lasciano il dispositivo solo cifrati, con strumenti già presenti nel browser, senza che nessun altro possa aprirli.

## Conseguenze

- La pubblicazione cifrata richiede l'app aperta. Chiudendola prima, la copia pubblicata resta indietro fino alla riapertura.
- Cancellare i dati del browser richiede di reinserire la chiave di recupero.
- Restano aperti: protezione dei dati su telefono e tablet (SG-35), distribuzione verificabile del client remoto, da approvare prima di usare dati reali sul server.

## Test

- Chiave errata o blocco alterato, troncato o scambiato: nessun dato, nemmeno parziale.
- Secondo dispositivo: sblocco offline di un archivio sintetico con la sola chiave di recupero.
- Nella pubblicazione non compaiono date, nomi o testi della sorgente sintetica.
- Riproporre una revisione precedente produce una segnalazione.

## Ritorno

Prima di SG-26 si sostituisce l'ADR. Dopo, un cambio di schema richiede una nuova versione del formato e la ricifratura su copia, conservando la sorgente. La copia di lavoro in chiaro permette sempre di ripubblicare.
