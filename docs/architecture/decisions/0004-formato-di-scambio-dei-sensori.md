# 0004. Formato di scambio dei sensori

**Stato:** approvata
**Sostituisce:** nessuna

Operazioni e regole sul tempo: [specifica](../../superpowers/specs/2026-12-22-sleep-guardian-2.md). Domande aperte che questo ADR chiude: issue #70.

## Contesto

Chi costruisce un sensore deve sapere cosa scrivere e poterlo controllare. Esiste già un logger su microcontrollore, con un CSV che conta il tempo dall'accensione.

## Alternative

- Solo il formato con manifest: il logger richiederebbe una conversione a ogni notte.
- Solo il CSV del logger: un altro produttore non avrebbe un contratto.
- Binario subito: serve per frequenze alte, aggiunto con SG-24.

## Scelta

Tre ingressi, tutti letti dall'app: il formato con manifest, il CSV del logger e il CSV semplice. Testo UTF-8, virgola come separatore, punto decimale, intestazione, righe che iniziano con `#` come commenti. Un campo tra virgolette perde le virgolette; una virgola al suo interno rende la riga illeggibile.

### Formato con manifest

Cartella o ZIP senza sottocartelle. `manifest.json`:

```json
{"format":"sleep-guardian-sensor","version":1,"id":"emg-2026-01-10-a",
 "source":{"name":"Logger EMG","version":"1.0"},
 "time_zone":"Europe/Rome","applied_shift_ns":"0",
 "channels":[{"id":"masseter","name":"EMG massetere","unit":"mV","kind":"series","rate_hz":100,
   "valid_range":[0,3100],"files":[{"path":"masseter.csv","sha256":"...","rows":2880000}]}],
 "events":{"path":"events.csv","sha256":"...","rows":2}}
```

| Campo | Regola |
|---|---|
| `format`, `version` | Obbligatori. Una versione sconosciuta fa rifiutare tutto |
| `id` | Stabile per la registrazione: lettere, cifre, `.`, `_`, `-`, al massimo 100. Reimportando lo stesso `id` la registrazione si aggiorna |
| `time_zone` | Fuso IANA dell'orologio PAP |
| `applied_shift_ns` | Scarto già sommato ai tempi, come stringa. Si mostra e non si somma |
| `channels` | Almeno uno, con `id` diversi. `rate_hz` e `valid_range` facoltativi |
| `files` | I tratti del canale in ordine di tempo, con impronta SHA-256 dei byte e numero di righe di dati |
| `events` | Facoltativo |

- **Serie** (`kind:"series"`): colonne `timestamp_unix_ns,value` e `quality` facoltativa (0 o 1). Il tempo è un intero in nanosecondi, letto senza passare da numeri a virgola mobile, e non torna indietro. Un valore vuoto è un'assenza, mai zero.
- **Canale regolare** (`kind:"regular"`): campioni binari little-endian, già nell'unità del canale, senza fattori di conversione.
  - Per canale: `unit`; `dtype` tra `int16`, `uint16`, `int32`, `float32` e `float64`; `rate` come frazione `{"num":1000,"den":1}` di interi positivi, in campioni al secondo; `valid_range` facoltativo.
  - Per tratto: `path`, `sha256`, `start_unix_ns` come stringa, `count`. Il file è lungo `count` per la dimensione del tipo.
  - I tratti sono in ordine di tempo: uno che inizia prima dell'ultimo campione del precedente fa rifiutare il canale.
  - Nei tipi float NaN e infinito sono assenze, mai zero. Non c'è una qualità per campione.
  - Tra due campioni, anche di tratti diversi, c'è una pausa solo oltre la soglia delle regole comuni: un confine tra file contigui non lo è.
- **Eventi:** colonne `start_unix_ns,type` e, facoltative, `end_unix_ns,value,quality,segment`. Intervalli semiaperti.

Controllo del produttore: `python3 tools/validate_sensor.py <cartella|zip>`.

### CSV del logger

```
# EMG massetere - logger notturno
# frequenza_hz,100
# minimo_valido,mV,0
# massimo_valido,mV,3100
campione,tempo_ms,mV
0,6000,1380
# evento,ora_mac,1000,1766268000000
1,6010,1382
```

- `campione` numera i campioni, `tempo_ms` conta dall'accensione. Ogni colonna successiva è un canale.
- `# evento,tipo,campione,valore` con `marcatore`, `ora_mac`, `wifi_spento`, `persi`. Si collega con l'indice `campione`, mai con la posizione della riga.
- `ora_mac` è l'ora Unix in millisecondi di quel campione. Se il campione manca si usa il successivo che, con la frequenza dichiarata, prende l'ora di `ora_mac` più il tempo dei campioni mancanti: il logger continua a numerare anche quelli persi. Senza frequenza il successivo prende quell'ora e un avviso dice che l'inizio può risultare anticipato. Con più `ora_mac` vale la prima e si mostra di quanto si discosta l'ultima. Senza, l'ora di inizio si scrive a mano e la registrazione resta segnata.
- `minimo_valido` e `massimo_valido` sono facoltativi.

### CSV semplice

Una colonna di tempo, una o più di valori, `quality` facoltativa. Il tempo è Unix (ns, ms o s) oppure relativo (ms o s) con ora di inizio scritta a mano. Colonne, unità e frequenza si scelgono nell'anteprima.

### Regole comuni

- Un campione che raggiunge un limite dichiarato è di qualità insufficiente: si conserva e si vede, non entra in minimo, massimo, media e scala.
- La linea si interrompe con un evento `persi`, un salto di `campione`, una riga scartata o un intervallo oltre il periodo più il maggiore tra 5 ms e mezzo periodo. Senza frequenza dichiarata si disegnano solo punti.
- Una registrazione si collega a una notte; senza sovrapposizione non si salva. Al cambio d'ora si chiede come si è comportato l'orologio del ventilatore; un'ora ripetuta su quell'orologio la fa rifiutare.
- Uno scarto scritto a mano si somma in lettura: i tempi del file restano quelli.
- Al massimo 128 MB di file per registrazione.

## Motivazione

Il logger funziona com'è, e chi arriva dopo ha un contratto controllabile. L'indice del campione non dipende dal momento in cui il microcontrollore scrive la riga.

## Conseguenze

- Le registrazioni portano l'archivio al formato 7, lo scarto a mano al formato 8, i canali regolari al formato 9.
- L'originale di un canale regolare si conserva a blocchi compressi da 65.536 campioni, con un riassunto ogni 128 per la vista larga.
- Gli originali si conservano compressi senza perdita; i campioni indicizzati si possono rigenerare da quelli.

## Test

- Validatore e lettore danno lo stesso esito sugli stessi casi.
- Evento scritto prima dei suoi campioni, `ora_mac` su un campione assente, file troncato a metà riga.

## Ritorno

Un formato diverso usa `version` 2 e il lettore della 1 resta.
