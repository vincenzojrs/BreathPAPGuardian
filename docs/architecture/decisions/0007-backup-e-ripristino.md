# 0007. Backup indipendente e ripristino

**Stato:** approvata
**Sostituisce:** nessuna. Completa [0001](0001-contratto-e-formato-di-archivio.md), [0002](0002-chiavi-e-modello-di-minaccia.md) e [0006](0006-cartella-sincronizzata.md)

## Contesto

La cartella sincronizzata segue ogni modifica: non protegge da un cloud perso o da un account bloccato. SG-28 aggiunge una copia cifrata a parte, fatta su richiesta, e il modo di ricostruire da quella un archivio vuoto.

## Alternative

- Solo un file da scaricare ovunque: ogni copia completa, e con anni di originali lo spazio si moltiplica.
- Solo una cartella scritta dal server sul Mac: browser e Docker senza backup.
- Ripristinare sopra dati esistenti: richiede di decidere cosa perdere.

## Scelta

- **Formato:** quello del [0005](0005-formato-pubblicato.md), invariato. Cartella e ZIP contengono gli stessi file.
- **Forma:** con il server sul Mac, una cartella scelta a ogni backup, dove si aggiungono solo le differenze. In browser e Docker, uno ZIP senza compressione (i file sono già compressi e cifrati), completo ogni volta. ZIP64 non si usa: fino a 4 GB e 65.534 file.
- **Chiave:** la stessa della cartella sincronizzata, una per archivio. La crea il primo dei due che serve.
- **Controllo:** a ogni backup su cartella i blocchi riusati si rileggono e si autenticano; quelli guasti si riscrivono. La dimensione da sola non basta.
- **Destinazione:** vuota o con un backup dello stesso archivio. Non può essere la cartella dei dati né quella sincronizzata, né contenerle o starci dentro.
- **Ripristino:** solo in un archivio vuoto, controllato nella stessa transazione che lo rende visibile. Ogni file si verifica con `sha256` prima. Dopo, la cartella sincronizzata è scollegata: ricollegandola, le due versioni restano entrambe.

## Motivazione

Un solo formato si scrive e si collauda una volta. Chi ha il Mac paga solo le differenze; gli altri hanno comunque una copia. Nessuna scelta può cancellare dati esistenti.

## Conseguenze

- Il backup su cartella è più lento man mano che cresce: rilegge ciò che c'è.
- Le versioni di una cartella condividono i blocchi: una sola cartella resta una sola copia.
- Lo ZIP richiede spazio temporaneo pari alla copia nel browser.
- Scadenze, conservazione di 12 copie e pulizia restano a SG-37.

## Test

- Blocco mancante, troncato o alterato: riscritto. Backup interrotto: la versione precedente si ripristina.
- Ripristino in un archivio non vuoto, con file mancante o alterato, annullato o senza spazio: archivio invariato.
- Ciò che si vede dopo il ripristino coincide con la sorgente.

## Ritorno

I file sono quelli del formato 1: tornando indietro restano leggibili.
