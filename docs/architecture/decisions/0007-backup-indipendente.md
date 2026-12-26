# 0007. Backup indipendente e ripristino

**Stato:** approvata
**Sostituisce:** nessuna. Completa [0001](0001-contratto-e-formato-di-archivio.md) e [0005](0005-formato-pubblicato.md)

## Contesto

La cartella sincronizzata segue l'archivio: un errore o una cancellazione arriva anche lì. SG-28 aggiunge una copia a parte, nello stesso formato, e il modo di ripartire da quella.

## Alternative

- Un solo file ZIP: più comodo da spostare, ma ogni backup riscriverebbe tutto e il formato non sarebbe più uno solo.
- Scrivere sempre dal browser: niente codice nel server, ma sul Mac servirebbero Chrome o Edge e lo spazio libero del disco non si vedrebbe.
- Ripristinare sopra un archivio con dati: comodo, ma un errore sostituirebbe l'unica copia buona.
- Una chiave diversa per il backup: due chiavi da conservare per gli stessi dati.

## Scelta

- **Destinazione.** Sul Mac scrive il server, nella cartella scelta con la finestra di macOS; la scelta non si salva. In Docker e nel solo browser si usa la scrittura su cartella di Chrome ed Edge. Il ripristino legge la cartella con la normale scelta dei file, in ogni browser.
- **Rifiutate senza scrivere:** cartelle con file estranei o con un altro archivio e, sul Mac, la cartella dei dati e quella sincronizzata.
- **Una versione a sé.** Ogni backup è un manifesto con `parents: []` nella stessa cartella. I blocchi già presenti si riusano solo dopo averli riletti e autenticati; uno guasto si riscrive. `latest` si scrive per ultimo.
- **Una chiave per archivio.** Se l'archivio ha già un'intestazione si usa quella, altrimenti la crea il primo backup. Una cartella sincronizzata vuota, collegata dopo, usa la stessa. Chi ha perso la chiave può crearne una nuova, in una cartella vuota.
- **Dove sta l'intestazione.** Portatile: `publication.header`, anche senza cartella (schema 10 invariato). Browser: la riga `backup` dello spazio `meta` (versione 9 invariata).
- **Ripristino.** Solo in un archivio vuoto: lo verifica anche la transazione finale. Prima si controlla che ci siano tutti i blocchi, poi si copiano e verificano i file, per ultimo una sola transazione rende visibile l'archivio. Si può ripristinare qualunque versione, anche di una cartella sincronizzata.

## Motivazione

Stesso formato e stesso codice della cartella sincronizzata. Rileggere i blocchi scopre un disco che si guasta quando l'originale c'è ancora.

## Conseguenze

- Per ripristinare con dati già presenti serve una copia vuota: altra cartella dati, o altro profilo del browser.
- Dopo il ripristino, la cartella sincronizzata dello stesso archivio risulta divergente e si sceglie (0006).
- Un backup annullato può lasciare blocchi senza manifesto: il successivo li riusa.
- I blocchi appena scritti non si rileggono subito. Promemoria, 12 copie, controllo programmato e pulizia sono in SG-37.
- Safari e Firefox, senza server sul Mac, possono ripristinare ma non fare backup.

## Test

- Backup interrotto dopo ogni scrittura: quelli di prima si ripristinano.
- Blocco mancante o alterato, chiave errata, spazio esaurito, annullamento: l'archivio resta vuoto.
- Dopo il ripristino, stesse tabelle, originali e allegati.

## Ritorno

Revert della PR: i formati non cambiano. I backup restano leggibili da ogni versione che legge 0005.
