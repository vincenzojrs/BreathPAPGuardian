#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Doppio clic dal Finder: avvia Sleep Guardian in Docker.
# L'archivio sta nel volume sleep-guardian-data, distinto da quello del Mac: eliminando il volume si perde.
cd "$(dirname "$0")" || exit 1
stop() { read -r -p "$1 Premi Invio per chiudere."; exit 1; }
docker info >/dev/null 2>&1 || stop 'Apri Docker Desktop, attendi che sia pronto e riprova.'
# La copia di lavoro è in chiaro (ADR 0002). Nel contenitore FileVault non si vede: si controlla qui.
[[ "$(fdesetup status)" == 'FileVault is On'* ]] || stop 'FileVault risulta spento: attivalo e riprova.'
docker build -t sleep-guardian . || stop 'Costruzione dell'\''immagine non riuscita.'
(sleep 2; open 'http://localhost:8766/app/') &
opener=$!
docker run --rm --init -it --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges=true \
  -v sleep-guardian-data:/data -p 127.0.0.1:8766:8766 sleep-guardian
result=$?
# 130: chiuso con Ctrl+C.
if [[ $result -ne 0 && $result -ne 130 ]]; then
  kill "$opener" 2>/dev/null
  stop 'Avvio non riuscito, vedi il messaggio sopra.'
fi
