#!/bin/bash
# SPDX-License-Identifier: GPL-3.0-or-later
# Costruisce l'immagine, la avvia e controlla che un dato sintetico resti dopo il riavvio del contenitore.
set -euo pipefail
cd "$(dirname "$0")/.."
name="sg-check-$$"
trap 'docker rm -f "$name" >/dev/null 2>&1; docker volume rm "$name" >/dev/null 2>&1' EXIT
url=http://localhost:8766
api() { curl -sSf -H 'X-Sleep-Guardian: 1' "$@"; }
start() {
  docker run -d --name "$name" --init --read-only --tmpfs /tmp --cap-drop ALL --security-opt no-new-privileges=true \
    -v "$name:/data" -p 127.0.0.1:8766:8766 sleep-guardian >/dev/null
  for _ in {1..50}; do api "$url/api/status" >/dev/null 2>&1 && return; sleep 0.2; done
  docker logs "$name"; return 1
}

docker build -q -t sleep-guardian . >/dev/null
start
api "$url/api/status" | grep -q '"docker": true'
api "$url/app/" | grep -q '<title>Sleep Guardian</title>'
operation=$(api -X POST -d '{"expected":0,"size":4}' "$url/api/import" | sed 's/.*"operation": *"\([0-9a-f]*\)".*/\1/')
sha=$(printf prova | { command -v sha256sum >/dev/null && sha256sum || shasum -a 256; } | cut -d' ' -f1)
api -X PUT --data-binary prova "$url/api/import/$operation/source?path=A&name=a&sha256=$sha&reader=prova&imported=1" >/dev/null
api -X POST -d '{"expected":0,"device":"PAP","serial":"","imported":1,"sources":[{"path":"A","keys":["2026-12-20"]}],"nights":[{"key":"2026-12-20"}]}' \
  "$url/api/import/$operation/commit" >/dev/null
docker rm -f "$name" >/dev/null
start
api "$url/api/catalog" | grep -q '"key":"2026-12-20"'
echo 'Immagine Docker: avvio e conservazione dei dati verificati.'
