# BreathPAPGuardian 2.0 · Metodo di lavoro e collaudo

[Roadmap e dipendenze](2026-12-22-bpg-2.md) · [Specifica da verificare](../specs/2026-12-22-bpg-2.md)

Questa è la procedura proposta per il progetto. La PR di pianificazione aggiunge solo documentazione. L'attivazione di regole, skill e permessi è lavoro separato.

## Dal piano a GitHub Issues

Usare **to-tickets** di Matt Pocock per convertire la suddivisione approvata in issue. La roadmap è il riferimento di progetto, le issue sono il registro operativo. Evitare due copie manuali dello stato. In assenza di configurazione del tracker e del vocabolario di triage, il comando indicato dalla skill è `/setup-matt-pocock-skills`. Per questa repository si propone GitHub Issues con l'etichetta `ready-for-agent`, assente alla ricognizione iniziale.

1. Far confermare dal proprietario granularità, dipendenze e unioni o divisioni. Concordare tracker ed etichette prima di scrivere. Rispettare la configurazione del progetto se già presente al momento dell'esecuzione.
2. Pubblicare in ordine di dipendenza. Cercare prima l'ID stabile anche tra le issue chiuse per evitare duplicati in caso di ripresa. Titolo `[BPG2-08] Mostrare trend senza scansioni quadratiche`. Nel corpo includere comportamento osservabile, criteri di accettazione separati in caselle e link al piano. Lasciare nel piano i dettagli di codice. Nessuna issue madre indicata.
3. Collegare i blocchi con le relazioni native GitHub. Se lo strumento non le supporta, usare la sezione **Blocked by** con i numeri GitHub ottenuti, mai con gli ID locali scambiati per numeri GitHub. Nessun aggiornamento automatico a eventuali issue madri.
4. Applicare `ready-for-agent` ai ticket approvati secondo il vocabolario concordato. L'etichetta indica che la specifica è eseguibile. Per assegnare un ticket verificare anche prerequisiti completati, assenza di assegnatario e decisioni richieste. Se il collegamento è testuale, controllare ogni riferimento prima dell'assegnazione.
5. Vista di avanzamento proposta in GitHub Projects con **In attesa**, **Disponibile**, **In corso**, **In revisione**, **Completato**. Un solo assegnatario per ticket. Limitare a due gli sviluppi paralleli su aree disgiunte. Il proprietario decide se attivare Projects. Le issue funzionano anche senza questa vista.
6. Collegare ogni PR alla sua issue. Per il ramo predefinito usare la chiusura al merge. Sui rami secondari verificare il merge e chiudere esplicitamente con evidenza. Contare come consegnate solo le issue accettate con prove. In caso di rollback riaprire e rivalutare i ticket dipendenti. Registrare cambi di perimetro con una PR al piano, senza riciclare gli ID.

## Ruoli e autorità

| Responsabile | Incarico | Vincolo |
|---|---|---|
| Proprietario | Decide priorità, compromessi, approvazioni visive e architetturali | Solo lui fa merge e autorizza rilascio, dati reali e modifiche amministrative |
| Orchestratore, modello di fascia alta | Usa Grill Me per le feature, Brainstorming per le alternative, Writing Plans per il dettaglio. Prepara esempi indipendenti e assegna il lavoro | Chiede quando manca una decisione che cambia il risultato, espone alternative e consiglio |
| Sviluppatore, modello economico | Esegue TDD e Ponytail su un ticket circoscritto, in un branch isolato | Non cambia risultati attesi, regole, credenziali o dipendenze rilevanti senza decisione esplicita |
| Revisore indipendente, modello di fascia alta | Parte con contesto pulito da requisito, ADR, diff e codice collegato. Applica Ponytail Review, ripete i test, cerca controesempi | Non implementa la propria correzione, non chiude i propri rilievi automaticamente e non effettua merge |
| CI e verifica funzionale | Test ripetibili con dati sintetici e report allegato alla PR | Nessun segreto di produzione, nessun accesso all'archivio personale |

Registrare modello e skill effettivamente usati. Se il sistema non consente il modello richiesto, segnalarlo e concordare l'alternativa prima di spendere oltre il budget. Proposta iniziale di massimo tre cicli di correzione per PR. Oltre la soglia, divergenza persistente o aumento di perimetro, l'orchestratore porta il caso al proprietario. Conta il costo complessivo della consegna, incluso il tempo di revisione.

### Regole da rendere verificabili nei ticket 03–05

- **Memoria di progetto.** In `AGENTS.md` raccogliere regole brevi e link alla specifica. In `docs/architecture/decisions/` conservare ADR numerati con stato, contesto, alternative, scelta, motivazione, conseguenze, test, ritorno e decisioni sostituite. Un ADR superato rimane leggibile. Aggiornare glossario, istruzioni operative e changelog con la modifica.
- **Decisioni riservate.** Consultare il proprietario per nuove feature ambigue, modifiche del significato di un segnale, formato persistente, infrastruttura, sicurezza, dipendenze di produzione rilevanti, modifiche alle istruzioni degli agenti e nuova direzione grafica. I refactoring equivalenti e le correzioni circoscritte seguono la normale PR.
- **Skill.** Versionare in `.agents/skills/` quelle di progetto e le dipendenze esterne redistribuibili. Conservare provenienza, revisione immutabile, licenza, impronte, riferimenti e dipendenze in `skills.lock.json`, convenzione del progetto. Dove necessario usare installazione verificata dalla sorgente. Verificare su clone pulito anche la dipendenza di Grill Me da Grilling e i riferimenti di Superpowers. Nessun aggiornamento automatico dei contenuti. Prima dotazione con Grill Me, Brainstorming, Writing Plans, TDD, debug sistematico, esecuzione con subagenti, verifica finale, Ponytail, Ponytail Review e To Tickets. Aggiungere procedure di dominio quando diventano ripetibili.
- **Permessi.** Proteggere i rami mantenuti. Richiedere PR, CI sul commit finale, discussioni risolte e revisione rinnovata dopo modifiche. Vietare push diretti, force push, auto-merge e bypass degli agenti. Usare un'identità distinta per la proposta di codice e verificare che il proprietario possa approvare. Se mancano permessi granulari, usare fork e credenziali senza scrittura sul ramo di destinazione. Verificare i permessi reali con una prova innocua. Le regole scritte da sole non limitano un token.
- **CI.** Conservare la suite attuale. Fissare versioni degli strumenti e dipendenze, controllare integrità delle skill, esposizione accidentale di file sanitari e segreti, licenze e regressioni mirate. Nessun dato sensibile in log, schermate o artifact. Richiedere approvazione umana per cambi ai workflow e alle regole. Il revisore opera con permessi di lettura e commento.

## Ciclo di una PR

Per ciascun ID della [roadmap](2026-12-22-bpg-2.md), il piano esecutivo breve è preparato dall'orchestratore sul commit di partenza. I nomi precisi dei moduli futuri vengono fissati dopo l'ADR pertinente. Una PR deve avere una dimostrazione ripetibile e una via di ritorno.

- [ ] Confermare issue, prerequisiti, comportamenti invarianti, caso di errore, file coinvolti e scenario osservabile. Per una feature usare Grill Me sulle sole scelte aperte.
- [ ] **Red.** Scrivere un test minimo del comportamento mancante e registrarne il fallimento atteso. Per un refactoring equivalente fissare prima il comportamento corrente con test di caratterizzazione. Per documentazione o configurazione usare una verifica pertinente.
- [ ] **Green.** Implementare la modifica minima completa. Ripetere lo stesso comando, registrare il risultato e verificare il caso negativo. Nessun allentamento delle asserzioni.
- [ ] **Refactor.** Ripulire il codice coperto. Verificare chiamanti, compatibilità, parità e regressioni della suite. Eseguire i benchmark pertinenti se cambia un percorso misurato.
- [ ] Preparare commit mirati e PR con esempio prima/dopo, comandi ed esiti, limiti, ADR, rischio, rollback e schermate sintetiche per interazioni visibili. Indicare il consumo di risorse quando disponibile.
- [ ] Il revisore riproduce i risultati su contesto pulito, valuta integrità, sicurezza, carico, copertura e semplicità. Per ogni rilievo indica caso riproducibile, impatto e correzione minima. I rilievi bloccanti irrisolti impediscono il merge. Dopo modifiche ripetere la verifica sul nuovo commit, inclusa la chiusura dei rilievi precedenti.
- [ ] Il proprietario verifica le evidenze e fa merge manuale. Aggiornare l'issue e rivalutare le dipendenze sbloccate.

### Prima PR funzionale · 01 e replica 02

La prova esistente in `tests/test_portable.py` interrompe il primo tentativo. Aggiungere a `PortableTests` il caso inverso in ciascun ramo, con una PR per ramo. Il difetto è stato riprodotto nella versione di partenza.

```python
def test_second_interrupted_restore_cannot_be_activated(self):
    with tempfile.TemporaryDirectory() as tmp:
        root = Path(tmp)
        a = self.store(root / 'mac', root / 'shared')
        a.begin('restore')
        a.batch({'put': [['markers', {'id': 'valid'}]]})
        a.end()
        a.accept_restore()
        version = a.publish()['base']
        a.begin('restore')
        a.batch({'put': [['markers', {'id': 'partial'}]]})
        a.pause()
        a.close()
        a = self.store(root / 'mac', root / 'shared')
        self.assertFalse(a.preview_pending()['complete'])
        with self.assertRaisesRegex(ValueError, 'incomplete'):
            a.accept_restore()
        a.discard()
        self.assertEqual(a.records('markers'), [{'id': 'valid'}])
        self.assertEqual(a.latest(), version)
```

- [ ] Eseguire `python3 -m unittest discover -s tests -p 'test_portable.py' -k second_interrupted_restore`. Sulla base attuale la prima asserzione trova `True`.
- [ ] In `portable_store.py` inizializzare il completamento del nuovo staging nella transazione di `PortableStore.begin`. Abilitare la promozione solo per l'operazione conclusa. Riconoscere le anteprime pregresse ambigue come non attivabili finché non riverificate. In `restore_recovery` conservare lo stato di provenienza della copia. Il controllo di integrità SQLite da solo non attesta che siano arrivati tutti i dati.
- [ ] Ripetere la prova ed estenderla a un'anteprima ereditata. Su 02 includere un primo ripristino ZIP. In `tests/portable-browser.cjs` controllare che il pulsante di attivazione sia assente e il rifiuto lato server resti efficace.
- [ ] Aggiungere `test_discarded_partial_recovery_stays_incomplete`. Interrompere il primo ripristino, verificare che sia incompleto, scartarlo, aprire la copia ottenuta da `recoveries()` e ripetere le asserzioni di rifiuto. Provare anche il recupero riuscito da copia attiva valida. Questa seconda via di attivazione indebita è stata riprodotta su entrambi i rami.
- [ ] In `web/portable.js` e, per il ramo portatile, nel percorso di export di `portable_backup.py`, impedire che il contenuto parziale venga esportato come backup completo. Eventuali estrazioni di recupero devono restare riconoscibili e non attivabili. Un checksum su un vecchio export privo di provenienza prova l'integrità dei byte, non la completezza storica. Mostrare tale limite prima di sostituire dati.
- [ ] Eseguire suite Python e browser portatile. Entrambe devono passare. Allegare i risultati delle due revisioni in PR distinte, senza inserire dati personali.

## Verifiche e misure

Comandi di riferimento da eseguire dalla radice con Node 22, Python 3.12 e Chromium per Playwright secondo il [workflow attuale](../../../.github/workflows/verify.yml). Ogni comando deve terminare con codice zero. La suite del ramo portatile include prove ulteriori da recuperare con le rispettive funzioni.

```sh
node --test tests/*.test.js
python3 -m unittest discover -s tests -p 'test_*.py'
node tests/browser-smoke.cjs
node tests/polar-browser.cjs
node tests/philips-browser.cjs
node tests/philips-browser.cjs --ds2
node tests/portable-browser.cjs
```

**Dati di prova.** Generare una notte sintetica con tre BRP, tre PLD, tre SAD anche senza misure valide, un EVE e uno STR condiviso. Aggiungere 54 CSV logici Polar su 59 file fisici, frammenti ECG ordinati, eventi duplicati condivisi, quattro titoli con JPEG, note vuote e due record derivati. Nessun percorso, hash, testo o dato personale reale. Usare anche fixture audio, video, sensori mancanti, ora legale e una sessione Philips con copertura parziale. Calcolare i risultati attesi da dati noti indipendentemente dal lettore sotto test.

**Carico.** Usare 30, 365, 730 e 1.825 notti. Simulare PAP con flusso a 25 Hz, Polar frequente con ECG a 130 Hz e un EMG a 1 kHz per otto ore. Una notte EMG contiene 28.800.000 campioni, pari a 57,6 MB in Int16 prima della compressione. In CI generare cataloghi completi e finestre deterministiche su richiesta. Separare esplicitamente questa simulazione dalla prova periodica di archivio fisico su macchina dedicata.

| Operazione locale su archivio indicizzato | P95 proposto | Verifica funzionale parallela |
|---|---:|---|
| Avvio fino ai trend utilizzabili | < 2 s | Zero letture di originali, media o campioni |
| Cambio notte fino al primo grafico PAP | < 500 ms | Nessun grafico della notte precedente |
| Due minuti di ECG o EMG | < 500 ms | Solo blocchi sovrapposti, valori originali |
| Aggiornamento trend quinquennale | < 200 ms | Ultima barra selezionabile a 2× |
| Movimento del cursore | < 16 ms | Nessun ridisegno delle curve di base |
| Salvataggio durevole di testo | < 100 ms | Nessuna lettura degli allegati storici |

Registrare macchina, browser, densità, revisione, dimensioni e profilo energetico. Fissare il Mac di riferimento durante 07 e raccogliere almeno 30 misure per scenario, distinguendo cache applicativa vuota e calda. Misurare separatamente primo import, reimport invariato, picco RAM, byte letti e trasferiti, latenza WAN e completamento della pubblicazione. Usare controlli deterministici sulle PR e misure temporali su macchina stabile. Ogni deroga va riesaminata dal proprietario.

## Migrazione e uscita

1. **Inventario.** Identificare archivio, versione, spazio, revisioni attive, allegati, esclusioni, preferenze e operazioni pendenti. Risolvere le copie divergenti prima di procedere. Partire dal portatile. Lasciare IndexedDB separato.
2. **Prova su copia.** Preparare un backup indipendente e provarne il recupero. Leggere pubblicazioni SQLite v1, oggetti v2 e blocchi compressi v3. Accettare backup browser `pap-local-v2`, JSON `bpg-backup-v3` e ZIP `bpg-backup-v4`. Non confondere versione del backup e dell'archivio. Una versione sconosciuta blocca le scritture.
3. **Confronto.** Verificare impronte disponibili, conteggi, relazioni, intervalli, unità, testi anche in `title`, media, risultati e allineamenti. Per i formati privi di checksum dichiarare il limite. Non promuovere dati parziali. Conservare risultati storici non più mostrati.
4. **Attivazione.** Prima test sintetici, poi prova privata autorizzata. Mostrare scostamenti e richiedere conferma. Cambiare il riferimento attivo solo dopo verifica completa. Conservare sorgente e versione precedente in sola lettura.
5. **Rientro.** Bloccare nuove scritture, salvare separatamente le modifiche successive, riaprire la copia precedente con la versione compatibile e confrontare il rapporto. Evitare downgrade distruttivi o pubblicazioni simultanee.
6. **Esercizio.** Consegnare istruzioni di ripristino, verifica periodica, log tecnici privi di dati sanitari, gestione di guasti e revoche. Solo il proprietario autorizza tag, distribuzione e rimozione definitiva di vecchie copie.
