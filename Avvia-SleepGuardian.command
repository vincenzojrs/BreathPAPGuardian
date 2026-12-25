#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Doppio clic dal Finder: avvia Sleep Guardian sul Mac e apre il browser.
cd "$(dirname "$0")" || exit 1
(sleep 1; open 'http://localhost:8766/app/') &
opener=$!
python3 local/server.py
result=$?
if [[ $result -ne 0 ]]; then
  kill "$opener" 2>/dev/null
  read -r -p 'Avvio non riuscito, vedi il messaggio sopra. Premi Invio per chiudere.'
fi
exit "$result"
