# Registro dei rischi del server

Decisione: [ADR 0003](decisions/0003-server-su-cloudflare.md). Verifiche del 2026-12-25 su pagine ufficiali di Cloudflare, lette in parte in forma riassunta.

## Rischi

| Rischio | Effetto | Cosa lo riduce | Cosa resta |
|---|---|---|---|
| Accesso ai dati da parte del fornitore o di autorità statunitensi | consegna di metadati e blocchi cifrati | cifratura nel client (0002) | dimensioni, orari, indirizzo IP |
| Furto dell'account Cloudflare o di un token di distribuzione | cancellazione di D1 e R2 o codice alterato | secondo fattore obbligatorio, token con permessi minimi, backup su disco | client alterato, se servito da Cloudflare |
| Log tecnici fuori UE | indirizzo IP e URL conservati fuori UE | log persistenti di Workers disattivati, nessun segreto né dato nell'URL | registri propri del fornitore |
| Client web alterato | lettura dei dati sbloccati | da decidere prima dei dati reali | aperto |
| Account sospeso o perso | archivio remoto irraggiungibile | copia locale e backup su disco | modifiche dal telefono non ancora scaricate |
| Guasto o furto del disco di backup | si perde il backup indipendente | disco cifrato, prova di ripristino trimestrale | copie in un solo luogo |
| Spesa fuori controllo | addebiti oltre il previsto | autenticazione per l'archivio; per i report un identificativo casuale del link o una prova derivata, mai il codice, che decifra (0002); scrittura solo autenticata; avvisi di spesa | nelle pagine lette non c'è un tetto rigido per R2 |
| Aumento dei prezzi | costo più alto | pochi dati | R2 Standard passa da 0,015 a 0,0185 dollari per GB al mese dal 2027-01-01 |
| Limiti del piano gratuito | richieste rifiutate | un solo utente | Workers: 100.000 richieste al giorno, anonime comprese, 10 ms di CPU e 50 sottorichieste per richiesta, corpo fino a 100 MB (conta per i blocchi di SG-26). D1: 500 MB per database, 5 GB per account, 100.000 righe scritte al giorno. R2: 10 GB gratuiti |
| Nuovi subfornitori | altri soggetti trattano i dati | preavviso di 30 giorni nel DPA | il proprietario deve leggerlo |

## Trasferimenti, conservazione, cancellazione e incidenti

- Il DPA prevede per i trasferimenti le clausole contrattuali standard e il Data Privacy Framework.
- [D1 Time Travel](https://developers.cloudflare.com/d1/reference/time-travel/) è sempre attivo: una riga cancellata resta recuperabile per 7 giorni nel piano gratuito, 30 in quello a pagamento. Cancellazione e revoca devono agire sullo stato corrente e tenerne conto dopo un ripristino (SG-41).
- A fine contratto il DPA prevede cancellazione o restituzione dei dati.
- In caso di violazione il DPA prevede un avviso "without undue delay", senza un numero di ore.

## Fornitore, contratto e subfornitori

- Contratto: [Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/), versione 6.4 del 2026-04-03.
- [Subfornitori](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/), elenco del 2025-10-01: per la piattaforma di sviluppo Google (SEE, Stati Uniti, Australia, India) e Oracle (Stati Uniti, SEE, Regno Unito, Giappone, Australia, Canada, Singapore), oltre a società del gruppo Cloudflare e fornitori di supporto.
- Residenza: [R2](https://developers.cloudflare.com/r2/reference/data-location/), [D1](https://developers.cloudflare.com/d1/configuration/data-location/), [esecuzione solo con add-on Enterprise](https://developers.cloudflare.com/data-localization/regional-services/).

## Da verificare prima di creare l'account (SG-33)

- [ ] Il DPA nomina il contratto self-serve: confermare che valga anche senza un piano a pagamento.
- [ ] D1 accetta la giurisdizione `eu`: la [pagina di D1](https://developers.cloudflare.com/d1/configuration/data-location/) la descrive, la [tabella di compatibilità](https://developers.cloudflare.com/data-localization/compatibility/) dice che non è supportata. Si prova con un database vuoto appena creato l'account; se non è accettata, fermarsi e chiedere al proprietario.
- [ ] R2 richiede una carta di pagamento e quali avvisi di spesa offre.
- [ ] La verifica delle passkey sta nei limiti di CPU del piano gratuito.
- [ ] Prezzi e limiti ancora validi.
