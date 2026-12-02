#!/usr/bin/env bash
# Hace commit de los datos regenerados (si cambiaron) y los sube. Cloudflare Pages
# redespliega automáticamente con cada push a main.
set -euo pipefail
label="$1"
git config user.name "github-actions[bot]"
git config user.email "41898282+github-actions[bot]@users.noreply.github.com"
git add app/public/data pipeline/state
if git diff --cached --quiet; then
  echo "Sin cambios en los datos de ${label}"
  exit 0
fi
git commit -m "data: actualiza ${label} ($(date -u +%F))"
for i in 1 2 3; do
  if git pull --rebase && git push; then exit 0; fi
  sleep $((i * 5))
done
exit 1
