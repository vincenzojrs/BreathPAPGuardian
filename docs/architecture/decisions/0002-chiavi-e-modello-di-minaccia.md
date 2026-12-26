# 0002. Chiavi e modello di minaccia

**Stato:** approvata
**Sostituisce:** nessuna
**Completata da:** [0005](0005-formato-pubblicato.md), [0007](0007-backup-e-ripristino.md)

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

- Una chiave madre casuale per archivio, usata con HKDF. Da essa si derivano due chiavi separate: AES-GCM per cifrare e HMAC-SHA-256 per i nomi.
- Ogni report condiviso ha una chiave separata, ricavata da un codice casuale di almeno 128 bit.
- La chiave di recupero è casuale a 256 bit, generata dall'app. Avvolge la chiave madre; la copia avvolta sta nell'intestazione, anche nei backup.
- L'app mostra la chiave di recupero alla creazione e la fa riscrivere per conferma. Va conservata nel gestore di password o su carta, fuori dalla cartella cloud dell'archivio.
- Il dispositivo autorizzato conserva la chiave madre nel browser, in forma non esportabile. Nessuna password quotidiana.
- Un secondo dispositivo o un ripristino richiede la chiave di recupero.
- L'accesso al server (passkey, SG-33) è separato dallo sblocco dei dati.

### Modello di minaccia

| Minaccia | Protezione |
|---|---|
| Chi accede alla cartella cloud o al server, anche il fornitore o con un account rubato | Non legge. Non altera senza che il client se ne accorga |
| Versione vecchia riproposta come ultima | Il dispositivo ricorda l'ultima revisione vista e segnala se ne riceve una precedente |
| Mac rubato spento | FileVault, obbligatorio |
| Altro sito aperto nel browser che chiama il server locale | Il server verifica `Host`, `Origin` e un'intestazione propria, come la v1 |

Limiti accettati:

- Chi usa il Mac sbloccato legge la copia locale e può aprire e pubblicare l'archivio.
- Malware sul dispositivo sbloccato e client web alterato possono leggere i dati.
- Un dispositivo nuovo non può riconoscere una versione vecchia.
- Un server o una cartella che non mostra mai la revisione nuova non viene riconosciuto.
- La copia di lavoro e la chiave nel profilo del browser finiscono anche nelle copie di sistema: i backup del Mac (Time Machine) vanno cifrati e la cartella di lavoro sta fuori da ogni cartella sincronizzata.
- Restano visibili dimensioni, numero di blocchi, orari di modifica e, sul server, tempi di accesso.
- Chi può cancellare i file può distruggere quella copia: serve il backup indipendente.
- Gli export CSV, PDF e HTML fatti dall'utente sono in chiaro.

### Perdita e compromissione

- Senza chiave di recupero e senza dispositivi autorizzati i dati cifrati sono persi. Se resta la copia di lavoro locale, si crea una chiave nuova e si ripubblica.
- Persa solo la chiave di recupero, il dispositivo autorizzato legge ancora, ma non può avvolgere di nuovo la chiave non esportabile: si ripubblica in un archivio nuovo.
- Una vecchia chiave di recupero si conserva finché esistono copie o backup che apre.
- Dispositivo compromesso: il server gli nega le letture successive. In una cartella sincronizzata non è possibile. Su richiesta del proprietario si crea un archivio con chiave nuova in una destinazione nuova: protegge ciò che si pubblica da quel momento. Nessuna rotazione automatica.

## Motivazione

Ciò che l'app pubblica è cifrato, con strumenti già presenti nel browser, e si apre solo con un dispositivo autorizzato o la chiave di recupero.

## Conseguenze

- Pubblicazione e backup cifrato delle ultime modifiche richiedono l'app aperta. Chiudendola prima, restano indietro fino alla riapertura, che mostra l'ultimo esito.
- Cancellare i dati del browser richiede di reinserire la chiave di recupero.
- Restano aperti: protezione dei dati su telefono e tablet (SG-35), distribuzione verificabile del client remoto, da approvare prima di usare dati reali sul server.

## Test

- Chiave errata o blocco alterato, troncato o scambiato: nessun dato, nemmeno parziale.
- Secondo dispositivo: sblocco offline di un archivio sintetico con la sola chiave di recupero.
- Nella pubblicazione non compaiono date, nomi o testi della sorgente sintetica.
- Una richiesta al server locale con `Host` o `Origin` estranei viene rifiutata (SG-13).
- Riproporre una revisione precedente produce una segnalazione.

## Ritorno

Prima di SG-26 si sostituisce l'ADR. Dopo, un cambio di schema richiede una nuova versione del formato e la ricifratura su copia, conservando la sorgente. La copia di lavoro in chiaro, se completa di allegati, permette di ripubblicare.
