# SG-20 - Escludere una notte senza danneggiare le adiacenti

## Context

In parole semplici: oggi una notte importata non si può togliere. Con questo ticket si esclude: sparisce da grafico, tabella e calcoli, e non torna rileggendo la scheda SD. Le altre notti restano identiche, e quella esclusa si può ripristinare quando si vuole.

Issue #37. Prerequisito SG-14 su `main`. Si parte da `origin/main` dopo la PR #82 (`eb4f9b2`), che comprende SG-19.

Criteri di accettazione:

- la notte resta esclusa anche dopo il reimport di uno STR comune;
- riabilitazione esplicita e conservazione delle altre date.

## Decisioni già prese da te

| Tema | Scelta |
|---|---|
| Dati della notte | Esclusa, dati conservati. Nessun originale cancellato o modificato |
| Nome | "Escludi la notte", elenco "Notti escluse", pulsante "Ripristina" |

## Scelte da approvare con questo piano

1. **Formato versione 5.** In parole semplici: serve un posto dove ricordare le notti escluse. Gli archivi 2, 3 e 4 si convertono da soli aggiungendo un elenco vuoto. Dopo, il codice precedente non li apre più.
2. **La notte esclusa si aggiorna lo stesso.** Se la scheda porta file nuovi per quella notte, si salvano e il riepilogo si ricalcola senza mostrarla. Così il ripristino è immediato e corretto, senza SD.
3. **Messaggio dell'import.** Le notti escluse non contano tra le nuove o aggiornate. Se ne sono state toccate, il messaggio lo dice: "N restano escluse".
4. **Fascia Polar.** La registrazione collegata sparisce e torna con la notte. Una notte esclusa non viene proposta per un nuovo collegamento.
5. **Esecuzione diretta** in questa sessione (`executing-plans`), poi revisore indipendente.

## Come funziona

**Formato 5.** Tabella SQLite `excluded (key TEXT PRIMARY KEY)` e store IndexedDB `excluded` con chiave `key`. L'elenco è separato dal catalogo, quindi un import che riscrive la notte non può riabilitarla.

**Un solo filtro.** `createArchive` avvolge `backend.catalog`: legge le righe, poi l'elenco delle escluse, e le toglie. Trend, Glasgow, apertura della notte e anteprima Polar passano già tutti da lì.

**Scritture.** Escludere e ripristinare usano lo stesso blocco degli import, partono dalla revisione attesa e la aumentano di uno, in una sola transazione (ADR 0001). Il cambio di revisione svuota da solo la memoria delle notti aperte. Un import iniziato prima riceve un conflitto.

```js
// Backend (browser.js, portable.js)
excluded()                               // -> [key]
saveExcluded(expected, key, excluded)    // revisione + 1, CONFLICT se cambiata

// archive/archive.js
getExcluded()                            // -> [key], ordinate
excludeNight(key)                        // NO_NIGHT se non è visibile
restoreNight(key)                        // se non è esclusa non scrive nulla
importSources(...)                       // il risultato ha in più `excluded`
```

Server: `GET /api/excluded` e `POST /api/excluded` con `{expected, key, excluded}`. Rifiuta con 400 una data non valida, l'esclusione di una notte fuori catalogo e il ripristino di una non esclusa.

**Pagina.** Nella barra della notte c'è "Escludi la notte", con questa conferma: "Escludere la notte del ...? Non comparirà più, nemmeno reimportando la scheda SD. I suoi dati restano nell'archivio e puoi ripristinarla dalla pagina iniziale." Poi si torna alla pagina iniziale, dove il riquadro "Notti escluse (N)" compare solo se ce ne sono, anche quando sono escluse tutte. Durante una scrittura i due comandi sono disattivati.

## File

| File | Modifica |
|---|---|
| `archive/archive.js` | Filtro unico, tre operazioni nuove, conteggio nell'import |
| `archive/browser.js`, `archive/portable.js`, `local/server.py` | Versione 5, elenco, scrittura sulla revisione attesa |
| `app/index.html`, `app/night.js`, `app/app.js` | Comando, conferma, elenco, ripristino, messaggio, fuoco della tastiera |
| `tests/server.test.js`, `tests/browser/{archive,night,page}.test.js` | Prove |
| `README.md`, `docs/superpowers/plans/2026-12-25-sg-20-escludere-notte.md` | Uso, formato 5, questo piano |

Si riusano: `writing` (blocco delle scritture) e `fail` in `archive.js`, lo schema di `savePolar` nei due archivi e nel server, `busy`/`free`/`failed` e `onHide` in `app.js`, `button` in `night.js`. Nei test `both`, `str`, `pld`, `once`, `version2`, `philipsCard`.

Nessuna dipendenza nuova, nessuna modifica a `engine/` o a `verify.yml`.

**Prove esistenti che cambiano atteso:** il risultato dell'import ha un campo in più, la versione del formato passa da 4 a 5 (e quella "più recente" da 5 a 6), la riapertura legge anche l'elenco delle escluse.

## Review Focus

1. **STR comune cambiato proprio nel giorno escluso.** In parole semplici: è il caso in cui la notte rischia di tornare. Resta esclusa, le altre righe del catalogo sono identiche a prima.
2. **File Philips a cavallo del mezzogiorno.** In parole semplici: lo stesso file serve a due notti. Esclusa una, l'altra conserva uso, eventi e segnali.
3. **Ripristino dopo un reimport.** Il catalogo è uguale a quello di un import unico degli stessi file.
4. **Due schede aperte.** Un import iniziato prima dell'esclusione non la annulla: riceve un conflitto. Una notte esclusa altrove non si apre più.
5. **Esclusione durante il calcolo di Glasgow.** Il risultato in ritardo viene rifiutato, le altre notti si completano.

## Passi (con `tdd` e `ponytail`)

Punti di test: `openArchive()` sui due archivi, il server via HTTP, la pagina. Durante lo sviluppo solo le prove toccate, suite intera prima di consegnare, come hai chiesto.

- [ ] 0. `git fetch`, ramo `feat/sg-20-escludere-notte` da `origin/main`, piano nella repository. Commit `docs: plan excluding a night (SG-20)`.
- [ ] 1. **Formato 5.** Conversione da 2, 3 e 4 senza toccare il resto, conversione interrotta che non lascia nulla, versione 6 rifiutata. Scrittura rifiutata con revisione vecchia, notte ignota o data non valida; elenco presente dopo il riavvio. Commit `feat: store excluded nights in both archives (SG-20)`.
- [ ] 2. **Esclusione e ripristino.** La notte sparisce da `listNights`, `getTrend`, `getNight`, Glasgow e anteprima Polar. Originali identici byte per byte. Review Focus da 1 a 5. Commit `feat: exclude and restore a night (SG-20)`.
- [ ] 3. **Pagina.** Escludere con conferma e con annullamento, reimport della stessa cartella, riapertura, ripristino, tutte le notti escluse, errore del server mostrato. Commit `feat: exclude a night from its view (SG-20)`.
- [ ] 4. **Documenti.** README con comando, cosa resta sul disco e formato 5. Commit `docs: describe excluded nights (SG-20)`.
- [ ] 5. **Sensibilità, in locale.** Rompere un punto alla volta e vedere fallire le prove: filtro tolto, revisione non controllata, revisione non aumentata, conteggio dell'import senza escluse.
- [ ] 6. `verification-before-completion`, push e PR con `Closes #37`. Revisore indipendente di fascia alta, contesto pulito, con `ponytail-review` sul commit finale, massimo tre cicli. Il merge resta a te.

## Verifica

- Dalla radice, con `caffeinate -dis`: `node --test tests/*.test.js`, `node tools/check-v1.js`, `node --test tests/browser/*.test.js`, `bash tools/check-docker.sh`. CI verde sul commit finale.
- A mano, con dati sintetici sul server locale: import, esclusione di una notte in mezzo, reimport, riavvio del server, ripristino. Schermate sintetiche nella PR.

## Fuori perimetro

- **Rimozione definitiva dal disco.** La specifica la vuole separata e con anteprima, ma nessun ticket la descrive in modo esplicito. Lo segnalo nella PR: decidi tu se aprire un ticket nuovo o aggiungerla a SG-41.
- Note e allegati (SG-21), pubblicazioni e backup (SG-27, SG-28), importazione delle esclusioni della v1 (SG-29, SG-30).

## Rischi e ritorno

- **Spazio e riservatezza:** escludere non libera spazio e non cancella dati. Lo dicono la conferma e il README.
- **Ritorno:** revert della PR. Un archivio già alla versione 5 viene rifiutato dal codice precedente senza essere toccato, e andrebbe reimportato.
