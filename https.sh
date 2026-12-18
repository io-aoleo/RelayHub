#!/usr/bin/env bash
# Render a reverse-proxy example without modifying a running server or requesting certificates.
set -euo pipefail
cd "$(dirname "$0")"
domain=${1:?Usage: bash https.sh relay.example.com}
[[ "$domain" =~ ^([a-zA-Z0-9]([a-zA-Z0-9-]*[a-zA-Z0-9])?\.)+[a-zA-Z]{2,}$ ]] || {
  echo "Provide a DNS hostname without protocol or port" >&2
  exit 1
}
sed "s/__DOMAIN__/$domain/g" http.conf https.conf
