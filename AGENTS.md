# Sleep Guardian: istruzioni per gli agenti

BreathPAPGuardian diventa Sleep Guardian e viene riscritto. La versione da usare fino al rilascio della 2.0 è la v1 portatile (ramo `legacy/portable`, tag `v1-portable`).

Prima di lavorare a un ticket leggi:

- [piano e dipendenze](docs/superpowers/plans/2026-12-22-sleep-guardian-2.md): i ticket `SG-` e il loro ordine
- [metodo di lavoro, test e rilascio](docs/superpowers/plans/2026-12-22-engineering.md)
- [specifica](docs/superpowers/specs/2026-12-22-sleep-guardian-2.md): invarianti del prodotto
- [decisioni architetturali](docs/architecture/decisions/README.md)

Queste regole prevalgono sulle skill.

## Autorità

- Spettano al proprietario: merge, rilascio, uso di dati reali, modifiche amministrative della repo.
- Lavora su un ramo e consegna con una PR. La cronologia si conserva: niente push su `main`, force push o rami cancellati.
- Chiedi prima di decidere su: feature ambigue, significato di un segnale, formato persistente, infrastruttura, sicurezza, dipendenze di produzione, istruzioni degli agenti, direzione grafica. Davanti a un dubbio sostanziale fermati e chiedi.
- In GitHub, CI e contesti degli agenti solo dati sintetici.
- `main` è protetto: PR, CI `verify` verde e discussioni risolte. Gli agenti usano l'account del proprietario, quindi nessuna regola tecnica impedisce loro il merge: il divieto resta questo testo.

## Ciclo di una PR

Un ticket per PR. Sviluppo con `tdd` e `ponytail`. Poi un revisore indipendente, modello di fascia alta e contesto pulito, applica `ponytail-review` sul commit finale. Massimo tre cicli di correzione, poi porta il caso al proprietario. I passi completi sono nel metodo di lavoro.

## Skill

Stanno in `.agents/skills/<nome>/SKILL.md`. Dove una skill scrive `superpowers:<nome>` intende `.agents/skills/<nome>`. Provenienza nel [registro](.agents/skills/README.md).

| Quando | Skill |
|---|---|
| Scelte aperte di una feature | `grilling` (il proprietario può digitare `/grill-me`) |
| Alternative di progettazione | `brainstorming` |
| Piano di un ticket | `writing-plans` |
| Scrittura di codice | `tdd` e `ponytail` |
| Interfaccia di un modulo | `codebase-design` |
| Bug o test che fallisce | `systematic-debugging` |
| Esecuzione di un piano | `subagent-driven-development`, oppure `executing-plans` se concordato |
| Prima di dire che è finito | `verification-before-completion` |
| Revisione | `ponytail-review` |
| Da piano a issue | `to-tickets`, avviata dal proprietario con `/to-tickets` |

## Dove le skill dicono altro

- `subagent-driven-development` ed `executing-plans` chiedono di decidere senza fermarsi: valgono le regole sull'autorità. La prima ammette cinque cicli, la seconda esclude una nuova revisione: valgono tre cicli e la revisione sul commit finale.
- `finishing-a-development-branch`: scegli sempre l'opzione PR.
- TDD: segui `tdd`. I punti di test che chiede di confermare si scrivono nel piano del ticket, approvato dal proprietario. `test-driven-development` serve ai richiami di Superpowers. Cancellare codice non ancora salvato richiede l'ok del proprietario.
- `brainstorming`, pagina visiva: solo con l'ok del proprietario, senza dati personali, avviata con `SUPERPOWERS_DISABLE_TELEMETRY=1` (altrimenti carica un logo da un sito esterno).
- `find-polluter.sh` richiede `npm test`, che qui non c'è: darebbe un falso esito pulito.
- `setup-matt-pocock-skills` (la avvia il proprietario): `triage` non è inclusa, quindi prima di `to-tickets` crea l'etichetta `ready-for-agent` con il suo ok. Scrivi in `AGENTS.md`. Le decisioni stanno in `docs/architecture/decisions/`, non in `docs/adr/`.
- Niente emoji, anche dove il formato di una skill le prevede.

## Testi e verifiche

- Testi del progetto in italiano, con il trattino `-` e senza emoji.
- Comandi di test: quelli di [`verify.yml`](.github/workflows/verify.yml), da eseguire dalla radice.
