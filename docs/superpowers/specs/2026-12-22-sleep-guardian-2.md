# Sleep Guardian 2.0 · Specifica di prodotto e architettura

[Indice del piano e dipendenze](../plans/2026-12-22-sleep-guardian-2.md) · [Metodo di lavoro e collaudo](../plans/2026-12-22-engineering.md)

**Stato:** proposta per la revisione del proprietario. Il documento descrive la versione da costruire, che cambia nome da BreathPAPGuardian a Sleep Guardian. Le scelte tecniche proposte dovranno essere confermate nelle decisioni architetturali (ADR) prima di introdurre dipendenze o cambiare formati persistenti.

## Risultato atteso

Una persona importa sul Mac la SD del ventilatore e, quando disponibili, i dati dei sensori. Può consultare cinque anni di trend, scegliere una notte, osservare il flusso attorno a un evento, confrontarlo con ECG ed EMG, annotare un intervallo e condividere soltanto la selezione. Da telefono e tablet può consultare, ingrandire e annotare via server.

La prima versione comprende tutte e tre le modalità di archiviazione. Restano le statistiche esistenti, il confronto visivo, la scelta e l'ordine dei segnali, gli eventi, i filtri e le esportazioni. Restano fuori nuove correlazioni statistiche, stime degli stadi del sonno, diagnosi, correzione automatica della deriva e modifica collaborativa simultanea. L'uso previsto è esplorativo. Riesaminare il quadro normativo prima di cambiare finalità.

## Cosa conservare e cosa cambiare

Sono stati analizzati [main a ecfa747](https://github.com/vincenzojrs/SleepGuardian/tree/ecfa7473bd3b59183a07f122ba19aa72460f556b) e [il ramo portatile a 0705218](https://github.com/vincenzojrs/SleepGuardian/tree/07052184d57dfdad90d62bb84da152c3b307b7a6). Hanno storie Git distinte. Il ramo portatile contiene tutti i file di main, in versione uguale o più evoluta, ed è il riferimento. La 2.0 è una codebase nuova: porta i lettori ResMed, Philips e Polar e il calcolo Glasgow con i loro test e attribuzioni, e riscrive il resto. La stima del sonno, già disattivata, non viene portata: i risultati salvati si conservano nella migrazione. Mantenere i vincoli GPL indicati nelle [note sulle dipendenze](../../../THIRD_PARTY_NOTICES.md).

| Osservazione | Decisione proposta | Prova di riuscita |
|---|---|---|
| All'avvio si ricostruiscono le notti dai record completi. Anche nel ramo portatile restano i segnali PAP interpretati. | Catalogo e riepiloghi persistenti per notte | Nessuna lettura dei campioni per mostrare trend già indicizzati |
| La media mobile confronta ogni giorno con tutti gli altri. Il completamento delle analisi ridisegna il grafico ripetutamente. | Finestra scorrevole per giorni di calendario e aggiornamenti raggruppati | Risultati invariati con giorni assenti, numero di passaggi lineare |
| La larghezza del canvas cresce con lo storico | Disegno limitato all'area visibile, scorrimento virtuale | Prima e ultima notte selezionabili anche a densità 2× |
| Il ramo portatile ha indici ECG, letture parziali, compressione e backup ZIP | Recuperare questi comportamenti e generalizzarli ai canali densi | Zoom, cursore ed export concordano con gli originali |
| Una nota può comportare la rilettura di tutti gli allegati | Pubblicazione per differenze, verifica in lettura e controllo completo programmato | Nessun allegato storico letto per salvare testo |
| Un ripristino JSON interrotto può ereditare il completamento dal precedente o acquisirlo riaprendo una copia scartata | Associare il completamento alla singola operazione e validarlo sul server | Anteprima incompleta mai attivabile, anche dopo riavvio |

**Evidenze iniziali.** In prove sintetiche su Node 24, la mediana di cinque calcoli della media mobile per una metrica con finestra di un giorno era 16,87 ms su 365 notti e 421,76 ms su 1.825. Con Chromium 156 a densità 2× il canvas di 730 notti raggiungeva 73.180 pixel di larghezza e perdeva il contesto grafico. Simulando 90 risultati Glasgow in cache, 91 disegni hanno occupato 1,36 s su 1,44 s. Con 32 MiB di allegati invariati, la verifica delle due copie durante una pubblicazione ha letto circa 64 MiB. Questi risultati isolano problemi specifici. I tempi sul Mac e su un archivio reale sono ancora da misurare.

## Regole invarianti dei dati

1. **Sorgenti.** Conservare i byte originali importati, percorso logico, versione del lettore, unità e impronta. Un file aggiornato genera una revisione. Conservare separatamente dati interpretati, indici grafici e risultati di analisi. Marcare i record storici già derivati quando gli originali sono irrecuperabili.
2. **Notte.** Un dispositivo PAP per archivio. La data identifica il giorno terapeutico dalle 12 locali del dispositivo alle 12 successive, estremo finale escluso. Preservare segmenti e interruzioni, sessioni multiple e notti con il solo riepilogo. Un file STR può contribuire a più notti. Un sensore esterno si associa alle notti PAP esistenti.
3. **Tempo.** L'orologio PAP è l'asse di riferimento, anche quando il dispositivo non dichiara il fuso. Conservare gli istanti originali esterni. Proiettarli sul fuso PAP scelto e sommare il solo scarto manuale residuo. Un valore positivo sposta a destra. Mostrare sovrapposizione, intervalli mancanti e scarto già applicato all'export. Conferma e annullamento per registrazione. Sospendere associazioni ambigue in caso di salto o ripetizione dell'ora e richiedere verifica.
4. **Fedeltà.** Distinguere zero, assenza, qualità insufficiente e dati ancora in caricamento. Nessun punto inventato tra segmenti. Conservare l'allineamento anche per misure irregolari e finestre HRV. Cursore, statistiche ed export numerici interrogano i campioni alla risoluzione di origine. Gli estremi aggregati servono al disegno.
5. **Parità.** Mantenere [Glasgow](../../glasgow-index.md) sui flussi ResMed supportati a 25 Hz, incluse le nove componenti. Rispettare [copertura degli eventi e unità Philips](../../philips-dreamstation.md). Niente Glasgow da flusso Philips a 5 Hz. Conservare i percentili ponderati per durata dove previsti, le opzioni di esclusione degli zeri e la distinzione tra media Polar sull'intera sessione e sovrapposizione PAP. DreamStation 2 ha copertura sintetica, da distinguere dalla validazione sul dispositivo.
6. **Modifiche.** Il reimport preserva note, media e allineamenti. Segnalare i marcatori rimasti fuori intervallo. Una notte eliminata resta esclusa fino a riabilitazione esplicita. Salvaguardare le altre notti che condividono la sorgente. Spiegare cosa rimane nelle versioni e nei backup e prevedere rimozione definitiva separata con anteprima.

## Componenti e contratti proposti

Interfaccia in JavaScript senza framework né fase di build, divisa in moduli piccoli. Un unico motore di dominio sul client. I Web Worker gestiscono interpretazione, indicizzazione, statistiche e operazioni onerose. La vista riceve solo i dati necessari e può annullare una richiesta superata.

```
engine/   lettori, notti, statistiche, Glasgow (JavaScript puro, provato in Node)
archive/  un contratto unico, tre implementazioni: browser, portatile, server
app/      interfaccia
local/    server locale Python, solo libreria standard
cloud/    servizio su Cloudflare, dati in UE
tests/    unità, browser, dati sintetici, confronto con la v1
```

La 2.0 usa una propria cartella dati e la porta 8766, così convive con la v1 senza toccarne gli archivi. Gli identificativi interni della v1 restano invariati. I dati del browser passano tramite il backup esportato dalla v1.

La cifratura avviene nel client con Web Crypto, uguale per cartella sincronizzata e server, perché la libreria standard di Python non offre AES. Ne segue che la pubblicazione cifrata richiede l'app aperta: da confermare in SG-04.

| Contratto logico | Risultato osservabile |
|---|---|
| `listNights(range, cursor)` | Pagina di date, durata, copertura e disponibilità dei canali |
| `getTrend(range, metrics, filters)` | Riepiloghi ordinati, unità, stato dei dati e giorni mancanti |
| `getNight(key)` | Intervalli PAP, impostazioni, eventi, statistiche, annotazioni e riferimenti ai canali |
| `getSignalWindow(channel, start, end, resolution, signal)` | Segmenti sovrapposti, valori originali oppure estremi per pixel, qualità e interruzioni. Annullabile |
| `saveAnnotation(change, expectedRevision)` | Nuova revisione durevole o conflitto esplicito, allegati caricati separatamente |
| `importSources(files, options)` e `exportArchive(revision)` | Avanzamento, esito verificabile, errori per sorgente, ripresa sicura e trasferimento a blocchi |

Sono interfacce interne ai dispositivi autorizzati. Sul server remoto circolano riferimenti opachi, revisioni e blocchi cifrati. Anche le richieste per data o canale vengono risolte dal catalogo decifrato sul client.

- Indicizzare per archivio, notte, segnale e intervallo. Per una vista larga scegliere il livello più dettagliato compatibile con i pixel disponibili. Memorizzare estremi e lacune. Limitare la cache per byte. Un confine di blocco fisico non interrompe un tratto continuo.
- Aggiornare statistiche e indici soltanto per sorgenti, parametri o algoritmi cambiati. Distinguere riepilogo Glasgow e dettaglio per respiro. Il cursore usa un livello separato e il disegno segue i fotogrammi del browser.
- Confrontare in CI i risultati del motore nuovo con quelli della v1 sugli stessi input. Mantenere disponibili i lettori dei formati storici.

## Scambio con i sensori

Accettare ancora PolarPAP v1 in cartella o ZIP. Per i produttori controllati dall'utente, proporre un formato aperto con manifest JSON versionato, esempi sintetici e validatore Python. Lo schema è congelato nell'[ADR 0004](../../architecture/decisions/0004-formato-di-scambio-dei-sensori.md), con test di conformità.

| Tipo | Rappresentazione |
|---|---|
| Registrazione | Identificativo stabile, sorgente, versione, fuso, eventuale scarto già applicato, elenco dei canali e segmenti ordinati |
| Canale regolare | Unità, tipo numerico nativo little-endian, inizio Unix ns come stringa decimale, frequenza razionale, conteggio, file binario e impronta per segmento |
| Serie irregolare | CSV UTF-8 con `timestamp_unix_ns`, `value` e qualità facoltativa. Conservare gli interi temporali senza conversione preventiva a floating point |
| Finestra o evento | Inizio e fine quando disponibile, valore o tipo, qualità e segmento. Gli intervalli sono semiaperti |

Consentire una o più serie indipendenti. Per un CSV semplice offrire una mappatura esplicita di colonne, unità e tempo. Mostrare problemi per canale prima di salvare. Isolare i canali illeggibili, permettere di confermare i validi, preservare la provenienza e impedire associazioni silenziose. L'archivio può comprimere senza perdita in blocchi indipendenti. Parquet resta un'opzione da confrontare per analisi esterne. Non è stato misurato nel confronto iniziale.

## Archivi e confini di fiducia

| Modalità | Percorso utente | Persistenza proposta |
|---|---|---|
| Browser | Consultazione leggera indipendente, con indicazione della quota ed export | IndexedDB, senza librerie salvo ADR. Verificare spazio e possibilità di salvataggio prima dell'import |
| Portatile, principale iniziale | Uso offline sul Mac, con passaggio guidato tra computer | SQLite e file locali. Pubblicazioni immutabili cifrate nella cartella sincronizzata di Proton Drive, Google Drive o Dropbox. Un solo editor alla volta |
| Server privato UE | Stesso archivio da dispositivi autorizzati, consultazione e annotazioni mobili | Cloudflare Workers per il servizio autenticato, D1 per versioni e permessi, R2 per i blocchi cifrati, con D1 e R2 in giurisdizione UE ([ADR 0003](../../architecture/decisions/0003-server-su-cloudflare.md)) |

Ogni archivio ha una sola destinazione principale attiva. Trasferire mediante copia, verifica, conferma e disattivazione delle scritture sulla vecchia destinazione. Gli archivi del browser rimangono separati fino a import esplicito. Non sincronizzare un database SQLite aperto. Una cartella sincronizzata non dimostra che la pubblicazione visibile sia la più recente. Confermare la sincronizzazione prima del cambio di editor, conservare entrambe le versioni in conflitto. Sul server usare verifica atomica della revisione attesa.

### Riservatezza e recupero

- Prima dell'invio cifrare e autenticare sui dispositivi originali, cataloghi, nomi, note, indici e backup tramite librerie consolidate. Chiavi separate per archivio e condivisione. Recupero offline sotto controllo del proprietario. Provare recupero e revoca dispositivo. Esplicitare il rischio di perdita definitiva delle chiavi.
- Separare autenticazione con passkey e sblocco dei dati. Il server di sviluppo attuale rimane locale. Il servizio remoto richiede TLS, autorizzazioni per archivio, gestione delle sessioni e protezione degli aggiornamenti del client. Un client web alterato può leggere dati sbloccati. Approvare il modello di minaccia e la distribuzione verificabile prima di usare dati reali.
- Sul server blocchi, manifesti e database risiedono in UE. L'elaborazione può avvenire anche fuori UE, solo su blocchi cifrati e metadati, e i log tecnici del fornitore possono essere conservati fuori UE (ADR 0003). Verificare residenza, contratto con il fornitore, subfornitori, trasferimenti, retention, cancellazione e gestione incidenti. Registrare solo dati tecnici minimi. Documentare metadati residui, tra cui dimensioni e tempi di accesso. La conformità richiede una valutazione sul servizio effettivo.
- Backup indipendente cifrato mensile su un disco del proprietario. Conservare 12 copie mensili, con controllo completo mensile e prova di ripristino trimestrale. Dopo un mese senza backup valido avvisare e indicare l'ultimo esito. Verificare anche sul browser mediante esportazione guidata, senza promettere esecuzione a browser chiuso.

### Condivisione

Una selezione esplicita di notti, intervalli e segnali alimenta PDF, HTML interattivo autonomo in sola lettura e link. Escludere di default note, media, nomi file e identificativi personali. Mostrare anteprima ed estensione dei dati inclusi. Conservare l'export CSV. Il report HTML funziona offline e non può accedere all'archivio dell'app.

**Prova di minimizzazione per SG-38, SG-39 e SG-40.** Selezionare due minuti di flusso. Includere nella sorgente una nota con titolo privato, un evento esterno ai due minuti e un canale nascosto. Verificare l'assenza di tutti e tre anche nei grafici disegnati, nei dati incorporati e nei metadati. Non includere statistiche riferite all'intera notte se la selezione è parziale. Costruire il report dalla selezione filtrata prima di disegnare o serializzare. Verificare anche il caso positivo con note autorizzate.

Per il link, inviare al server solo la copia selezionata e cifrata con chiave indipendente, anche se la sorgente è portatile. Codice casuale generato dall'app, comunicato su un canale separato, senza account del destinatario. Scadenza modificabile di sette giorni per impostazione iniziale. Verificare scadenza e revoca a ogni accesso. Nessuna chiave nei log o negli URL. Le copie già ricevute restano al destinatario.

## Esperienza e direzione visiva

La direzione visiva si sceglie alla fine, dopo l'anteprima locale (SG-42). Fino ad allora l'interfaccia è essenziale, con colori, spazi e testi definiti in un solo punto. Il proprietario sceglie la direzione prima del restyling. Preparare alternative basate sugli stessi dati sintetici per due compiti concreti, individuare un cambiamento nei trend ed esaminare due minuti attorno a un evento. Confrontare leggibilità, densità, orientamento temporale e costo delle interazioni. Lasciare la scelta estetica a una sessione dedicata.

Dopo l'approvazione documentare tipografia, spaziatura, colori semantici, assi, unità, cursore, zoom, gesture, tastiera, focus, stati vuoti, caricamenti ed errori. Catalogo eseguibile dei componenti con esempi e test visivi approvati. Storybook è un candidato. Non affidare il significato al solo colore. Le correzioni funzionali e di accessibilità possono precedere il restyling.
