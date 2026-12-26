# Sleep Guardian 2.0 · Piano di implementazione

> **Per gli agenti:** applicare Superpowers Subagent-Driven Development per i ticket assegnati. Usare Executing Plans solo per l'esecuzione individuale concordata. L'avanzamento, dopo la pubblicazione, si segue su GitHub Issues.

**Obiettivo:** consultare cinque anni di dati PAP e sensori con tempi prevedibili, mantenere gli originali e trasferire l'archivio in sicurezza.

**Architettura:** codebase nuova su `main`, con un motore dati portato dalla v1 e tre archivi dietro un unico contratto. La v1 (BreathPAPGuardian) resta conservata e utilizzabile fino al rilascio.

**Documenti da leggere insieme:** [specifica e invarianti](../specs/2026-12-22-sleep-guardian-2.md) · [metodo di lavoro, test e rilascio](2026-12-22-engineering.md) · [issue della versione 2](https://github.com/vincenzojrs/SleepGuardian/issues?q=is%3Aissue%20SG-)

## Decisioni del proprietario

| Tema | Scelta |
|---|---|
| Nome | Sleep Guardian. Cambiano nome visibile e repository (`SleepGuardian`), non gli identificativi interni della v1 |
| Codebase | Nuova, su `main`. Versioni attuali conservate con tag e rami `legacy/` |
| Motore dati | Lettori ResMed, Philips, Polar e Glasgow portati con i loro test. Il resto è nuovo |
| Interfaccia | JavaScript senza framework né fase di build, a moduli piccoli |
| Perimetro 2.0 | Browser, portatile e server UE, condivisione inclusa |
| Design | Alla fine, sopra un'interfaccia essenziale funzionante |

## Vincoli comuni

- Gli ID `SG-01` … `SG-45` sono stabili. I numeri GitHub verranno assegnati alla pubblicazione, dopo il merge di questo piano.
- Una PR per modifica, revisione indipendente sul commit finale, merge e rilascio manuali del proprietario. Fermarsi davanti a dubbi sostanziali, cambi di architettura, sicurezza, formato persistente o semantica dei dati. Registrare la decisione prima di implementarla.
- Usare solo dati sintetici in GitHub, CI e contesti degli agenti. I dati reali entrano solo da SG-31, su copia e con autorizzazione. Conservare attribuzioni e licenze.
- Ogni riga descrive un risultato dimostrabile. Implementare insieme i livelli necessari per quel risultato.

## Casi da sottoporre a revisione mirata

| Caso | Esito necessario | ID |
|---|---|---|
| Secondo ripristino interrotto dopo un primo ripristino riuscito | Nessuna promozione, anche dopo riavvio | 01 |
| STR condiviso, cancellazione e successiva rilettura della SD | Altre notti integre e cancellazione rispettata | 20 |
| Ora locale ripetuta o scarto già applicato | Nessuna associazione silenziosa e nessun doppio scarto | 23 |
| Risposta tardiva per una notte precedente | La vista attiva non cambia | 16 |
| Revoca mentre il destinatario sta consultando il report | La richiesta successiva viene rifiutata | 40 |

## Ordine di lavoro

La colonna **Dipende da** contiene i prerequisiti diretti. Un trattino indica lavoro avviabile appena approvato. Alla fine di M3 esiste un'anteprima locale completa. Fino al rilascio la v1 portatile resta la versione di riferimento.

### M0 · Fondamenta

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 01 | Correggere il ripristino nel portatile | - | Dopo un ripristino valido, interrompere il successivo e riaprire l'anteprima. Il server rifiuta l’attivazione anche dopo lo scarto e la riapertura da una copia di recupero. Nessun backup completo da un’anteprima parziale. Vale anche dopo un backup ZIP valido. PR verso `feature/portable-archive`: [#14](https://github.com/vincenzojrs/SleepGuardian/pull/14). Il ramo `main` riceve solo un avviso nel README. |
| 02 | Conservare la v1 e cambiare nome | 01 | Tag `v1-browser` (sul commit `d525b2f`, senza i file degli agenti) e `v1-portable`, rami `legacy/browser` e `legacy/portable`, release che spiega quale usare. Rinominare la repository in `SleepGuardian`. Nessun force push e nessun ramo cancellato. La v1 portatile si avvia dal ramo conservato con dati sintetici. |
| 03 | Aprire la nuova codebase con verifiche obbligatorie | 02 | Una PR toglie la vecchia app da `main` e crea lo scheletro, mantenendo cronologia, `LICENSE`, `THIRD_PARTY_NOTICES.md` e la documentazione delle parti portate. Verificare ed estendere `AGENTS.md`, le skill e il modello ADR. CI riproducibile con un controllo fallito dimostrato. Proteggere `main` e verificare con un’identità agente che solo il proprietario possa fare merge. |
| 04 | Decidere contratto di archivio, formato e chiavi | 02 | ADR su contratto comune ai tre archivi, formato persistente, gestione delle chiavi e modello di minaccia. Valutare che la pubblicazione cifrata richiede l’app aperta. Il proprietario approva prima dell’implementazione. |
| 05 | Preparare la notte sintetica e i carichi | 03 | Generare la notte campione con segmenti, eventi, media, riferimenti e risultati attesi calcolati in modo indipendente, compreso un caso con un frammento mancante. Ripetere i quattro carichi sintetici con e senza cache. Registrare tempi, letture, memoria e grafici effettivamente disegnati. Sulla v1 le stesse misure fanno da riferimento. |

### M1 · Motore

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 06 | Leggere ResMed EDF e costruire le notti | 05 | Portare il lettore con i suoi test. Stessi segmenti, unità, riepiloghi STR e confini del giorno terapeutico della v1, inclusi i file con sola intestazione. |
| 07 | Leggere Philips DreamStation 1 e 2 | 05 | Portare i lettori con i loro test. Stessi eventi, coperture e unità della v1. Dati corrotti e AHI mancante restano segnalati. |
| 08 | Leggere PolarPAP | 05 | Cartella e ZIP, ordine e qualità dei segmenti, orari interi, scarto già applicato non sommato due volte, annullamento del caricamento. |
| 09 | Calcolare Glasgow | 06 | Le nove componenti e il totale coincidono con la v1 sui flussi ResMed a 25 Hz. Nessun Glasgow da flusso Philips a 5 Hz. |
| 10 | Confrontare in automatico i numeri con la v1 | 07, 08, 09 | Gli stessi dati sintetici passano nella v1 e nel motore nuovo. La CI fallisce e indica la grandezza che diverge. |
| 11 | Calcolare statistiche e medie mobili a costo lineare | 06 | Medie per giorni di calendario identiche con buchi e valori assenti. Il conteggio delle operazioni cresce linearmente anche senza smoothing. |

### M2 · Archivi locali e interfaccia essenziale

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 12 | Riaprire i trend PAP nel browser | 04, 06 | Dopo un import, riaprire da IndexedDB usando solo il catalogo. Confrontare date, copertura e riepiloghi con la lettura precedente. |
| 13 | Riaprire i trend PAP dall’archivio portatile | 12 | Medesima vista da SQLite senza scaricare originali, media o vettori PAP. Avviare l’app su Mac e con Docker. |
| 14 | Aggiungere una notte dalla SD e riprendere dopo errore | 13 | SD ripetuta senza duplicati. Un file aggiornato rigenera solo le notti coinvolte. Ripresa dopo interruzione con le fonti precedenti disponibili. |
| 15 | Scorrere cinque anni di trend | 11, 12 | Canvas entro l'area visibile, prima e ultima barra selezionabili. Test a densità 1× e 2× con cambio delle metriche. Con 90 risultati in cache evitare 91 disegni completi. Un nuovo risultato compare senza ridisegnare una vista nascosta. Conservare i filtri delle viste della v1. |
| 16 | Esplorare la notte selezionata | 13, 15 | Dal trend aprire il flusso a risoluzione adatta ai pixel in entrambi gli archivi. Conservare picchi, lacune e campioni esatti allo zoom. Annullare la richiesta in corso e ignorare risposte obsolete. Navigando su 30 notti la cache resta entro il limite in byte. Il valore sotto il cursore corrisponde al campione. Il movimento lascia invariata la curva di base e preserva tooltip e indicatori negli spazi vuoti. Aprire la notte campione e confrontare segmenti, eventi e riferimenti con i risultati attesi. Un frammento mancante produce un errore localizzato. Scegliere, riordinare per trascinamento e filtrare i segnali, ritrovando la scelta alla riapertura. |
| 17 | Consultare pressioni, perdite ed eventi | 07, 16 | Preservare overlay EPAP, unità, STR e intervalli Philips inclusi quelli a cavallo del mezzogiorno. Parità di statistiche con gli esempi verificati. |
| 18 | Riutilizzare Glasgow alla riapertura | 09, 16 | In entrambi gli archivi riaprire il trend senza rileggere il flusso invariato. Un cambio di algoritmo o flusso aggiorna solo i risultati interessati. |
| 19 | Consultare HR, RR, HRV ed ECG Polar | 08, 16 | Leggere sia cartella sia ZIP, mantenere ordine e qualità dei segmenti. I trend usano i riepiloghi senza aprire ECG. Mostrare due minuti di ECG a finestre, con blocchi compressi e confini di blocco uguali al file ricomposto. |
| 20 | Eliminare una notte senza danneggiare le adiacenti | 14 | Escludere la notte anche dopo reimport di uno STR comune. Verificare riabilitazione esplicita e conservazione delle altre date. |
| 21 | Annotare con testo, immagini, video e audio | 16, 20 | Creare, modificare, rivedere e rimuovere una nota sincronizzata nei grafici. Dopo riavvio testo, titolo e intervallo coincidono. Aggiungere e riprodurre i tre tipi, conservando i JPEG storici. Aprire la notte senza scaricare i media e segnalare l'allegato indisponibile senza bloccare i segnali. Una nota non invalida le statistiche. Le note sopravvivono al reimport, alla ripresa e all’eliminazione di altre notti. Segnalare i marcatori rimasti fuori intervallo. |
| 22 | Importare sensori esterni e CSV | 13, 16 | Approvare il contratto di scambio. Un produttore valida il manifest e un CSV sintetico, l'utente li importa e vede i punti originali sulla notte scelta. Mappare colonne e unità, mostrare righe problematiche, confermare i canali validi. Il reimport non duplica le serie. |
| 23 | Confermare e annullare lo scarto di un sensore | 19, 22 | Anteprima comune con fuso, sovrapposizione e scarto residuo. Verificare shift Polar già applicato, cambio d'ora e ripristino dei tempi iniziali senza modificare gli originali. |
| 24 | Confrontare EMG a 1 kHz e flusso PAP | 22 | Validare un tratto regolare binario di otto ore. Aprire panorama e dettaglio, rispettare la frequenza e distinguere una pausa da un confine di blocco. |
| 25 | Esportare un segnale a piena risoluzione | 17 | Scaricare CSV della finestra o del segnale intero anche se il grafico usa un'anteprima. Confrontare valori, tempi, unità e durata senza materializzare l'intero export in memoria. |
| 46 | Raggiungere un orario della notte scrivendolo | 16 | Da un campo "Vai all'ora", come nella v1, tutti i grafici si spostano sull'orario scritto. Fuori dalla notte la vista resta ferma e lo dice. |
| 47 | Vedere Glasgow durante la notte | 16, 18 | Mappa delle componenti e curve scelte sullo stesso asse dei segnali, con zoom e cursore condivisi. Statistiche per respiro. Colonne uguali alla v1. Una pausa non sembra un valore zero. |

### M3 · Recupero e migrazione

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 26 | Cifrare l’archivio e recuperarlo su un secondo dispositivo | 04, 13 | Approvare modello di minaccia e gestione chiavi. Provare sblocco offline di un archivio sintetico nuovo con chiave di recupero. Chiave errata o blocco alterato non espongono dati parziali. |
| 27 | Pubblicare nella cartella sincronizzata e cambiare Mac | 21, 26 | Su una nuova destinazione cifrata sincronizzare una revisione e leggerla da una seconda copia. Salvare testo senza rileggere gli allegati storici. Nessun SQLite attivo nella cartella. Confermare l'editor, mantenere l'ultima versione valida se mancano blocchi, preservare le due versioni divergenti. Verifica delle cartelle locali dei tre provider. |
| 28 | Recuperare un backup indipendente | 21, 26 | Esportare a blocchi una revisione coerente e ripristinarla in una copia vuota. Provare allegati condivisi, spazio insufficiente, file mancante e annullamento senza sovrascrittura. Mostrare quota e spazio richiesto. Esportare e reimportare esplicitamente senza unire archivi diversi. In caso di quota esaurita il catalogo attivo resta coerente. |
| 29 | Migrare gli archivi portatili v1-v3 | 19, 20, 23, 28 | Importare su copia pubblicazioni v1-v3 incluse quelle con ECG compresso. Confrontare inventario, impronte, marcatori, esclusioni e analisi. Anteprima e ritorno alla sorgente. Conservare i risultati salvati della stima del sonno, che non viene più mostrata. I canali esterni non Polar con scarto e correzione dell’orologio (`offset`, `ppm`) restano allineati come nella v1. |
| 30 | Leggere i backup JSON e ZIP della v1 | 19, 20, 23, 28 | Aprire backup browser v2, JSON v3 e ZIP v4 su copie isolate. Verificare i controlli disponibili e bloccare l'attivazione di ripristini incompleti o sconosciuti. È il percorso per portare i dati dal browser della v1. I canali esterni non Polar con scarto e correzione dell’orologio (`offset`, `ppm`) restano allineati come nella v1. |
| 31 | Provare la parità con la v1 su una copia privata | 10, 14, 17, 18, 23, 24, 25, 27, 29, 30, 46, 47 | Con autorizzazione del proprietario, confrontare su una copia conteggi, notti, statistiche, note e media. Nessuna differenza numerica irrisolta. È l’anteprima locale completa. Verificare una per una le funzioni elencate nella sezione Features del README della v1, esclusi i report PDF, verificati in SG-38. |

### M4 · Server UE

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 32 | Approvare fornitore, infrastruttura e rischi | 04 | Confermare con un ADR servizio, database e storage. Approvare fornitore, residenza in UE, contratto, subfornitori e registro dei rischi prima di costruire il servizio. |
| 33 | Accedere con un dispositivo autorizzato | 26, 32 | In ambiente di prova autenticarsi con passkey, sbloccare un catalogo cifrato, revocare il dispositivo e negare ulteriori letture remote. |
| 34 | Aprire una notte cifrata dal server | 16, 33 | Caricare dal Mac una notte e ritrovarla sul secondo dispositivo. Leggere solo catalogo e finestre richieste. Ispezionare traffico, log e persistenza per escludere contenuti sanitari in chiaro lato server. |
| 35 | Consultare e annotare dal telefono | 21, 34 | Consultare, ingrandire e annotare su telefono e tablet. Una modifica concorrente genera conflitto recuperabile. La perdita di rete non produce un falso salvataggio. |
| 36 | Cambiare destinazione principale | 27, 28, 34 | Copiare da Drive al server e viceversa. Verificare la nuova copia prima di confermare. Un'interruzione lascia attiva la sorgente. Impedire due destinazioni di scrittura per lo stesso archivio. |
| 37 | Verificare backup programmati e recupero | 36 | Verificare anche il percorso guidato del browser. Simulare scadenze, dispositivo spento e guasto della destinazione. Visualizzare ultimo backup valido, applicare la retention e ripristinare da storage indipendente. Pulire i blocchi non più usati, calcolati dal client con la chiave, mostrando un'anteprima e senza toccare quelli di versioni conservate. |

### M5 · Condivisione

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 38 | Esportare un PDF con selezione esplicita | 17, 18, 21, 47 | Anteprima delle sole notti, finestre e serie scelte. Rispettare ordine e modalità Glasgow. Controllare anche titoli, indicatori disegnati e riepiloghi dell’intera notte con la prova di minimizzazione descritta nella specifica. |
| 39 | Aprire un report HTML offline | 38 | Riutilizzare la selezione, mostrare zoom e cursore senza rete o accesso all'archivio. Una nota con markup viene resa come testo. Verificare le esclusioni anche nei dati incorporati. |
| 40 | Condividere e revocare un report | 33, 39 | Cifrare la selezione con chiave separata. Provare link e codice separati, scadenza predefinita di sette giorni, codice errato e revoca a sessione aperta. Nessun accesso all'archivio principale. |
| 41 | Verificare cancellazione e gestione incidenti | 37, 40 | Provare cancellazione, gestione di copia storica, revoca e risposta a un incidente su dati sintetici. |

### M6 · Design e rilascio

| ID | Ticket proposto | Dipende da | Consegna e prove di accettazione |
|---|---|---|---|
| 42 | Scegliere la direzione visiva | 31 | In una sessione dedicata confrontare prototipi con gli stessi compiti e dati. Registrare scelta e motivazioni del proprietario prima del restyling. |
| 43 | Applicare design system e restyling | 35, 37, 40, 42 | Mostrare un grafico sincronizzato in un catalogo con token approvati. Verificare tastiera, contrasto, gesture, lacune, errori e screenshot. Sottoporre al proprietario prima di estendere il sistema. Dopo l’approvazione, estendere il sistema alle schermate esistenti. |
| 44 | Qualificare le tre modalità sulla stessa storia | 31, 35, 36, 37, 40, 43 | Stessi dati, azioni e recuperi producono risultati equivalenti. Pubblicare matrice dei test, P95 e letture con lo storico di cinque anni. Nessuna regressione numerica irrisolta. |
| 45 | Qualificare il rilascio e il ritorno alla v1 | 03, 41, 44 | Simulare aggiornamento, ripristino e rollback su una copia. Consegnare rapporto, istruzioni, limiti e changelog al proprietario per la decisione di rilascio. Verificare l’avvio nel browser, su Mac e con Docker. |

## Rischi da conoscere

- Il server nella 2.0 allunga l'attesa del rilascio: M4 e M5 lo bloccano. L'anteprima di M3 riduce il problema.
- Il design alla fine comporta rilavorazione. Per limitarla, colori, spazi e testi stanno fin da subito in un solo punto.

## Come leggere la proposta

La chiusura di SG-45 indica che le evidenze sono pronte. Solo il proprietario autorizza il rilascio. Un ticket chiuso senza consegna o riaperto richiede di riesaminare i suoi dipendenti.
