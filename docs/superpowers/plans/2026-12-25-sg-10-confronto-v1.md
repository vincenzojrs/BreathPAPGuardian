# SG-10 - Confrontare in automatico i numeri con la v1

## Context

In parole semplici: il motore nuovo deve dare gli stessi numeri della v1. Oggi lo controlla uno script che gira solo sul Mac, quando qualcuno si ricorda di lanciarlo. Con questo ticket il controllo gira su ogni PR, la blocca se un numero cambia e dice quale: caso, notte, segnale, campione, valore della v1 e valore nuovo.

Issue #27. Prerequisiti SG-07, SG-08 e SG-09 già uniti (`main` a `082ca03`). Oggi: 89 test su 89 e `tools/check-v1.js` verde in circa 2 secondi.

Criteri di accettazione:

- gli stessi dati sintetici passano nella v1 e nel motore nuovo;
- la CI fallisce e indica la grandezza che diverge.

Cosa manca: `check-v1.js` copre già quasi tutti i confronti, ma non gira in CI, si ferma alla prima differenza e mostra un estratto senza notte né posizione (provato: su 270.000 campioni si legge solo `0.5 / 0.6`).

## Scelte da approvare con questo piano

1. **Stesso controllo `verify`.** Un passo in più nel job esistente, già obbligatorio per il merge. Nessuna modifica alla protezione di `main`.
2. **v1 fissata a un commit.** `tools/v1.js` userà `ea99605f5708d1eabe0e0f9a19be01468c77bfd7` (oggi uguale a `v1-portable` e `legacy/portable`) invece del ramo. Una correzione futura alla v1 non farà fallire PR estranee: il riferimento si aggiorna con una PR.
3. **Uguaglianza esatta**, senza tolleranza, come oggi. Se SG-11 ne avrà bisogno per le statistiche, si decide lì.
4. **Prova del fallimento sul ramo della PR**, come in SG-03: un commit con un errore voluto, CI rossa, poi `git revert`. I due commit restano nella cronologia.

## File

| File | Modifica |
|---|---|
| `tools/compare.js` (nuovo) | `differences(actual, expected)`: elenco di differenze con percorso leggibile |
| `tests/compare.test.js` (nuovo) | Test del comparatore |
| `tools/check-v1.js` | Usa il comparatore, prosegue dopo una differenza, casi mancanti |
| `tools/v1.js` | `REF` fissato al commit |
| `.github/workflows/verify.yml` | `fetch-depth: 0` nel checkout (la repo pesa circa 2 MB) e passo `node tools/check-v1.js` |
| `README.md`, `docs/benchmarks/2026-12-v1.md` | Comando di confronto e riferimento alla v1 fissata |

Nessuna modifica a `engine/`, nessuna dipendenza nuova.

## Comportamento del comparatore

Esempio di messaggio:

```
ResMed, completa: nights[2026-12-20].channels.Flow.40ms.segments[1].values[123]: v1 0.6, motore 0.5 (1 valore diverso su 135000)
```

- Le notti si abbinano per `key`: una notte mancante si segnala come tale, senza spostare il confronto sulle altre.
- Per un vettore numerico: una sola riga con prima posizione, due valori e numero di differenze. Lunghezze diverse: si indicano entrambe.
- Stesso rigore di `deepStrictEqual`: `NaN` uguale a `NaN`, `0` diverso da `-0`, campi in più o in meno e tipi diversi segnalati. Se il comparatore non trova nulla, `check-v1.js` esegue comunque `assert.deepStrictEqual`: il controllo non può diventare più debole di oggi.
- `check-v1.js` raccoglie le differenze di tutti i casi, ne stampa al massimo 10 per caso con il totale, ed esce con codice 1.

## Passi (con `tdd` e `ponytail`)

Punti di test: `differences` e il codice di uscita di `tools/check-v1.js`.

0. `git fetch`, ramo `feat/sg-10-confronto-v1` da `origin/main`. Salvare questo piano in `docs/superpowers/plans/2026-12-25-sg-10-confronto-v1.md`. Commit `docs: plan the automatic v1 comparison (SG-10)`.
1. **Comparatore.** Test, visti fallire, poi `tools/compare.js`: strutture uguali, campione diverso, lunghezza diversa, notte mancante, campo mancante, `NaN`, `-0`, tipo diverso. Commit `feat: name the value that differs (SG-10)`.
2. **Confronto con la v1.** In `check-v1.js` sostituire i `deepStrictEqual` tra v1 e motore (ResMed, Glasgow, Polar, Philips DS1, DS2). Restano come sono i risultati attesi di SG-05 e le due differenze Polar volute di SG-08. Casi da aggiungere:
   - EDF con sola intestazione: stesso codice `EDF_NO_DATA` nei due motori;
   - flusso a 5 Hz: Glasgow `unavailable` in entrambi.

   Commit `test: report every difference from v1 (SG-10)`.
3. **CI e documenti.** `tools/v1.js`, `verify.yml`, README e rapporto. Commit `ci: compare the engine with v1 (SG-10)`.
4. **Sensibilità, in locale.** Alterare un punto alla volta e ripristinarlo: scala EDF, confine delle 12, una componente Glasgow, un valore Philips, l'orario Polar. Ogni volta lo script deve fallire e nominare la grandezza giusta. Esiti nella PR.
5. **Prova in CI.** Push e PR con `Closes #27`. Commit con un errore voluto nella scala EDF, run rossa, `git revert`, run verde. Link a entrambe nella PR. Se anche i test unitari fallissero, il passo di confronto non partirebbe: ha quindi `if: ${{ !cancelled() }}`, così la grandezza compare comunque.
6. `verification-before-completion`, poi un revisore indipendente (subagente di fascia alta, contesto pulito) con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta al proprietario.

## Verifica

Dalla radice, con Node 22.24.0:

- `node --test tests/*.test.js`: tutto verde, compresi gli 89 test di oggi;
- `node tools/check-v1.js`: `v1: risultati attesi confermati`, codice 0;
- lo stesso su un clone pulito, per escludere dipendenze dallo stato locale;
- CI `verify` rossa sul commit con l'errore, con caso e grandezza nel log, e verde sul commit finale.

## Fuori perimetro

- Statistiche e medie mobili: SG-11 aggiungerà il proprio confronto. Finestre ECG: SG-19.
- Dati reali: SG-31.

## Limiti e ritorno

- La parità vale per i casi sintetici provati, non per ogni file possibile.
- Rischio basso: cambiano solo strumenti, test e CI. Si annulla con un revert della PR.
