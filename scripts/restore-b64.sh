#!/usr/bin/env bash
set -euo pipefail
# Gabungkan potongan .b64.partNN dulu, lalu decode semua .b64
find . -name '*.b64.part00' -print0 | while IFS= read -r -d '' first; do
  base="${first%.part00}"; cat "$base".part* > "$base"; rm "$base".part*
done
find . -name '*.b64' -print0 | while IFS= read -r -d '' f; do base64 --decode < "$f" > "${f%.b64}"; done
