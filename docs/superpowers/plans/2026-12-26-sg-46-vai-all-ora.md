# SG-46 - Vai all'ora

> **Per gli agenti:** eseguire con `executing-plans` o `subagent-driven-development`, secondo la scelta del proprietario. I passi usano caselle `- [ ]`.

## In parole semplici

Nella barra della notte compare un campo in cui scrivi un orario. Premi "Vai" o Invio e tutti i grafici si spostano lì. Oggi ci si arriva solo con zoom, frecce o un evento vicino.

**Obiettivo:** raggiungere un orario della notte scrivendolo, come nella v1.

**Come:** un modulo in `app/index.html` che chiama `go()` di `app/night.js`, la funzione che già sposta la vista. Nessuna dipendenza nuova; motore, archivio e server restano invariati.

**Riferimenti:** issue #78, punto 2 (scelta 2A). [Specifica](../specs/2026-12-22-sleep-guardian-2.md). Prerequisito: SG-16, già su `main`. Da fare prima di SG-31.

## Scelte da approvare con questo piano

| # | In parole semplici | Proposta |
|---|---|---|
| 1 | Quanto si vede attorno all'ora | L'ora va al centro e la durata scelta resta quella. Se stai guardando la notte intera, la vista si stringe a 10 minuti: nella v1 in quel caso non succedeva nulla |
| 2 | Orario fuori dalla notte | La vista non si muove e compare "L'orario non rientra in questa notte: va dalle 22:00:00 alle 01:30:00." |
| 3 | Orario in una pausa della registrazione | Ci si va lo stesso, e i grafici dicono che lì non ci sono dati |
| 4 | Numero del ticket | SG-46, il primo libero. La riga si aggiunge alla roadmap in questa PR, con SG-31 che dipende da SG-46 |

## Vincoli

- Orari sull'orologio dell'apparecchio, senza conversioni di fuso, come `clock()`.
- Testi in italiano, senza emoji. Solo dati sintetici. Nessuna direzione grafica nuova.
- Il merge spetta al proprietario.

## Casi da non sbagliare

1. **Dopo mezzanotte:** in una notte dalle 22:00 all'01:30, "00:30" è il giorno dopo.
2. **Primo e ultimo istante:** la vista si ferma al bordo e non esce dalla notte.
3. **Secondi omessi:** il campo può dare `23:23` oppure `23:23:20`.
4. **Annulla zoom:** riporta alla vista di prima del salto.
5. **Tasti nel campo:** le frecce cambiano l'orario e non spostano i grafici. Esc torna alla notte intera, come dagli altri comandi.

## File

| File | Modifica |
|---|---|
| `app/index.html` | Nella `.bar` di `#night-body`, dopo "Avanti nel tempo": `<form id="goto">` con etichetta "Vai all'ora", `<input id="goto-time" type="time" step="1" required>`, pulsante "Vai" e `<span id="goto-note" role="status">` per il messaggio (dalla revisione: `#night-status` sta in cima alla pagina, spesso fuori dallo schermo) |
| `app/night.js` | Gestore `submit` di `#goto` |
| `tests/browser/night.test.js` | Due prove |
| `README.md`, roadmap, questo piano | Documenti |

## Passi

### 1. Il salto

- [x] Ramo `feat/sg-46-vai-all-ora` da `origin/main` aggiornato, con questo piano in `docs/superpowers/plans/`. Commit `docs: plan the go to time field (SG-46)`.
- [x] Scrivere le prove. La notte campione del 2026-12-20 va dalle 22:00:00 all'01:30:00. `jump` compila `#goto-time`, preme Invio e aspetta `settle`.

```js
both('"Vai all\'ora" porta i grafici sull\'orario scritto', async page => {
  await openNight(page, '2026-12-20');
  await jump(page, '23:23:20');
  assert.equal(await text(page, 'range'), '23:18:20 - 23:28:20');
  await page.locator('#undo-zoom').click();
  assert.equal(await text(page, 'range'), '22:00:00 - 01:30:00');
  await page.locator('#span').selectOption('120');
  await jump(page, '00:30');                                    // dopo mezzanotte, senza secondi
  assert.equal(await text(page, 'range'), '00:29:00 - 00:31:00');
  await jump(page, '22:00:00');
  assert.equal(await text(page, 'range'), '22:00:00 - 22:02:00');
  await jump(page, '01:30:00');
  assert.equal(await text(page, 'range'), '01:28:00 - 01:30:00');
});
test('un orario fuori dalla notte non sposta la vista e lo dice', ...);
// Da 2 minuti di vista, '12:00' e '01:30:01': range invariato e goto-note uguale a
// "L'orario non rientra in questa notte: va dalle 22:00:00 alle 01:30:00."
// Poi '23:00': range '22:59:00 - 23:01:00' e goto-note vuoto.
// '23:05' (nella pausa tra 23:00 e 23:15): range '23:04:00 - 23:06:00'.
// Con il fuoco nel campo, ArrowLeft lascia range invariato; Escape dà '22:00:00 - 01:30:00'.
```

- [x] `node --test --test-name-pattern="orari" tests/browser/night.test.js`: devono fallire perché `#goto-time` non esiste.
- [x] Implementare il gestore: `preventDefault`; ore, minuti e secondi sul giorno UTC di `night.origin`; se il risultato precede `night.origin` si aggiunge un giorno; oltre `night.end` scrive il messaggio in `#goto-note`, accanto al campo, ed esce. Durata: quella attuale, oppure 600.000 ms se la vista è la notte intera. Poi `go(time - durata / 2, durata)`.
- [x] Ripetere lo stesso comando: verde. Commit `feat: jump to a time of the night (SG-46)`.

### 2. Documenti e consegna

- [x] README: una frase nella parte sulla notte. Roadmap: riga 46 e dipendenza di SG-31. Commit `docs: describe the go to time field (SG-46)`.
- [x] Prova di sensibilità in locale: togliere il giorno in più, poi il controllo di fine notte. Le prove devono fallire.
- [x] Eseguire i comandi di `verify.yml` dalla radice, poi `verification-before-completion`.
- [ ] PR con schermata sintetica e `Refs #78`: la issue resta aperta per il punto 1. Revisore indipendente con `ponytail-review` sul commit finale, massimo tre cicli.

## Fuori perimetro

Punto 1 della #78 (cursore da tastiera e nomi dei grafici), segno sull'orario raggiunto, barra di scorrimento della v1.

## Ritorno

Revert della PR. Nessun dato salvato cambia.
