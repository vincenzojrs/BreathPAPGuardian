# Registro dei rischi del server

Decisione: [ADR 0003](decisions/0003-server-su-cloudflare.md). Verifiche del 2026-12-25 su pagine ufficiali di Cloudflare, lette in parte in forma riassunta.

## Rischi

| Rischio | Effetto | Cosa lo riduce | Cosa resta |
|---|---|---|---|
| Accesso ai dati da parte del fornitore o di autorità statunitensi | consegna di metadati e blocchi cifrati | cifratura nel client (0002) | dimensioni, orari, indirizzo IP |
| Client web alterato | lettura dei dati sbloccati | da decidere prima dei dati reali | aperto |
| Account sospeso o perso | archivio remoto irraggiungibile | copia locale e backup su disco | modifiche dal telefono non ancora scaricate |
| Guasto o furto del disco di backup | si perde il backup indipendente | disco cifrato, prova di ripristino trimestrale | copie in un solo luogo |
| Spesa fuori controllo | addebiti oltre il previsto | autenticazione o codice richiesti per leggere e scrivere, avvisi di spesa | nelle pagine lette non c'è un tetto rigido per R2 |
| Aumento dei prezzi | costo più alto | pochi dati | R2 Standard passa da 0,015 a 0,0185 dollari per GB al mese dal 2027-01-01 |
| Limiti del piano gratuito | richieste rifiutate | un solo utente | 100.000 richieste al giorno e 10 ms di CPU per richiesta in Workers, 5 GB in D1, 10 GB gratuiti in R2 |
| Nuovi subfornitori | altri soggetti trattano i dati | preavviso di 30 giorni nel DPA | il proprietario deve leggerlo |

## Fornitore, contratto e subfornitori

- Contratto: [Customer DPA](https://www.cloudflare.com/cloudflare-customer-dpa/), versione 6.4 del 2026-04-03.
- [Subfornitori](https://www.cloudflare.com/gdpr/subprocessors/cloudflare-services/), elenco del 2025-10-01: per la piattaforma di sviluppo Google (SEE, Stati Uniti, Australia, India) e Oracle (Stati Uniti, SEE, Regno Unito, Giappone, Australia, Canada, Singapore), oltre a società del gruppo Cloudflare e fornitori di supporto.
- Residenza: [R2](https://developers.cloudflare.com/r2/reference/data-location/), [D1](https://developers.cloudflare.com/d1/configuration/data-location/), [esecuzione solo con add-on Enterprise](https://developers.cloudflare.com/data-localization/regional-services/).

## Da verificare prima di creare l'account (SG-33)

- [ ] Il DPA vale per un account self-serve gratuito: la pagina letta non lo dice in modo esplicito.
- [ ] R2 richiede una carta di pagamento e quali avvisi di spesa offre.
- [ ] La verifica delle passkey sta nei limiti di CPU del piano gratuito.
- [ ] Prezzi e limiti ancora validi.
