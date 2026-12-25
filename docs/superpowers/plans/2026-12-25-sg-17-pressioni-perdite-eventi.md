# SG-17 - Consultare pressioni, perdite ed eventi

## Context

In parole semplici: oggi della notte si vedono le curve, ma non le due pressioni insieme, i numeri riassuntivi e le impostazioni dell'apparecchio. Chi ha un Philips non può importare niente. Con questo ticket la notte dice tutto ciò che diceva la v1 su pressioni, perdite ed eventi, per ResMed e per Philips.

Issue #34. Prerequisiti SG-07 e SG-16 su `main`. Spec: `docs/superpowers/specs/2026-12-22-sleep-guardian-2.md`, invarianti 1, 2, 4 e 5. Contratto: ADR 0001. Philips: `docs/philips-dreamstation.md`. Riferimento v1 (`ea99605`): `renderSettings`, `renderPhilipsSettings`, `renderStats`, `count` e `draw` in `web/app.js`, `sample` in `web/core.js`, `prepare` in `web/import-files.js`.

Criteri di accettazione:

- preservare overlay EPAP, unità, STR e intervalli Philips, inclusi quelli a cavallo del mezzogiorno;
- parità di statistiche con gli esempi verificati.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Philips | L'import dalla pagina entra in SG-17: DreamStation 1 e 2, da cartella. Nessun altro ticket lo prevedeva |
| EPAP | Sovrapposta alla pressione IPAP, e selezionabile anche come grafico a sé |
| Statistiche | Sulla notte intera, non cambiano con lo zoom |
| Impostazioni | Le principali con nomi leggibili, tutti i campi in un riquadro chiuso |

## Scelte da approvare con questo piano

1. **Il formato dell'archivio non cambia.** In parole semplici: i file Philips si salvano così come sono, accanto agli altri. Il catalogo ha gli stessi campi, con i nomi dei segnali Philips. Un archivio ResMed esistente non si tocca e non va reimportato.
2. **Per Philips serve la cartella che contiene `PROP.TXT` o `PROP.BIN`.** In parole semplici: è il file che dice di quale apparecchio sono i dati, senza non si importa niente, come nella v1. I file si riconoscono dal percorso a partire da quella cartella, quindi scegliere la scheda intera o la sola cartella dell'apparecchio dà lo stesso risultato. ZIP escluso.
3. **Un archivio, un apparecchio.** In parole semplici: una cartella Philips in un archivio ResMed, o il contrario, viene rifiutata senza salvare niente.
4. **Se gli eventi Philips non coprono tutta la notte, il numero di apnee e ipopnee è "non disponibile"**, mai zero, come nella v1. Gli eventi letti si vedono lo stesso, con l'avviso "Elenco incompleto".
5. **Le statistiche vengono dal catalogo**, dove l'import le ha già calcolate. In parole semplici: compaiono subito e restano anche se un originale va perso. Colonne della v1: minimo, mediana, 95%, 99,5%, media. La casella "Escludi gli zeri" della tabella riguarda solo la tabella.
6. **Le impostazioni si leggono dopo i grafici**, così non rallentano l'apertura della notte.
7. **Codici che la v1 non traduceva restano "Codice N".** In parole semplici: la v1 conosce i nomi delle sole modalità ASV e ASVAuto. Non ne aggiungo a memoria: se vuoi altri nomi serve una fonte.
8. **Philips a due livelli:** IPAP ed EPAP restano due grafici separati, come nella v1.

## Comportamento

**Pressione.** Sui grafici `Press.2s` e `Press.40ms` si aggiunge `EprPress.2s` in un altro colore, con legenda. La scala verticale comprende le due curve. Sotto il cursore si leggono i due valori, ciascuno col suo nome. Senza EPAP il grafico resta com'è oggi.

**Intervalli Philips** (pressione impostata, perdite totali, conteggio del russamento, pressione Flex o media). Tratti orizzontali lunghi quanto l'intervallo, senza linee che li uniscano. Un intervallo che comincia prima della vista si vede e conta nella scala. Il cursore dà il valore dell'intervallo in cui si trova. Un intervallo a cavallo delle 12 si divide tra le due notti, ciascuna con la sua durata.

**Eventi.** Nomi in italiano per i tipi Philips. Una durata compare solo dove il file la dichiara: il ritardo di segnalazione di apnee, ipopnee e RERA non è una durata. Linea all'inizio dell'evento, come nella v1.

**Notte Philips.** Uso e tratti dai file `.001`. Se mancano, il titolo dice "registrate, riepilogo assente". Senza forma d'onda la notte si apre con ciò che c'è, e le ore senza flusso si segnalano come mancanti solo se all'import il flusso c'era.

Una sessione con eventi o flusso ma senza `.001` non conta nell'uso, come nella v1, però si vede sull'asse e la notte lo dice (aggiunto dopo la revisione). Se ha eventi, il numero di apnee e ipopnee della notte è "non disponibile": differenza voluta dalla v1, decisa dal proprietario il 25 dicembre 2026.

**Statistiche.** Una riga per segnale con unità. Valori assenti: "-". Presente anche per i segnali non mostrati nei grafici.

**Impostazioni.** ResMed: stesse voci, unità e regole della v1, dal giorno STR della notte, compresa "IPAP massima (calcolata)". Philips: l'ultima sessione, più l'elenco di tutte le sessioni nel riquadro chiuso, con la nota che le perdite totali comprendono lo sfiato della maschera e che la pressione Flex è una media, non un'EPAP misurata. Le notti con solo riepilogo mostrano comunque le impostazioni. STR assente: "non disponibili per questa notte". STR non leggibile: messaggio col nome del file.

## Interfacce

```js
// engine/window.js. I canali con tratti step (Philips) danno sempre segments, con step: true.
signalWindow(channel, start, end, pixels)   // segments: [{start, dt, values, step?}]
sampleAt(channel, time)                     // step: il valore dell'intervallo che contiene time

// engine/catalog.js
nightKeys(parsed)          // anche le notti di sessioni e coperture Philips
eventCounts(night, files)  // Philips: null se la copertura è incompleta

// archive/reader.js (nuovo): unico punto che sceglie il lettore dal nome del file.
interpret(name, bytes)     // -> Promise<{name, start, signals, events, ...}>

// archive/archive.js, uguale nei due archivi
archive.getNight(key, signal)      // in più: stats {segnale: {unit, all, withoutZeros?}}, estimated, vendor, unsummarized [[inizio, fine]]
archive.getSettings(key, signal)   // -> {vendor:'ResMed', settings, summary}
                                   //  | {vendor:'Philips', settings, sessions:[{id, start, settings, rawSettings}]} | null

// app/plot.js: show({..., overlay}) con overlay come window
// app/settings.js (nuovo): righe leggibili da ciò che dà getSettings. Funzione pura.
```

## File

| File | Modifica |
|---|---|
| `engine/window.js`, `engine/catalog.js` | Intervalli, notti e conteggi Philips |
| `archive/reader.js` (nuovo) | Scelta del lettore, decifratura DreamStation 2 |
| `archive/archive.js` | Import Philips, `getSettings`, statistiche, copertura |
| `app/plot.js`, `app/night.js` | EPAP sovrapposta, intervalli, statistiche, impostazioni |
| `app/settings.js` (nuovo), `app/format.js` | Voci e nomi leggibili |
| `app/index.html`, `app/style.css` | Riquadri e colore EPAP |
| `tests/`, `tools/check-v1.js` | Prove |
| `README.md`, questo piano | Istruzioni |

Nessuna dipendenza nuova, nessun formato persistente toccato, `verify.yml` e server invariati.

## Review Focus

Cosa può fare male a chi usa l'app; ognuno ha la sua prova.

1. **Zero apnee al posto di "non disponibile"** in una notte Philips con eventi parziali.
2. **EPAP disegnata su una scala diversa** dalla IPAP, o valore dell'una letto col nome dell'altra.
3. **Intervallo Philips che sparisce** ingrandendo dentro di esso, o contato due volte a cavallo delle 12.
4. **Impostazioni di un'altra notte** sotto il titolo di questa, se la risposta arriva tardi o se lo STR ha più versioni.
5. **Due apparecchi nello stesso archivio.**

## Passi (con `tdd` e `ponytail`)

Punti di test: `engine/` in Node, `openArchive()` sui due archivi, la pagina. Attesi scritti a mano.

- [ ] 0. Piano nella repository. Commit `docs: plan pressures, leaks and events (SG-17)`.
- [ ] 1. **Intervalli.** Finestra dentro un solo intervallo, a cavallo di due, vuoto tra intervalli; campione all'inizio, a metà e alla fine. Cursore confrontato con `sample` della v1 in `tools/check-v1.js` su notti Philips. Commit `feat: read interval signals (SG-17)`.
- [ ] 2. **Catalogo Philips.** Copertura completa dà i conteggi (1 apnea ostruttiva, 1 a vie aperte, 1 ipopnea), parziale dà `null`. Sessione, perdite e pressione a cavallo delle 12 del 2 gennaio: 60 s per parte, somma 120 s. Riepiloghi uguali alla v1. Commit `feat: summarize Philips nights (SG-17)`.
- [ ] 3. **Import Philips**, sui due archivi. DreamStation 1 e 2; scheda intera o sola cartella dell'apparecchio; reimport senza duplicati; file `.002` aggiunto dopo che completa la notte; file guasto escluso e segnalato; senza `PROP`, formato non coerente, apparecchio diverso, cartella mista: nessun archivio toccato. Commit `feat: import Philips cards (SG-17)`.
- [ ] 4. **EPAP e intervalli nei grafici.** Pixel delle due curve dove atteso, a 1x e 2x; valori sotto il cursore; notte senza EPAP; intervallo Philips ingrandito. Commit `feat: overlay EPAP and draw intervals (SG-17)`.
- [ ] 5. **Statistiche.** Notte campione: pressione 6 / 8 / 10, media 7,67; perdite medie 6 L/min; flusso minimo -30, 99,5% 30, media 0. Philips pesato per durata: 110 s a 10 e 10 s a 100 danno mediana 10 e media 17,5. Zeri esclusi solo a richiesta. Commit `feat: show night statistics (SG-17)`.
- [ ] 6. **Impostazioni.** Notte campione: ASV, EPAP 6, PS 3-12, IPAP massima 18. Notte con solo riepilogo; STR sostituito da una versione che non ha più quel giorno; risposta trattenuta e notte cambiata; Philips con due sessioni. Commit `feat: show device settings (SG-17)`.
- [ ] 7. **README.** Commit `docs: describe night statistics, settings and Philips import (SG-17)`.
- [ ] 8. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: zero al posto di `null`, scala della sola IPAP, arrotondamento al posto dell'intervallo, statistiche non pesate, risposta vecchia accettata, controllo dell'apparecchio tolto.
- [ ] 9. `verification-before-completion`, push e PR con `Closes #34` e schermate sintetiche. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

- `node --test tests/*.test.js`, `node tools/check-v1.js` e `node --test tests/browser/*.test.js` verdi, CI verde sul commit finale.
- Le prove esistenti che si aspettano il rifiuto dei file Philips cambiano: ora il rifiuto resta solo senza `PROP`, o con un apparecchio diverso.
- Apertura fino al primo grafico misurata di nuovo: non deve peggiorare rispetto a SG-16.
- Misure su Linux nel cloud: indicative.

## Fuori perimetro

Glasgow (SG-18), Polar (SG-19), eliminazione (SG-20), CSV (SG-25), PDF (SG-38), import da ZIP, cursore da tastiera e "Vai all'ora" (#78), direzione grafica (SG-42).

## Rischi e ritorno

- **DreamStation 2 è provata solo con file sintetici**, come nella v1, e la DreamStation 1 della v1 solo in modalità CPAP. La prova su una scheda vera è di SG-31.
- **Ritorno:** revert della PR. Un archivio ResMed resta com'è. Uno creato da una scheda Philips non sarebbe più leggibile dalla versione precedente: si reimporta la scheda.
