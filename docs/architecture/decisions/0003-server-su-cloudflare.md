# 0003. Server su Cloudflare

**Stato:** approvata
**Sostituisce:** nessuna

Formato dei dati: [0001](0001-contratto-e-formato-di-archivio.md). Chiavi e minacce: [0002](0002-chiavi-e-modello-di-minaccia.md). Rischi e verifiche aperte: [registro dei rischi del server](../rischi-server.md).

## Contesto

Il server permette di consultare e annotare l'archivio dai dispositivi autorizzati. Ha un solo utente, il proprietario, per il quale 15 euro al mese sono già molto. Vede solo blocchi e riferimenti cifrati (0001, 0002).

## Alternative

Prezzi indicativi al mese, raccolti il 2026-12-25 e in parte da siti terzi.

| Alternativa | Costo | Perché no |
|---|---|---|
| Macchina virtuale e storage OVHcloud, in UE, con FastAPI e SQLite | 5-6 euro | costa di più e va aggiornata |
| Macchina virtuale e storage Hetzner, in UE | circa 15 euro | al limite di spesa |
| Macchina virtuale statunitense con 4 GB | 20-24 dollari | oltre il limite |
| FastAPI, PostgreSQL, storage S3 e Docker Compose (proposta della specifica) | come una macchina virtuale | servizi da mantenere per un solo utente |

## Scelta

| Parte | Servizio |
|---|---|
| Codice del server | Cloudflare Workers, in JavaScript |
| Puntatore e revisione attesa, dispositivi, sessioni, scadenze e revoche | Cloudflare D1, giurisdizione `eu` |
| Blocchi e manifesti cifrati | Cloudflare R2, classe Standard, giurisdizione `eu` |

- La giurisdizione si imposta alla creazione di database e bucket e non si cambia.
- **Residenza:** blocchi, manifesti e database conservati in UE. L'elaborazione può avvenire anche fuori UE, ma solo su blocchi cifrati e metadati. Vincolare l'esecuzione all'UE richiede un add-on Enterprise.
- **Log:** la giurisdizione `eu` non copre i log tecnici del fornitore, che possono contenere indirizzo IP e URL ed essere conservati fuori UE. In SG-33 i log persistenti di Workers si disattivano.
- La revisione attesa si verifica in D1 nella stessa scrittura che sposta il puntatore.
- **Backup indipendente:** su un disco cifrato del proprietario, con cadenza mensile. L'app avvisa dopo un mese senza backup valido. Si conservano 12 copie mensili.
- SG-32 non crea account e non spende: si attivano con SG-33.

### Cifratura post-quantum

| Parte | Stato |
|---|---|
| Dati e chiavi (0002) | solo cifratura simmetrica a 256 bit (AES-GCM, HKDF, HMAC): adeguata, per quanto noto oggi. Il formato non cambia |
| Codice dei report condivisi | almeno 128 bit: adeguato |
| Collegamento al server | Cloudflare offre lo scambio di chiavi ibrido X25519MLKEM768 su TLS 1.3, attivo se il browser lo supporta |
| Passkey | firme non post-quantum. Falsificarle richiede il computer quantistico al momento dell'accesso: non dà i dati in chiaro, ma può alterare o cancellare la copia remota. Da rivedere in SG-33 |

Nessuna libreria e nessun codice in più.

## Motivazione

Nessuna macchina da mantenere e un costo basso. Stima del solo spazio in R2, senza compressione, per 1.825 notti di 8 ore: circa 16 GB per flusso PAP ed ECG, circa 105 GB in più con un EMG a 1 kHz ogni notte, cioè intorno a 2 dollari al mese. La cifratura nel client non dipende dal fornitore.

## Conseguenze

- Il server si scrive per Cloudflare: cambiare fornitore richiede di riscriverlo. I blocchi si copiano senza conversioni.
- Il fornitore è una società statunitense: può essere obbligato a consegnare metadati e blocchi cifrati, anche se conservati in UE.
- Se Cloudflare serve anche il client web, potrebbe alterarlo e leggere i dati sbloccati (limite di 0002). La distribuzione verificabile resta da approvare prima di usare dati reali.
- Una modifica fatta dal telefono può restare anche un mese solo sul server, se il Mac non la scarica sul disco.
- Spariscono FastAPI, PostgreSQL e Docker per il server. Il server locale Python non cambia.
- Restano da decidere in SG-33: verifica delle passkey ed eventuali dipendenze, strumento di distribuzione, nome di dominio (fissato prima di registrare la prima passkey).

## Test

- Gli stessi test del contratto di 0001 girano sul server, con dati sintetici.
- Due scritture dalla stessa revisione: la seconda riceve un conflitto.
- Database e bucket risultano in giurisdizione `eu`.
- Nel traffico, nei log e nei dati salvati non compaiono date, nomi o testi della sorgente sintetica (SG-34).
- Un ripristino dal disco ricostruisce l'archivio senza accedere a Cloudflare.

## Ritorno

Prima di SG-33 si sostituisce l'ADR. Dopo, si copia l'archivio su un'altra destinazione (SG-36) o si ripristina dal disco, poi si cancellano database e bucket.
