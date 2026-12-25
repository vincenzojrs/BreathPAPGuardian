# SG-15 - Scorrere cinque anni di trend

## Context

In parole semplici: oggi le notti si vedono solo in una tabella. Con questo ticket arriva il grafico a barre, con i filtri della v1. Il grafico disegna solo la parte che si vede: nella v1 il disegno si allargava con lo storico e a 730 notti spariva.

Issue #32. Prerequisiti SG-11 e SG-12 su `main`, con SG-13 e SG-14. Spec: `docs/superpowers/specs/2026-12-22-sleep-guardian-2.md`, invariante 4. Riferimento v1: `renderTrend` in `web/glasgow-ui.js` (`ea99605`).

Criteri di accettazione:

- canvas entro l'area visibile, prima e ultima barra selezionabili;
- test a densità 1× e 2× con cambio delle metriche;
- con 90 risultati in cache evitare 91 disegni completi;
- un nuovo risultato compare senza ridisegnare una vista nascosta;
- filtri delle viste della v1 conservati.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Episodi di russamento e limitazione di flusso | Calcolati su richiesta dagli originali, solo se si sceglie una di quelle voci. Formato dell'archivio invariato |
| Giorni senza dati | Notti affiancate, come nella v1 |
| Larghezza | Barre larghe come nella v1, si scorre |
| Metriche scelte | Ricordate in questo browser, fuori dall'archivio |

## Scelte da approvare con questo piano

1. **Apertura sulle notti più recenti.** La v1 partiva dalle più vecchie.
2. **La tabella resta sotto il grafico**, richiudibile. I filtri valgono solo per il grafico, come nella v1.
3. **Toccare una barra seleziona la notte** e ne mostra i valori. Si può fare anche da tastiera (frecce, Inizio, Fine). Aprire la notte è SG-16.
4. **Risultati degli episodi solo in memoria.** In parole semplici: chiudendo la pagina si perdono e alla prossima scelta si ricalcolano. Salvarli vorrebbe dire cambiare il formato dell'archivio.
5. **Alla prima apertura si vede solo l'uso.** La v1 mostrava anche Glasgow, che arriva con SG-18.
6. **"Escludi zeri" entra qui.** Nella v1 stava nella vista della notte ma cambiava anche i trend di frequenza respiratoria, volume e ventilazione.

## Comportamento

**Metriche:** uso, apnee, ipopnee, episodi e minuti di russamento, episodi e minuti di limitazione di flusso, media di ogni segnale presente. Una scala per metrica, con intervallo e unità scritti sotto, come nella v1. Un valore assente non ha barra: mai 0.

**Filtri:** dal, al, nascondi notti sotto 4 ore, media mobile (nessuna, 3, 7, 14 giorni), soglia di russamento, soglia di limitazione di flusso, escludi zeri. La media mobile si calcola dopo i filtri, come nella v1.

**Disegno.** Un contenitore che scorre, largo quanto tutte le notti, e un canvas fermo largo quanto l'area visibile. Larghezza di una notte: `max(50, metriche * 15 + 20)` px, come nella v1. Scale calcolate su tutte le notti filtrate, così non cambiano scorrendo. Il passaggio del cursore aggiorna solo il testo.

**Ridisegni.** Le richieste si raccolgono in un solo disegno per fotogramma. I risultati degli episodi in arrivo si raccolgono in un disegno ogni 250 ms. Se la vista è chiusa non si disegna nulla: si disegna una volta quando si riapre.

**Episodi.** Un Web Worker rilegge gli originali delle notti filtrate, dalla più recente. Salta i file `BRP`, `SAD`, `EVE` e `CSL`, che non contengono quei segnali. Usa `episodes` di `engine/stats.js`. Cambiare soglia, filtri o metrica ferma il calcolo superato. Un nuovo import svuota i risultati in memoria. Finché manca, il valore è "in calcolo", distinto da "non disponibile". Un originale illeggibile toglie il valore solo a quella notte e la pagina lo dice.

## Interfacce

```js
// archive/archive.js, uguale nei due archivi. Sola lettura.
// requests: [{channel:'Snore.2s', threshold:0}]. Le notti si consegnano nell'ordine di keys.
// onNight({key, values}) con values[i] = {count, minutes} | null, oppure onNight({key, error})
archive.episodes(keys, requests, onNight)

// app/chart.js: disegno, scorrimento e selezione. Non conosce archivio né filtri.
createChart({host, onHover(key|null), onSelect(key)}) // -> {show({keys, series})}
// series: [{color, values, lo, hi}], un valore o null per notte.
// Con notti diverse riparte dalle recenti, altrimenti conserva la posizione.

// app/trend.js: metriche, filtri, preferenze, worker degli episodi.
createTrend() // -> {load(archive, nights, trend), stop(), resume()}
```

Preferenza in `localStorage`, chiave `sleep-guardian:trend`, valore `{metrics:[...]}`. Se è illeggibile o bloccata si parte dall'uso.

## File

| File | Modifica |
|---|---|
| `app/chart.js`, `app/trend.js`, `app/episodes-worker.js` (nuovi) | Come sopra |
| `archive/archive.js` | `episodes`, che riusa `current` e `buildNight` |
| `app/app.js`, `app/index.html`, `app/style.css` | Controlli, grafico, tabella richiudibile, colori in un solo punto |
| `tests/browser/trend.test.js` (nuovo) | Prove della pagina a 1× e 2× |
| `tests/browser/archive.test.js` | `episodes` sui due archivi |
| `README.md`, questo piano | Istruzioni |

Nessuna dipendenza nuova, nessun formato persistente toccato, `verify.yml` invariato. In `local/server.py` una riga: le risposte partono senza l'attesa di 40 ms, trovata misurando gli episodi.

## Review Focus

Cosa può fare male a chi usa l'app; ognuno ha la sua prova.

1. **Risultato vecchio dopo un cambio di soglia.** Non deve mai comparire sotto la soglia nuova.
2. **Zero scambiato per assente, o il contrario.** 0 episodi è un valore; una notte con il solo riepilogo non ne ha.
3. **Filtri che non lasciano notti**, o date invertite: un messaggio, non un grafico vecchio.
4. **Notte selezionata che esce dai filtri:** la selezione si toglie.
5. **Import mentre si calcolano gli episodi:** il calcolo si ferma, poi riparte sui dati nuovi.

## Passi (con `tdd` e `ponytail`)

Punti di test: `openArchive().episodes` sui due archivi e la pagina. I disegni si contano spiando il canvas dalla prova, senza codice apposta nell'app.

- [ ] 0. Piano nella repository. Commit `docs: plan the trend chart (SG-15)`.
- [ ] 1. **Episodi dall'archivio.** Notte campione, valori attesi calcolati a mano: russamento soglia 0 dà `{count:0, minutes:0}`; la limitazione di flusso (10 campioni su 100 a 0,2) coincide con il conto a mano a soglia 0 e dà 0 a soglia 0,2; notte con solo riepilogo `null`; originale mancante o rovinato solo `error` su quella notte. Con una versione aggiornata di un file vale l'ultima. Commit `feat: count episodes from the originals (SG-15)`.
- [ ] 2. **Grafico che scorre.** 1.825 notti nel catalogo, a 1× e 2×: canvas mai più largo dell'area visibile; con Inizio e Fine, e con un clic dopo lo scorrimento, si selezionano `keys[0]` e `keys.at(-1)`; i pixel della barra hanno il colore della metrica. Lo stesso dopo aver aggiunto e tolto metriche e dopo un ridimensionamento. Il cursore non causa disegni. Commit `feat: scroll five years of trends (SG-15)`.
- [ ] 3. **Filtri e preferenze.** Un caso per filtro con valori attesi a mano, compresa la media mobile con un giorno mancante e gli zeri esclusi; Review Focus 3 e 4; metriche ritrovate alla riapertura; preferenza rovinata. Commit `feat: filter trends as in v1 (SG-15)`.
- [ ] 4. **Episodi nel grafico.** 90 notti: a risultati in cache, rimettere la metrica causa un solo disegno; all'arrivo dei 90 risultati i disegni restano molto meno di 90; a vista chiusa sono zero e alla riapertura uno, con i valori nuovi; Review Focus 1, 2 e 5. Commit `feat: chart episodes above a threshold (SG-15)`.
- [ ] 5. **README.** Commit `docs: describe the trend chart (SG-15)`.
- [ ] 6. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: canvas largo quanto lo storico; un disegno per risultato; disegno a vista chiusa; `null` come 0; worker superato non fermato.
- [ ] 7. `verification-before-completion`, push e PR con `Closes #32` e schermate sintetiche. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

- `node --test tests/*.test.js`, `node tools/check-v1.js` e `node --test tests/browser/*.test.js` verdi, CI verde sul commit finale.
- La riapertura legge ancora solo stato e catalogo: la prova esistente resta com'è.
- Misure con 1.825 notti, nella PR: avvio (obiettivo < 2 s), cambio di metrica (< 200 ms), cursore (< 16 ms), tempo per notte degli episodi.
- In questa sessione le prove del browser usano un Chromium già installato (revisione 1243) perché il download di quello fissato (1260) è bloccato. Quello fissato lo prova la CI. Le misure sono su Linux nel cloud: indicative, quelle di riferimento si fanno sul Mac.

## Fuori perimetro

Apertura della notte, zoom e valore sotto il cursore nel segnale (SG-16), Glasgow (SG-18), Polar (SG-19), direzione grafica (SG-42).

Il riquadro "At a glance" della v1 (medie delle ultime 7 notti) non è citato in nessun ticket: va deciso prima di SG-31, che verifica la parità.

## Rischi e ritorno

- **Primo calcolo degli episodi lento su cinque anni:** rilegge un gruppo di file per notte. Le barre recenti compaiono per prime e la pagina resta usabile; restringere le date riduce il lavoro.
- **Ritorno:** revert della PR. Nessun dato salvato cambia.
