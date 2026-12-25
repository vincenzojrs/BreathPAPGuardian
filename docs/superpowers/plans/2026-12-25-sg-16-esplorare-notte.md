# SG-16 - Esplorare la notte selezionata

## Context

In parole semplici: oggi di una notte si vedono solo i valori riassunti. Con questo ticket si apre la notte e si guardano le curve dei segnali, dal quadro intero fino ai singoli campioni. Conta perché è la base di quasi tutto ciò che segue: pressioni, Glasgow, sensori, note.

Issue #33. Prerequisiti SG-13 e SG-15 su `main`. Spec: `docs/superpowers/specs/2026-12-22-sleep-guardian-2.md`, invarianti 2, 3 e 4. Contratto: ADR 0001. Riferimento v1: `openNight`, `build` e `draw` in `web/app.js`, `sample` in `web/core.js`, `moveSignal` in `web/glasgow-ui.js` (`ea99605`).

Criteri di accettazione:

- dal trend aprire il flusso a risoluzione adatta ai pixel in entrambi gli archivi;
- picchi, lacune e campioni esatti conservati allo zoom;
- richiesta in corso annullata e risposte obsolete ignorate;
- navigando su 30 notti la cache resta entro il limite in byte;
- il valore sotto il cursore corrisponde al campione;
- il movimento lascia invariata la curva di base e preserva tooltip e indicatori negli spazi vuoti;
- notte campione: segmenti, eventi e riferimenti uguali ai risultati attesi;
- un frammento mancante produce un errore localizzato;
- segnali da scegliere, riordinare per trascinamento e filtrare, con la scelta ritrovata alla riapertura.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Apertura | Si tocca la barra, poi il pulsante "Apri la notte". La notte prende il posto dell'andamento, con un pulsante per tornare |
| Eventi | Linee sui grafici ed elenco cliccabile, che porta a 2 minuti attorno all'evento |
| "Filtrare i segnali" | Caselle per scegliere quali mostrare, come nella v1. La curva non viene mai modificata |
| Zoom | Come nella v1: trascinare ingrandisce, Maiusc e trascinare sposta, durate fisse, frecce, annulla zoom |

## Scelte da approvare con questo piano

1. **I segnali si rileggono dagli originali a ogni apertura.** In parole semplici: non si salva niente di nuovo e il formato dell'archivio non cambia. Una notte sintetica di 8 ore si interpreta in 11 ms (mediana, Node, Linux nel cloud), contro un obiettivo di 500 ms fino al primo grafico.
2. **Limite della memoria: 64 MB.** In parole semplici: le ultime notti aperte (circa 5 da 8 ore) si riaprono subito, le più vecchie si rileggono. Una notte di 8 ore occupa 12,6 MB.
3. **Segnali mostrati la prima volta:** flusso, pressione IPAP, perdite, limitazione di flusso, come nella v1. Poi vale la tua ultima scelta, per tutte le notti, ricordata in questo browser come per i trend.
4. **Se manca un originale** la notte si apre lo stesso: si vede il resto e un messaggio nomina il file e le ore senza flusso. Se manca il file degli eventi, l'elenco dice "non disponibili", non "nessuno".
5. **Dopo un import** la notte aperta si ricarica con i dati nuovi e la vista torna alla notte intera.

## Comportamento

**Vista.** Titolo con data, uso, tratti, ora di inizio e fine secondo l'orologio PAP. Notte precedente e successiva. Una notte con il solo riepilogo si apre e lo dice, senza grafici. Aprire, chiudere e cambiare notte spostano il fuoco sul titolo della vista, per chi usa la tastiera.

**Grafici.** Uno per segnale, impilati, con lo stesso intervallo di tempo. Altezza fissa, canvas largo quanto l'area visibile. La scala verticale segue i valori visibili, come nella v1, con unità scritte.

**Risoluzione.** Se nell'intervallo ci sono più di 2 campioni per pixel si disegnano minimo e massimo di ogni pixel, altrimenti i campioni originali uniti da una linea. Colonne senza campioni restano vuote. La linea si interrompe nelle lacune e sui valori assenti, ma non tra due file contigui (scarto fino a 1 ms).

**Zoom.** Minimo 0,2 s, massimo la notte intera. Durate: notte intera, 1 ora, 10, 5 e 2 minuti, 30 e 10 secondi. Le frecce spostano dell'80% dell'intervallo. Annulla ricorda 50 passi. Esc torna alla notte intera. Un trascinamento sotto i 5 px non fa nulla.

**Cursore.** Linea verticale e ora su tutti i grafici, in un livello sopra il canvas: le curve non si ridisegnano. Il valore è il campione originale più vicino, con la stessa regola di `sample` della v1, anche quando si vedono gli estremi. In una lacuna restano linea e ora, e il valore dice "nessun dato".

**Richieste.** Una sola richiesta di disegno attiva: una nuova annulla la precedente. Il cursore ha al massimo una domanda in corso e poi solo l'ultima posizione. Cambiando notte i grafici si svuotano subito.

**Riordino.** Trascinando la maniglia del grafico, oppure con i pulsanti "Sposta su" e "Sposta giù" per tastiera e schermi tattili.

## Interfacce

```js
// engine/window.js: funzioni pure, channel come in buildNight. Valori nell'unità mostrata.
signalWindow(channel, start, end, pixels)
// -> {lo, hi, extremes: Float64Array(2 * pixels)}          min e max per colonna, NaN se vuota
//  | {lo, hi, segments: [{start, dt, values}]}             campioni, uno in più per lato
//  lo e hi sono null se nell'intervallo non c'è nessun valore.
sampleAt(channel, time)                                     // -> {time, value} | null

// archive/archive.js, uguale nei due archivi. Sola lettura. signal: AbortSignal.
archive.getNight(key, signal)
// -> {key, usage, intervals, origin, end, events: [{time, duration, text}] | null, partialEvents,
//     channels: [{label, unit}], missing: [{path, message}], gaps: [[inizio, fine]]}
archive.getSignalWindow(key, label, start, end, pixels, signal)   // -> come signalWindow
archive.getSamples(key, labels, time)                             // -> [{time, value} | null]

// app/night-worker.js: un worker per vista. Messaggi {id, method, args} e {cancel: id}.
// app/plot.js: un grafico. Non conosce archivio né worker.
createPlot({onZoom(from, to), onPan(delta), onCursor(time|null)})
// -> {element, show({start, end, window, events}), cursor(time, text), clear()}
// app/night.js: vista, richieste, zoom, scelta e ordine dei segnali.
createNight({onClose}) // -> {load(nights), open(key), reload(), close()}
```

`intervals`, `usage`, `origin` e `end` vengono dal catalogo: se manca un file l'asse non cambia. `gaps` sono i tratti del catalogo che il segnale di riferimento della notte (flusso, altrimenti pressione) non copre più. Così si riconosce anche un originale sparito dall'archivio del browser.

`getNight` controlla la revisione dell'archivio: se è cambiata svuota la memoria. L'elenco dei file si rilegge solo in quel caso. La memoria toglie per prima la notte usata meno di recente e conta i byte dei campioni.

Preferenza in `localStorage`, chiave `sleep-guardian:night`, valore `{shown:[...], order:[...]}`. Se è illeggibile o bloccata si parte dai segnali iniziali.

## File

| File | Modifica |
|---|---|
| `engine/window.js` (nuovo) | Finestra e campione |
| `engine/stats.js` | Esporta `factor`, invariato |
| `archive/cache.js` (nuovo) | Memoria con limite in byte |
| `engine/nights.js`, `engine/catalog.js` | Tratti scoperti, conteggio degli eventi riusato |
| `archive/archive.js` | `getNight`, `getSignalWindow`, `getSamples`, memoria limitata. La lettura dei file di una notte diventa comune con `episodes` |
| `archive/browser.js`, `archive/portable.js` | `load` accetta `signal`. Un originale assente dà un errore leggibile |
| `app/night.js`, `app/plot.js`, `app/night-worker.js` (nuovi) | Come sopra |
| `app/trend.js`, `app/format.js` | Pulsante "Apri la notte". I nomi dei segnali passano in `format.js` |
| `app/app.js`, `app/index.html`, `app/style.css` | Vista della notte, colori nel solo foglio di stile |
| `tests/window.test.js`, `tests/cache.test.js`, `tests/browser/night.test.js` (nuovi), `tests/browser/archive.test.js` | Prove |
| `README.md`, questo piano | Istruzioni |

Nessuna dipendenza nuova, nessun formato persistente toccato, `verify.yml` e server invariati.

## Review Focus

Cosa può fare male a chi usa l'app; ognuno ha la sua prova.

1. **Curva di una notte sotto il titolo di un'altra**, se la prima risposta arriva tardi.
2. **Picco di un solo campione che sparisce** nella notte intera.
3. **Lacuna unita da una linea**, o linea spezzata tra due file contigui.
4. **Valore sotto il cursore preso dagli estremi** invece che dal campione, o rimasto dalla posizione di prima.
5. **Import da un'altra scheda del browser** con la notte in memoria: alla riapertura valgono i dati nuovi.

## Passi (con `tdd` e `ponytail`)

Punti di test: `engine/window.js` in Node, `openArchive()` sui due archivi, la pagina. I disegni si contano spiando il canvas dalla prova, senza codice apposta nell'app.

- [ ] 0. Piano nella repository. Commit `docs: plan the night view (SG-16)`.
- [ ] 1. **Finestra e campione.** Attesi scritti a mano: un picco di 1 campione su 720.000 resta in `extremes` a 800 pixel; 10 campioni danno i 10 valori esatti; due tratti con un vuoto di 900 s lasciano `NaN` nelle colonne vuote; tratti contigui e con valori assenti; intervallo senza dati dà `lo` e `hi` `null`; L/s mostrati in L/min; `sampleAt` a metà tra due campioni, all'inizio, alla fine e in una lacuna, confrontato con `sample` della v1 in `tools/check-v1.js`. Commit `feat: read a signal window at pixel resolution (SG-16)`.
- [ ] 2. **Notte dall'archivio**, sui due archivi. Notte campione: tratti di 3.600, 5.400 e 1.800 s con inizio a 0, 4.500 e 10.800 s dalle 22; 4 apnee e 6 ipopnee agli orari attesi; flusso tra -30 e 30 L/min; notte con solo riepilogo senza segnali. Secondo BRP tolto dall'archivio: file nominato dove l'elenco lo conosce ancora, `gaps` dalle 23:15 alle 00:45, pressione intatta. EVE tolto: `events` è `null`. Richiesta annullata: nessun risultato e nessuna notte parziale in memoria. 30 notti aperte in fila: byte in memoria mai oltre il limite, e l'ultima si riapre senza letture. Review Focus 5. Commit `feat: open a night from the originals (SG-16)`.
- [ ] 3. **Grafici, zoom ed eventi.** Dalla barra al flusso nei due archivi, a 1× e 2×; pixel della curva dove atteso; trascinare, spostare, durate, annulla, Esc; clic su un evento porta a 2 minuti centrati; Review Focus 1, con la prima risposta trattenuta dalla prova. Commit `feat: explore the selected night (SG-16)`.
- [ ] 4. **Cursore.** Valore uguale al campione nella vista intera e ingrandita; 100 movimenti causano zero disegni delle curve; in una lacuna restano linea e ora; Review Focus 4. Commit `feat: read samples under the cursor (SG-16)`.
- [ ] 5. **Scelta e ordine.** Trascinamento, pulsanti, caselle, riapertura, preferenza rovinata, notte priva di un segnale scelto. Commit `feat: choose and reorder signals (SG-16)`.
- [ ] 6. **README.** Commit `docs: describe the night view (SG-16)`.
- [ ] 7. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: media al posto degli estremi; lacuna unita; risposta vecchia accettata; memoria senza limite; curva ridisegnata dal cursore.
- [ ] 8. `verification-before-completion`, push e PR con `Closes #33` e schermate sintetiche. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

- `node --test tests/*.test.js`, `node tools/check-v1.js` e `node --test tests/browser/*.test.js` verdi, CI verde sul commit finale.
- La riapertura dei trend legge ancora solo stato e catalogo: la prova esistente resta com'è.
- Misure su notti di 8 ore, nella PR: apertura fino al primo grafico (obiettivo < 500 ms) nei due archivi, zoom, cursore (< 16 ms), con l'elenco dei file di 1.825 notti.
- In questa sessione le prove del browser usano Chromium 1243. Quello fissato nella repository lo prova la CI. Le misure sono su Linux nel cloud: indicative, quelle di riferimento si fanno sul Mac.

## Fuori perimetro

EPAP sovrapposta, impostazioni STR, statistiche della notte e tratti Philips (SG-17), Glasgow (SG-18), Polar ed ECG (SG-19), eliminazione (SG-20), note e marcatori (SG-21), CSV (SG-25), gesti da telefono (SG-35), direzione grafica (SG-42).

Della vista v1 non si portano ora "Vai all'ora" e il pulsante Indietro del browser non chiude la notte: nessuno dei due è nel ticket.

## Rischi e ritorno

- **Dischi lenti o Docker:** ogni prima apertura rilegge circa 3 MB. Se sul Mac si superano i 500 ms, l'alternativa è salvare un indice, che cambia il formato: decisione tua, in un altro ticket.
- **Ritorno:** revert della PR. Nessun dato salvato cambia.
