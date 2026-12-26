# 0006. Cartella sincronizzata: versioni, differenze, secondo Mac

**Stato:** approvata
**Sostituisce:** nessuna. Completa [0001](0001-contratto-e-formato-di-archivio.md) e [0005](0005-formato-pubblicato.md)
**Completata da:** [0007](0007-backup-e-ripristino.md)

## Contesto

SG-27 usa il formato pubblicato in una cartella di Proton Drive, Google Drive o Dropbox, condivisa da più Mac. L'app non sa se il cloud ha consegnato l'ultima versione, e due Mac possono scrivere insieme.

## Alternative

- Scegliere la versione da `latest`: due Mac se lo sovrascrivono e una versione sparirebbe senza avviso.
- Sola lettura a ogni apertura, come nella v1: un clic in più ogni volta anche con un solo Mac.
- Fondere le versioni in automatico: può unire scelte in conflitto, per esempio una notte esclusa da un Mac e annotata dall'altro.
- Fermare la pubblicazione se un file locale è perso: un solo file bloccherebbe la copia di tutto.

## Scelta

### Versioni attuali

Le versioni attuali sono i manifesti che nessun altro cita in `parents`. `latest` si continua a scrivere, ma non decide. Se un manifesto attuale cita un precedente che non c'è, la cartella è arrivata a metà: non si pubblica e non si carica.

`base` è l'ultima versione pubblicata o caricata da questo Mac.

| Cartella rispetto a `base` | Modifiche locali | Esito |
|---|---|---|
| Uguale | no / sì | Pubblicato / si pubblica |
| Discende da `base` | no | Modifiche bloccate finché non si carica la versione nuova |
| Discende da `base` | sì | Divergenza |
| Più versioni attuali | qualunque | Divergenza |
| `base` non c'è | qualunque | Cartella più vecchia o incompleta: non si pubblica |

In una divergenza si pubblica prima la versione locale, così le versioni stanno tutte nella cartella. L'utente ne sceglie una e il nuovo manifesto cita in `parents` quelle mostrate per intero all'utente: una arrivata o completata dopo resta da scegliere. Se nella cartella alla versione di questo Mac mancano dei blocchi, prima di caricarne un'altra si riscrive.

### Continuare senza ciò che manca

Se il file non arriva, l'utente può continuare da questo Mac ("Ripubblica" se la cartella è tornata indietro). La nuova versione cita solo `base` e le versioni da cui `base` discende: il lavoro di un altro Mac non si scavalca, resta una versione da scegliere. Ciò che era incompleto o illeggibile si ricorda come lasciato da parte e non fa più aspettare. Di una versione incompleta l'app lo dice, non la si può scegliere, e scegliendone un'altra non la si cita: quando arriva si ripresenta.

Un caricamento non parte se su questo Mac ci sono modifiche non pubblicate, e una scelta si ferma se nel frattempo le versioni sono cambiate.

### Differenze

- Un originale o un allegato con la stessa impronta di uno già in `base` riusa i suoi `chunks`, senza essere riletto.
- Un blocco si salta solo se questo Mac ne conosce la dimensione e il file c'è con quella dimensione.
- Un risultato Glasgow da solo non fa partire una pubblicazione: ogni Mac lo ricalcola.

### File persi

Aggiunta al formato, versione ancora 1: in una sorgente o in un allegato `"chunks": null` significa "già perso quando è stato pubblicato". Un elenco vuoto resta un file vuoto. Il resto si pubblica e l'app elenca i file mancanti. Se il file è già in `base`, resta nella copia.

### Caricamento su un Mac

Una versione si adotta solo se manifesto e tabelle si autenticano e tutti i suoi blocchi ci sono. Si scaricano i file che mancano, poi una sola transazione sostituisce l'archivio locale.

## Motivazione

I manifesti sono immutabili e hanno nomi diversi: il cloud non li sovrascrive, quindi nessuna versione si perde. La conferma serve solo quando cambia il Mac.

## Conseguenze

- Con il cloud in ritardo si può modificare una versione superata: diventa una divergenza, non una perdita.
- Le note scritte solo nella versione scartata non passano in quella scelta. L'app le elenca prima della scelta; la versione resta nella cartella.
- L'archivio locale passa allo schema 10 e il codice precedente non lo apre.
- I manifesti si accumulano fino alla pulizia (SG-37). Ogni Mac ricorda i precedenti già letti, per non riaprirli.
- La cartella sincronizzata c'è solo con il server locale sul Mac, non in Docker né nel solo browser.

## Test

- Tutte le righe della tabella, anche con copie in conflitto del cloud e manifesti arrivati a metà.
- Una nota di solo testo non rilegge originali e allegati.
- Caricamento interrotto: resta l'archivio di prima.

## Ritorno

Prima del primo uso con dati reali si sostituisce questo ADR. Dopo, un cambio di formato richiede una versione 2.
