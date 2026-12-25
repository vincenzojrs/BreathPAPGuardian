# SG-11 - Statistiche e medie mobili a costo lineare

## Context

In parole semplici: il motore nuovo legge le notti ma non sa ancora calcolare minimo, mediana, media e percentili, né la media mobile dei trend. La v1 li calcola bene, ma la media mobile confronta ogni notte con tutte le altre: con cinque anni di dati diventa lenta anche quando lo smoothing è spento. Portiamo questi calcoli nel motore con gli stessi numeri e senza quella lentezza.

Issue #28. Prerequisito SG-06 unito. SG-10 è unito (PR #69, `main` a `e6613ad`), quindi il confronto automatico con la v1 è già disponibile. Oggi: 95 test su 95 e `tools/check-v1.js` verde.

Criteri di accettazione:

- medie per giorni di calendario identiche con buchi e valori assenti;
- il conteggio delle operazioni cresce linearmente anche senza smoothing.

## Misure fatte per scegliere

Prova in memoria su questo Mac, mediana di cinque: 1.825 notti sintetiche con date mancanti e valori assenti.

| Metodo | Tempo (finestre da 1 a 90 giorni) | Medie diverse dalla v1 |
|---|---:|---:|
| v1 | 302-312 ms | - |
| Finestra che scorre, somma rifatta per ogni notte | 0,2-0,4 ms | 0 |
| Somma corrente (aggiungi il nuovo, togli il vecchio) | 0,2-0,4 ms | 1.239-1.620 su 1.825 |

Le differenze della somma corrente nascono dagli arrotondamenti dei decimali.

Statistiche di un segnale di 8 ore a 25 Hz (720.000 campioni): v1 132 ms, con ordinamento su `Float64Array` 27 ms, stessi risultati.

## Scelte da approvare con questo piano

1. **Media mobile: finestra che scorre, somma rifatta.** In parole semplici: guarda solo i giorni della finestra, non tutto lo storico. A finestra fissa il costo cresce in proporzione alle notti e i numeri restano identici alla v1, senza tolleranza. Il costo cresce anche con l'ampiezza della finestra, ma resta trascurabile (0,7 ms a 365 giorni).
2. **Percentili: ordinamento, non strettamente lineare.** In parole semplici: per una mediana esatta i campioni vanno messi in ordine. Il costo è `n log n` sui campioni di una notte, come nella v1 ma circa cinque volte più rapido. Il criterio "lineare" vale per la media mobile, come nella specifica.
3. **Righe in ordine di data, una per giorno.** `movingMean` lo richiede e lo dichiara in un commento. `buildNights` le produce già così e i filtri della v1 mantengono l'ordine.
4. **Esecuzione diretta** in questa sessione (`executing-plans`), dato che il ticket è piccolo. La revisione finale resta indipendente.

## File

| File | Modifica |
|---|---|
| `engine/stats.js` (nuovo) | `displayUnit`, `stats`, `episodes`, `movingMean` |
| `tests/stats.test.js` (nuovo) | Test con valori attesi calcolati a mano e conteggio delle letture |
| `tools/check-v1.js` | Confronto di statistiche, episodi e medie mobili con la v1 |
| `README.md` | Riga su `engine/`: aggiungere statistiche e medie mobili |
| `docs/superpowers/plans/2026-12-25-sg-11-statistiche.md` (nuovo) | Questo piano |

Nessuna dipendenza nuova, nessun formato persistente toccato.

## Comportamento

Portato da `web/core.js` e `web/glasgow.js` della v1 (`ea99605`):

- `stats(channel, excludeZeros = false)` restituisce `{min, med, p95, p995, mean, count}` nell'unità mostrata (L/s in L/min, L in mL). Canale assente o senza valori finiti: `null`, mai 0. Se un tratto ha `step` (Philips), i percentili sono pesati per durata.
- `displayUnit(unit)` dice in quale unità sono quei numeri.
- `episodes(channel, threshold = 0)` restituisce `{count, minutes}`. Un vuoto oltre 1 ms tra due tratti interrompe l'episodio.
- `movingMean(rows, key, days)` aggiunge `smoothed`. La finestra comprende il giorno della riga e i `days - 1` precedenti. Un giorno assente non diventa zero. Se manca il valore del giorno, `smoothed` è `null`.

Nucleo della media mobile:

```js
export function movingMean(rows,key,days){
 const times=rows.map(row=>Date.parse(row.key+'T12:00:00Z'));
 let from=0;
 return rows.map((row,i)=>{
  while(times[from]<times[i]-(days-1)*DAY)from++;
  if(!Number.isFinite(row[key]))return {...row,smoothed:null};
  // Somma rifatta a ogni riga: una somma corrente accumula arrotondamenti e non coincide con la v1.
  let sum=0,count=0;
  for(let j=from;j<=i;j++)if(Number.isFinite(rows[j][key])){sum+=rows[j][key];count++;}
  return {...row,smoothed:sum/count};
 });
}
```

Per `stats` la modifica rispetto alla v1 è solo l'ordinamento su `Float64Array` quando non ci sono pesi. Unica differenza possibile: il segno dello zero (`-0` e `0`), senza effetto sul valore. Se emerge nel confronto, la porto a te invece di allentare il controllo.

## Passi (con `tdd` e `ponytail`)

Punti di test: le quattro esportazioni di `engine/stats.js` e il codice di uscita di `tools/check-v1.js`.

0. `git fetch`, ramo `feat/sg-11-statistiche` da `origin/main`. Salvare il piano. Commit `docs: plan statistics and moving means (SG-11)`.
1. **Media mobile.** Un test alla volta, visto fallire:
   - il caso della v1: 1 gennaio = 1, 2 gennaio assente, 10 gennaio = 3, finestra 3, risultato `[1, null, 3]`;
   - buchi di calendario, bordo esatto della finestra, cambio di mese e d'anno, `NaN` e `undefined`, zero contato come valore, righe d'ingresso invariate, elenco vuoto;
   - conteggio: proprietà con getter che contano le letture. Da 1.000 a 2.000 notti le letture al massimo raddoppiano (margine 5%), con finestra 1 e 30. Verificare che lo stesso test fallisca con l'algoritmo della v1, dove quadruplicano.

   Commit `feat: compute calendar moving means in linear time (SG-11)`.
2. **Statistiche ed episodi.** Test con attesi a mano:
   - percentili interpolati, conversione delle unità, `NaN` scartati, zeri esclusi solo a richiesta, `null` se non resta nulla, campioni d'ingresso invariati;
   - il caso Philips della v1: 110 s a 10 e 10 s a 100, mediana 10, media 17,5;
   - notte campione: pressione 6 / 8 / 10 / media 23/3, flusso minimo -30 e media 0;
   - episodi: soglia esclusa, episodio che continua tra tratti contigui e si interrompe su un vuoto o un `NaN`.

   Commit `feat: compute signal statistics and episodes (SG-11)`.
3. **Confronto con la v1.** In `check-v1.js`, con `same` già esistente:
   - `stats` (con e senza zeri) ed `episodes` (due soglie) su ogni canale delle notti ResMed, Philips e DreamStation 2 già costruite;
   - `movingMean` su 1.825 notti sintetiche a sequenza fissa, con buchi e assenze, finestre 1, 3, 7, 14 e 30.

   README. Commit `test: compare statistics with v1 (SG-11)`.
4. **Sensibilità, in locale.** Alterare e ripristinare un punto alla volta: ampiezza della finestra di un giorno, somma corrente al posto di quella rifatta, peso Philips, un percentile. Ogni volta il controllo deve fallire e nominare la grandezza. Esiti nella PR.
5. `verification-before-completion`, push e PR con `Closes #28`. Poi un revisore indipendente (subagente di fascia alta, contesto pulito) con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

Dalla radice, con Node 22.24.0:

- `node --test tests/*.test.js`: tutto verde, compresi i 95 test di oggi;
- `node tools/check-v1.js`: `v1: risultati attesi confermati`, codice 0;
- misura prima/dopo su 1.825 notti, riportata nella PR;
- CI `verify` verde sul commit finale.

## Fuori perimetro

- Grafico dei trend e scelta della finestra: SG-15. Valore sotto il cursore (`sample`): SG-16.
- Tabella delle statistiche e scelta dei segnali a cui applicare "escludi zeri": SG-17.
- Medie Polar: SG-19. Salvataggio dei riepiloghi: SG-12.

## Rischio e ritorno

Rischio basso: un modulo nuovo che nessuna schermata usa ancora. Si annulla con un revert della PR.
