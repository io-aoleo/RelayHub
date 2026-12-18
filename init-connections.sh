#!/bin/bash
set -euo pipefail
cd /opt/relayhub
install -d -m 0750 -o root -g 10001 secure/connections
key=secure/connections/key
if ! test -e "$key"; then (umask 077; set -C; openssl rand 32 > "$key"); fi
test "$(wc -c < "$key")" = 32
chown root:10001 "$key"
chmod 0440 "$key"
