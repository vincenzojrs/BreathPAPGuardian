# Sleep Guardian

Riscrittura di BreathPAPGuardian, in corso: `main` contiene solo una prima pagina di prova, non ancora un'applicazione da usare. Vedi il [piano della 2.0](docs/superpowers/plans/2026-12-22-sleep-guardian-2.md).

## Quale versione usare

La v1 portatile, fino al rilascio della 2.0: ramo [`legacy/portable`](https://github.com/vincenzojrs/SleepGuardian/tree/legacy/portable), con le sue istruzioni nel README. La [release della v1](https://github.com/vincenzojrs/SleepGuardian/releases/tag/v1-portable) spiega le differenze con la versione browser.

## Sviluppo

Serve Node 22. Test, dalla radice:

```sh
node --test tests/*.test.js
node tools/check-v1.js
npm ci && npx playwright install chromium
node --test tests/browser/*.test.js
```

Il secondo comando confronta il motore nuovo con la v1 sugli stessi dati sintetici e, se divergono, indica caso e grandezza. Gira anche in CI. Legge la v1 dal commit fissato in `tools/v1.js`, che deve essere nella cronologia locale. Gli ultimi due provano l'archivio e la pagina in Chromium.

## Pagina di prova

Importa la scheda SD ResMed nel browser e mostra le notti. Alla riapertura legge solo il catalogo. Per ora si importa una sola volta: l'aggiunta di notti arriverà dopo, e per ricominciare si cancellano i dati del sito dal browser. Si avvia dalla radice:

```sh
python3 -m http.server 8766 --bind 127.0.0.1
```

Poi apri `http://localhost:8766/app/`. I dati restano nel browser, non cifrati: usa dati sintetici finché la 2.0 non è rilasciata. È un avvio provvisorio, il server locale arriva con SG-13.

Dati sintetici di carico e misure sulla v1 (solo in locale, con `npm ci`): vedi il [rapporto](docs/benchmarks/2026-12-v1.md).

`archive/` contiene l'archivio nel browser (IndexedDB), `app/` la pagina. `engine/` contiene il motore dati, in moduli ES: per ora i lettori ResMed, Philips (DreamStation 1 e 2) e PolarPAP (cartella o ZIP), la costruzione delle notti, il calcolo Glasgow, le statistiche, le medie mobili e i riepiloghi per notte.

Nella repository entrano solo dati sintetici. L'esplorazione dei dati non è una diagnosi.

## Licenza

GNU GPL versione 3 o successiva ([LICENSE](LICENSE)). Le parti portate dalla v1 conservano le loro licenze, comprese quelle solo GPL-3.0: vedi [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
