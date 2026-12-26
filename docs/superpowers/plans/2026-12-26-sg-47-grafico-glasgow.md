# SG-47 - Grafico Glasgow nella notte

> **Per gli agenti:** eseguire con `executing-plans` o `subagent-driven-development`, secondo la scelta del proprietario. I passi usano caselle `- [ ]`.

## In parole semplici

Oggi vedi il totale Glasgow della notte ma non quando peggiora. Con questo ticket compare un grafico in linea con gli altri: una mappa delle nove componenti ora per ora oppure, a scelta, le curve. Tra i numeri della notte si aggiungono le statistiche per respiro.

**Obiettivo:** riportare nella 2.0 mappa, curve e statistiche per respiro della v1, con zoom e cursore condivisi con i segnali.

**Come:** il dettaglio per respiro si ricalcola nel worker della notte dal flusso già letto, e resta in memoria solo per l'ultima notte. `engine/glasgow.js` raggruppa i respiri in colonne. Il grafico riusa assi, trascinamento, cursore, eventi e note di `app/plot.js`. Nessuna dipendenza nuova.

**Riferimenti:** issue #80 (scelta: completo). [Specifica](../specs/2026-12-22-sleep-guardian-2.md), punto 5 "Parità". [Metodo Glasgow](../../glasgow-index.md). v1: `web/glasgow-ui.js` e `heatBins` in `web/glasgow.js` su `legacy/portable`. Prerequisiti: SG-16 e SG-18, già su `main`. Da fare prima di SG-31 e SG-38.

## Scelte da approvare con questo piano

| # | In parole semplici | Proposta |
|---|---|---|
| 1 | Salvare o ricalcolare il dettaglio | Ricalcolarlo all'apertura: il formato dell'archivio non cambia. In una prova su 8 ore sintetiche il solo calcolo ha richiesto 0,13-0,25 s |
| 2 | Non rallentare la notte | Prima compaiono i segnali, poi Glasgow |
| 3 | Dove sta | È una voce tra i "Segnali", si sposta e si nasconde come gli altri. All'inizio è visibile, dopo la limitazione di flusso. Compare una volta anche a chi ha già salvato le sue scelte |
| 4 | Che cosa si vede per primo | La mappa, come nella v1. Con le curve: totale, Flat Top e Top Heavy accesi. Scelte ricordate nel browser |
| 5 | Clic sul grafico | Come negli altri grafici della 2.0: si trascina per ingrandire. Il clic singolo della v1, che apriva due minuti, non si porta |
| 6 | Dati incompleti | Se manca una parte del flusso il grafico lo dice e non disegna: mai una mappa parziale che sembra intera |
| 7 | Colori | Quelli della v1, definiti in `style.css`. La scelta grafica resta a SG-42 |
| 8 | Numero del ticket | SG-47. La riga si aggiunge alla roadmap in questa PR, con SG-31 e SG-38 che dipendono da SG-47 |

## Vincoli

- Solo flusso ResMed a 25 Hz. Nessun Glasgow da flusso Philips a 5 Hz: lì la voce non compare.
- Gli stessi risultati della v1, verificati da `tools/check-v1.js`.
- Il cursore non ridisegna le curve. Cambio notte fino al primo grafico PAP: obiettivo sotto 500 ms.
- Testi in italiano, senza emoji. Solo dati sintetici. Resta la frase "non è una diagnosi".
- Il merge spetta al proprietario.

## Casi da non sbagliare

1. **Pausa scambiata per respiro perfetto:** una colonna senza inspirazioni è vuota, diversa da una con valore 0.
2. **Risposta in ritardo:** il dettaglio di una notte, o di uno zoom, non compare su quello scelto dopo.
3. **Archivio cambiato in un'altra scheda, o calcolo ancora in corso:** si legge il motivo. Quando il risultato arriva, il grafico si riempie da solo.
4. **BRP perso dopo il calcolo:** il totale salvato resta, grafico e statistiche per respiro dicono che manca una parte del flusso.
5. **Zoom di pochi secondi:** può non esserci alcuna inspirazione. Il grafico lo dice e il resto della pagina funziona.

## Interfacce

```js
// engine/glasgow.js: funzioni pure. result: quello di analyzeChannel.
heatBins(result, start, end, width)  // come la v1 -> [{count, overall, skew, ..., ampVar}], lungo width
                                     // overall: media 0-9; componenti: frazione 0-1; count 0 = colonna vuota
breathStats(result)                  // -> {min, med, p95, p995, mean} dei difetti per inspirazione, null se non 'ok'

// archive/archive.js, uguale nei due archivi. Sola lettura.
getGlasgowDetail(key, signal)                    // -> {status: 'ok', stats} | {status: 'unavailable', reason}
getGlasgowBins(key, start, end, width, signal)   // -> {status: 'ok', bins} | {status: 'unavailable', reason}

// app/plot.js
createPlot({onZoom, onPan, onCursor, onNote, height = 180, paint})
// paint(ctx, {view, xOf, width, css, top, base}): scala e dati. Se manca, le curve di oggi.
// Orari, eventi, note, cursore e selezione restano in plot.js, uguali per tutti.

// app/glasgow-plot.js (nuovo)
createGlasgowPlot({onZoom, onPan, onCursor, onNote, choice: {mode, series}, onChoice})
// -> {element, show({start, end, bins | note, events, notes}), cursor(time, ora), notes, clear, pixels, columns(span)}
```

`columns(span)`: per la mappa un pixel CSS per colonna, ma mai meno di 10 secondi (deciso durante il lavoro: da vicino, tra un respiro e l'altro comparivano pause inesistenti); per le curve `max(1, min(floor(pixel / 4), floor(secondi / 30)))`, come nella v1.

## File

| File | Modifica |
|---|---|
| `engine/glasgow.js`, `tests/glasgow.test.js`, `tools/check-v1.js` | `heatBins`, `breathStats` e confronto con la v1 |
| `archive/archive.js`, `tests/browser/archive.test.js` | Le due letture. Dettaglio in memoria per una sola notte, dimenticato in `renew` |
| `app/plot.js`, `app/style.css` | Altezza e disegno come parametri. Le altezze fisse di 140 px diventano una variabile CSS. Colori |
| `app/glasgow-plot.js` | Mappa, curve, scelta del tipo e delle serie |
| `app/night.js`, `app/format.js`, `app/index.html` | Voce `glasgow` tra i segnali, richieste, tabella per respiro |
| `tests/browser/night.test.js` | Prove. L'elenco `DEFAULTS` acquista `glasgow` nelle notti con flusso |
| `README.md`, `docs/glasgow-index.md`, roadmap, questo piano | Documenti |

`archive/published.js` e il server non cambiano: sono solo letture.

## Passi

### 1. Motore

- [x] Ramo `feat/sg-47-grafico-glasgow` da `origin/main` aggiornato, con questo piano. Commit `docs: plan the nightly Glasgow chart (SG-47)`.
- [x] Prove in `tests/glasgow.test.js`, con `channel()` e `start` già presenti:

```js
test('le colonne contano ogni inspirazione una volta e lasciano vuote le pause', () => {
  const r = analyzeChannel(channel()), bins = heatBins(r, start, start + 600000, 20);
  assert.equal(bins.length, 20);
  assert.equal(bins.reduce((s, b) => s + b.count, 0), r.inspirations);
  assert.ok(bins.slice(10).every(b => b.count === 0));
  for (const b of bins) if (b.count) assert.ok(Math.abs(b.overall - COMPONENTS.reduce((s, [k]) => s + b[k], 0)) < 1e-9);
});
test('un intervallo vuoto o un risultato non disponibile danno solo colonne vuote', ...);  // end === start; status 'unavailable'
test('le statistiche per respiro contano i difetti di ogni inspirazione', ...);
// minimo e media uguali a quelli calcolati nella prova su sessions[].breaths[].indices.overall; null se 'unavailable'
```

- [x] `node --test tests/glasgow.test.js`: fallisce, le funzioni non esistono. Portare `heatBins` senza cambiarne il calcolo; `breathStats` usa `stats` di `engine/stats.js` con un campione per inspirazione. Ripetere: verde.
- [x] In `tools/check-v1.js`, per ogni caso di `sameGlasgow` confrontare `heatBins` su tutta la durata con 1.000 colonne, e su due minuti. `node tools/check-v1.js` verde. Commit `feat: group Glasgow breaths over time (SG-47)`.

### 2. Letture dall'archivio

- [x] Prove sui due archivi, con `brp(20)`: le colonne della notte intera coincidono con `heatBins(analyzeChannel(...))`; uno zoom e le statistiche dopo la prima lettura non riaprono originali; dopo l'import di `brp(20, 2)` arrivano i valori nuovi; con uno dei due BRP perso si ottiene `{status: 'unavailable', reason: 'Manca una parte del flusso.'}`; una notte di solo PLD dà il motivo del motore.
- [x] Vederle fallire, poi implementare. Il flusso è completo se i campioni finiti sono almeno `stats['Flow.40ms'].all.count` del catalogo, la regola di `analyzeGlasgow`. Verde. Commit `feat: read Glasgow detail for a night (SG-47)`.

### 3. Mappa nella notte

- [x] Rendere `height` e `paint` parametri di `createPlot` senza cambiare gli altri grafici: le prove esistenti di `night.test.js` restano verdi. Commit `refactor: let a plot choose its height and drawing (SG-47)`.
- [x] Prove dalla pagina, sui due archivi:
  - `glasgow` è tra i segnali, si nasconde, si sposta e si ritrova alla riapertura; con scelte salvate prima di SG-47 compare una volta;
  - con `brp(21, 1)` la riga Flat Top è colorata e la riga Spike no; nel vuoto tra `brp(20)` e `brp(20, 0, 1)` la colonna ha il colore di fondo;
  - lo zoom su un segnale cambia anche la mappa, e trascinare sulla mappa cambia i segnali;
  - il cursore sta alla stessa x su mappa e flusso, senza ridisegni (`window.draws` invariato);
  - casi 2, 3, 4 e 5 dell'elenco sopra, trattenendo le risposte del worker come nelle prove di SG-18;
  - Philips: la voce non c'è.
- [x] Vederle fallire, poi implementare:
  - `labels()` aggiunge `glasgow` se la notte ha `Flow.40ms`; `needed()` e `getSamples` lo escludono; niente pulsanti CSV sulla sua scheda;
  - la richiesta parte quando `draw()` ha mostrato i segnali, con lo stesso `signal` di annullamento, e solo se `glasgow(key, night.revision)` ha stato `ok`; altrimenti il grafico mostra il testo di `figures()`;
  - `glasgow()` della vista, chiamata all'arrivo dei risultati, ridisegna anche il grafico;
  - dieci righe: "Totale" e le nove componenti nell'ordine di `COMPONENTS`. Il nome sta sopra la sua striscia, così il margine sinistro resta 60 px e gli orari sono allineati agli altri grafici;
  - intensità `0,08 + 0,92 × valore`, con il totale diviso per 9, colore `--glasgow: rgb(105 56 170)`. Colonna vuota: colore di fondo;
  - etichetta del cursore: ora e "Glasgow medio 1,3" della colonna, oppure "nessuna inspirazione";
  - testo sotto il titolo: "Più scuro: più respiri con quel difetto. Grigio: nessuna inspirazione."
- [x] Verde. Commit `feat: map Glasgow components over the night (SG-47)`.

### 4. Curve e statistiche per respiro

- [x] Prove: scegliendo "Curve" compaiono totale, Flat Top e Top Heavy, e le altre si accendono una per una; la curva si interrompe nella pausa; senza serie si legge "Scegli almeno una curva."; tipo e serie si ritrovano alla riapertura; la tabella mostra minimo, mediana, 95%, 99,5% e media uguali a `breathStats`, e resta uguale con lo zoom.
- [x] Vederle fallire, poi implementare: totale sulla scala 0-9 a sinistra, componenti 0-1 scritte dentro il bordo destro; dieci colori della v1 come variabili CSS; scelte salvate in `sleep-guardian:night` accanto a `shown` e `order`. La tabella "Difetti per inspirazione" sta nel riquadro Glasgow e si legge dopo i grafici, anche se il grafico è nascosto.
- [x] Verde. Commit `feat: add Glasgow curves and per-breath statistics (SG-47)`.

### 5. Documenti, misure e consegna

- [x] README, `docs/glasgow-index.md` (la 2.0 mostra ora il dettaglio e non lo salva) e roadmap. Commit `docs: describe the nightly Glasgow chart (SG-47)`.
- [x] Prova di sensibilità in locale: colonna vuota come 0, campioni non contati, risposta vecchia accettata, stato non controllato. Le prove devono fallire.
- [x] Misure nella PR, su una notte sintetica di 8 ore: tempo fino al primo grafico PAP prima e dopo, tempo fino alla mappa, tempo di uno zoom.
- [x] Eseguire i comandi di `verify.yml` dalla radice, poi `verification-before-completion`.
- [ ] PR con schermate sintetiche di mappa e curve e `Closes #80`. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli.

## Fuori perimetro

PDF (SG-38), salvataggio del dettaglio per respiro, CSV di Glasgow, componenti nell'andamento, scelta grafica (SG-42 e SG-43).

## Rischi e ritorno

- **Prima apertura più lenta su computer meno veloci.** Il calcolo occupa il worker per una frazione di secondo e parte dopo i segnali: uno zoom fatto in quel momento aspetta. Si misura nella PR.
- **Ritorno:** revert della PR. L'archivio non cambia; nel browser restano preferenze che il codice precedente ignora.
