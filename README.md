# Sleep Guardian

Riscrittura di BreathPAPGuardian, in corso: `main` contiene solo una prima pagina di prova, non ancora un'applicazione da usare. Vedi il [piano della 2.0](docs/superpowers/plans/2026-12-22-sleep-guardian-2.md).

## Quale versione usare

La v1 portatile, fino al rilascio della 2.0: ramo [`legacy/portable`](https://github.com/vincenzojrs/SleepGuardian/tree/legacy/portable), con le sue istruzioni nel README. La [release della v1](https://github.com/vincenzojrs/SleepGuardian/releases/tag/v1-portable) spiega le differenze con la versione browser.

## Provare la 2.0

Importa la scheda SD ResMed o Philips (DreamStation 1 e 2) e mostra le notti in un grafico che scorre e in una tabella; alla riapertura legge solo il catalogo. Gli episodi di russamento e di limitazione di flusso si contano dagli originali solo quando si scelgono, dalle notti più recenti, e non si salvano. Le metriche scelte si ricordano nel browser. La stessa cartella si può scegliere di nuovo quando si vuole: entrano solo i file nuovi o cambiati, le versioni precedenti si conservano e si ricalcolano solo le notti coinvolte. Se un import si interrompe, quello che c'era resta: basta rifarlo.

Dalla notte, "Escludi la notte" la toglie da grafico, tabella, calcoli e fascia Polar, anche dopo aver riletto la scheda SD; le altre notti non cambiano. "Ripristina", nella pagina iniziale, la riporta com'è, con ciò che nel frattempo è stato importato. Se nel frattempo si reimporta la stessa registrazione Polar, si può collegare solo a un'altra notte, e lì resta. Escludere non cancella nulla: i dati restano nell'archivio e sul disco, e non si libera spazio.

Nella notte si scrivono note: doppio clic su un grafico per un istante, o "Annota l'intervallo visibile", e si possono correggere gli orari a mano. Una nota ha titolo, testo e immagini, audio o video (fino a 200 MB ciascuno), conservati come sono (gli SVG non si accettano, perché possono contenere codice): se il browser non sa mostrare un formato (per esempio HEIC in Chrome) resta "Scarica". Gli allegati si leggono solo aprendo la nota. Le note restano dopo un reimport e spariscono e tornano con la notte esclusa; se finiscono fuori dai tratti registrati sono segnalate, non spostate. "Rimuovi" le cancella per sempre, con i loro allegati: non si recuperano.

Scelta una barra, "Apri la notte" mostra le curve dei segnali, rilette dagli originali. Si trascina per ingrandire e, con Maiusc, per spostarsi; le frecce spostano, Esc torna alla notte intera e un clic su un evento porta ai due minuti attorno. "Vai all'ora" porta all'orario scritto, sull'orologio dell'apparecchio: la durata scelta resta, e dalla notte intera si stringe a dieci minuti. Da lontano ogni pixel mostra minimo e massimo, da vicino i campioni; il valore sotto il cursore è sempre un campione originale. I segnali si scelgono con le caselle e si riordinano trascinandoli o con i pulsanti: la scelta resta nel browser. Se manca un originale la notte si apre lo stesso e dice cosa manca.

Per le notti con il flusso ResMed a 25 Hz si calcola il Glasgow Index, un indice sperimentale sulla forma del flusso (non è una diagnosi). Parte da solo all'apertura e dopo ogni import, dalle notti più recenti: nel grafico c'è il totale (0-9), nella notte anche le nove componenti e le ore analizzate. Il riepilogo si salva nell'archivio: alla riapertura non si rilegge il flusso, e si ricalcola solo se cambiano il flusso di quella notte o l'algoritmo. Tra i segnali della notte c'è anche il grafico Glasgow, con lo stesso intervallo e lo stesso cursore: una mappa del totale e delle componenti nel tempo, oppure le curve che si scelgono. Il dettaglio per respiro, da cui vengono anche minimo, mediana, percentili e media, non si salva: si ricalcola quando si apre la notte, dopo i segnali. Senza flusso, o con quello Philips a 5 Hz, è "non disponibile".

Dalla pagina si importa anche una registrazione della fascia Polar (PolarPAP, cartella o ZIP). Prima di salvare si vedono gli orari sull'orologio del ventilatore, il fuso (modificabile) e lo scarto già applicato, e si conferma la notte proposta; senza nessuna notte in comune non si salva. Nella notte compaiono battito, intervalli R-R, HRV ed ECG, con lo stesso asse del ventilatore: l'ECG fino a 10 minuti di finestra. Nel grafico ci sono FC media e RMSSD media, sull'intera registrazione e, con più registrazioni nella stessa notte, pesate sui campioni. "Nascondi" toglie la registrazione dalle viste ma lascia gli originali: reimportandola torna. L'ECG è salvato a blocchi compressi senza perdita, ricomposti identici all'originale.

Dalla pagina si importano anche i dati di altri sensori, per esempio un logger EMG: una registrazione con `manifest.json` (cartella o ZIP, con canali a tempi CSV o binari a frequenza fissa), il CSV del logger o un CSV con una colonna di tempo e una o più di valori. Il formato è descritto nell'[ADR 0004](docs/architecture/decisions/0004-formato-di-scambio-dei-sensori.md) e chi lo produce lo controlla con `python3 tools/validate_sensor.py <cartella|zip>`. Prima di salvare si vedono orari, scarto già applicato, problemi riga per riga (i primi 20) e canali illeggibili; si scelgono canali, nomi, unità, notte e, per i CSV, colonna del tempo, frequenza e inizio se l'ora non è nel file. Al massimo 128 MB per registrazione: otto ore a 1 kHz stanno in due canali binari a 16 bit, non in CSV. Dei canali binari la notte intera si disegna da un riassunto e, ingrandendo, si leggono solo i campioni che servono. Dove un sensore si è fermato la linea si interrompe: l'anteprima conta le pause e la notte elenca le prime 20, ognuna apre quel punto. Nella notte ogni canale è un grafico sullo stesso asse del ventilatore, con i punti originali; i campioni che raggiungono i limiti dichiarati si vedono ma non entrano in scala e medie. Eventi e marcatori del sensore stanno nel suo elenco e sui suoi grafici. Reimportando la stessa registrazione si aggiorna, senza doppioni; "Nascondi" la toglie dalle viste e lascia gli originali, compressi senza perdita. Un archivio passato alla versione 9 non si apre con il codice precedente.

Se l'orologio della fascia o di un sensore è avanti o indietro rispetto al ventilatore, si scrive uno scarto in secondi (positivo: verso destra), prima di collegare la registrazione oppure dopo, da "Correggi l'orario" nella notte. Prima di confermare si vedono i nuovi orari, la notte proposta e il tempo in comune; "Ripristina i tempi iniziali" lo riporta a zero. Gli originali non cambiano e lo scarto già applicato dall'esportatore non si somma una seconda volta. Reimportando la stessa registrazione lo scarto resta, a meno che siano cambiati fuso, ora di inizio, scarto dell'esportatore o la scelta sul cambio d'ora: allora torna a zero e l'anteprima lo dice.

Quando l'ora cambia durante la registrazione, o nelle 12 ore prima, l'anteprima chiede come si è comportato l'orologio del ventilatore (rimasto sull'ora di prima, già sulla nuova, cambiato durante la notte) e non salva finché non si sceglie. Nel terzo caso, in autunno un'ora si ripete e la registrazione va divisa.

Sotto ogni grafico, "CSV della finestra" e "CSV del segnale intero" scaricano i campioni originali, anche quando il grafico ne disegna solo il minimo e il massimo: colonne `time_device,seconds_from_night_start,value,unit,signal,duration_seconds,excluded,offset_seconds`, separate da virgola, con il punto decimale, ora dell'apparecchio senza fuso e unità del grafico. Un valore assente è una cella vuota, nelle pause non ci sono righe, `excluded` vale 1 per i campioni fuori dai limiti o di qualità insufficiente e `offset_seconds` è lo scarto a mano già applicato. Il segnale intero comprende tutte le registrazioni assegnate alla notte, anche oltre la fine dei dati del ventilatore. Due registrazioni sovrapposte con lo stesso canale finiscono nelle stesse colonne, senza indicare quale delle due: nel file il tempo torna indietro. Se a un segnale della scheda mancano campioni rispetto all'import, per un originale perso, il messaggio avverte che il file può essere incompleto. Annullando non resta un file vuoto, ma un file esistente scelto per la sovrascrittura può andare perso. Chrome ed Edge scrivono il file a pezzi ("Salva con nome"); Safari e Firefox lo preparano in memoria e si fermano a 2 milioni di righe. Otto ore a 1 kHz sono circa 29 milioni di righe per canale, circa 2 GB, molto più di quanto Excel apra. I file esportati non sono cifrati.

Sulla pressione è sovrapposta l'EPAP, con la stessa scala. Due riquadri mostrano le statistiche della notte intera (calcolate all'import) e le impostazioni dell'apparecchio, lette dallo STR o dalle sessioni Philips. I codici di cui non è noto il nome restano "Codice N".

Per Philips si sceglie la cartella che contiene `PROP.TXT` o `PROP.BIN`, o una che la comprende; gli ZIP vanno prima estratti. Se gli eventi non coprono tutto l'uso, o se una sessione ha eventi ma non il riepilogo `.001`, il numero di apnee e ipopnee è "non disponibile". Un archivio contiene un solo apparecchio. DreamStation 2 è provata solo con dati sintetici.

Gli archivi di prova dei formati da 2 a 9 si convertono da soli, senza toccare originali e catalogo; dopo non si aprono più con le versioni precedenti. Quelli ancora più vecchi non si convertono: l'app li segnala senza toccarli. Spostare la cartella dell'archivio (sul Mac), eliminare il volume (Docker) o cancellare i dati del sito (browser), poi reimportare.

**Cartella sincronizzata** (solo con il server sul Mac, non in Docker né nel solo browser). Nella pagina iniziale, "Scegli la cartella" apre la finestra del Mac: scegli una cartella vuota di Proton Drive, Google Drive o Dropbox, tienila disponibile offline, e conserva la chiave di recupero di 56 caratteri che l'app mostra e fa riscrivere. Nella cartella finisce la copia cifrata dell'archivio ([ADR 0005](docs/architecture/decisions/0005-formato-pubblicato.md) e [0006](docs/architecture/decisions/0006-cartella-sincronizzata.md)): nessun database, solo blocchi cifrati con nomi illeggibili. Da lì in poi si pubblica da sé cinque secondi dopo l'ultima modifica, e si pubblicano solo le differenze. Senza la chiave e senza un Mac autorizzato i dati nella cartella sono persi.

**Cambiare Mac.** Chiudi Sleep Guardian sul primo, aspetta che il cloud finisca, sul secondo scegli la stessa cartella e scrivi la chiave. L'app carica la versione nell'archivio locale, che poi si modifica come sempre; quello sul primo Mac si accorge della versione nuova e blocca le modifiche finché non la carichi. Se due Mac modificano insieme, le due versioni restano entrambe nella cartella: l'app le mostra, con le notti e le note che ha solo una, e ne scegli una. L'app non può sapere se il cloud è in ritardo: se la cartella è arrivata a metà o è tornata indietro, lo dice e non pubblica finché non torna completa o non decidi di continuare da questo Mac: il lavoro dell'altro resta una versione da scegliere. Un originale o un allegato già perso in locale viene elencato e il resto si pubblica lo stesso. Le versioni vecchie e i blocchi non si cancellano (pulizia con SG-37), e una versione scartata si recupera ripristinando dalla cartella in un archivio vuoto (vedi Backup). Provata dal vero solo con Proton Drive; Google Drive e Dropbox solo simulati. L'archivio locale resta in chiaro.

**Backup** ([ADR 0007](docs/architecture/decisions/0007-backup-e-ripristino.md)). Nella pagina iniziale, "Crea backup" fa una copia cifrata a parte, con la stessa chiave di recupero della cartella sincronizzata. Prima di scrivere dice quanto spazio serve al massimo e quanto ne resta.

- Con il server sul Mac scegli una cartella, per esempio su un disco esterno, diversa da quella sincronizzata. Ogni volta aggiunge solo le differenze e tiene le versioni precedenti; rilegge ciò che c'è già e riscrive i blocchi guasti, perciò rallenta man mano che il backup cresce.
- Nel browser e in Docker scarica un file ZIP completo, fino a 4 GB e 65.534 file. Serve spazio libero nel browser per prepararlo, e non funziona nelle finestre private.

Il backup va conservato fuori dal Mac, la chiave fuori dal backup. Le versioni di una cartella condividono i blocchi: è una sola copia, non tante. Non ci sono ancora promemoria né conservazione di 12 copie mensili (SG-37).

**Ripristinare.** Vale solo in un archivio vuoto, quindi non può sovrascrivere né unire nulla. Nel browser, mentre si ripristina, gli originali occupano per un momento il doppio. Sul Mac avvia con un'altra cartella dati (`python3 local/server.py --data-dir ~/SleepGuardian-ripristino`), nel browser usa un altro profilo, in Docker un altro volume. Scegli il file ZIP o la cartella (va bene anche la cartella sincronizzata, o uno ZIP estratto), scrivi la chiave e la versione. Firefox e Safari, scegliendo una cartella con molti file, possono chiedere se caricarli: non esce nulla dal dispositivo. Dopo il ripristino la cartella sincronizzata è scollegata: ricollegandola, se contiene lo stesso archivio, le due versioni restano entrambe e ne scegli una. Provato su immagini disco, non su un disco fisico; ZIP provato con Chromium, Firefox e WebKit di Playwright, non con Safari.

I dati dell'archivio locale non sono cifrati: **usa dati sintetici** finché la 2.0 non è rilasciata.

**Sul Mac.** Serve Python 3.9 o successivo, senza altre installazioni. Doppio clic su `Avvia-SleepGuardian.command`, oppure dalla radice:

```sh
python3 local/server.py
```

Poi apri `http://localhost:8766/app/`. L'archivio sta in `~/Library/Application Support/SleepGuardian`; con `--data-dir` si sceglie un'altra cartella. Il server non parte se FileVault è spento o se la cartella è in iCloud Drive, in `Library/CloudStorage` o in Dropbox. La sincronizzazione iCloud di Scrivania e Documenti non si riconosce dal percorso: non usare quelle cartelle. Per ricominciare, chiudi il server e sposta altrove la cartella dell'archivio.

**Con Docker.** Apri Docker Desktop e fai doppio clic su `Avvia-con-Docker.command`. L'archivio sta nel volume `sleep-guardian-data`, distinto da quello del Mac: eliminando il volume si perde.

Se macOS blocca il doppio clic, esegui da Terminale `bash Avvia-SleepGuardian.command` (o `bash Avvia-con-Docker.command`).

**Senza server locale**, per lo sviluppo, l'archivio resta nel browser: `python3 -m http.server 8766 --bind 127.0.0.1` dalla radice.

## Sviluppo

Servono Node 22 e Python 3. Test, dalla radice:

```sh
node --test tests/*.test.js
node tools/check-v1.js
npm ci && npx playwright install chromium
node --test tests/browser/*.test.js
bash tools/check-docker.sh
```

Il secondo comando confronta il motore nuovo con la v1 sugli stessi dati sintetici e, se divergono, indica caso e grandezza. Gira anche in CI. Legge la v1 dal commit fissato in `tools/v1.js`, che deve essere nella cronologia locale. Il quarto prova i due archivi e la pagina in Chromium, l'ultimo l'immagine Docker (porta 8766 libera).

Dati sintetici di carico e misure sulla v1 (solo in locale, con `npm ci`): vedi il [rapporto](docs/benchmarks/2026-12-v1.md).

`archive/` contiene i due archivi (browser e portatile; `reader.js` sceglie il lettore) e la copia cifrata (`seal.js` cifratura, `published.js` scrittura e lettura, `folder.js` versioni nella cartella sincronizzata, `keys.js` chiavi del dispositivo), `local/` il server, `app/` la pagina (`chart.js` e `trend.js` per l'andamento, `glasgow.js` per il calcolo in sottofondo, `polar.js` per l'import della fascia, `sensors.js` per quello degli altri sensori, `folder.js` per la cartella sincronizzata, `notes.js` per le note, `plot.js`, `night.js` e `settings.js` per la notte). `engine/` contiene il motore dati, in moduli ES: per ora i lettori ResMed, Philips (DreamStation 1 e 2), PolarPAP (cartella o ZIP) e dei sensori esterni, i blocchi compressi dell'ECG, la costruzione delle notti, il calcolo Glasgow, le statistiche, le medie mobili, i riepiloghi per notte e le finestre di segnale.

Nella repository entrano solo dati sintetici. L'esplorazione dei dati non è una diagnosi.

## Licenza

GNU GPL versione 3 o successiva ([LICENSE](LICENSE)). Le parti portate dalla v1 conservano le loro licenze, comprese quelle solo GPL-3.0: vedi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
