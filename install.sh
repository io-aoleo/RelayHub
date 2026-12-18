#!/bin/bash
# Install from the unpacked release at /opt/relayhub on a Linux x86_64 host.
set -euo pipefail
cd /opt/relayhub
test -f dist/index.html
test -f relayhub-runner.service
test "$(id -u)" = 0
docker compose version >/dev/null
if ! docker image inspect postgres:18.4 >/dev/null 2>&1; then docker pull postgres:18.4; fi
# 仅首次安装生成数据库口令，已有配置和持久卷必须沿用原口令。
if ! test -e .env; then
  (umask 077; printf 'DB_SECRET=%s\n' "$(openssl rand -hex 32)" >.env)
fi
chmod 600 .env
install -d -m 0750 -o root -g 10001 secure/aliyun-dns
install -d -m 0750 -o 10001 -g 10001 store
install -d -m 0755 ipc
bash init-connections.sh
bash runtime.sh
docker image inspect relayhub-python:24.24.0 >/dev/null 2>&1 || docker build -t relayhub-python:24.24.0 -f Pythonfile .
docker compose build app
install -m 644 relayhub-runner.service /etc/systemd/system/
systemctl daemon-reload
systemctl enable relayhub-runner
systemctl restart relayhub-runner
docker compose up -d
install -m 644 relayhub-backup.service relayhub-backup.timer /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now relayhub-backup.timer
for i in $(seq 1 45); do if curl --max-time 3 -fsS http://127.0.0.1:18493/healthz 2>/dev/null; then echo " RelayHub ready";exit 0; fi; sleep 2; done
docker compose logs --tail=20 app
exit 1
