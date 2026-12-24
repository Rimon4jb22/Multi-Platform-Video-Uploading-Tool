#!/bin/sh
set -eu

support_root="${SMPMT_SUPPORT_ROOT:-/opt/smpmt/Support}"

mkdir -p \
    "$support_root/Data/media" \
    "$support_root/Data/keys" \
    "$support_root/Runtime" \
    "$support_root/Runtime/tmp" \
    "$support_root/Temp" \
    "$support_root/Logs/backend" \
    "$support_root/Backup"
chown -R 10001:10001 \
    "$support_root/Data/media" \
    "$support_root/Data/keys" \
    "$support_root/Runtime" \
    "$support_root/Temp" \
    "$support_root/Logs" \
    "$support_root/Backup"

python -m publisher_api.time_sync --startup-check --sync-host || true
gosu smpmt python manage.py migrate --noinput
echo "[MPVUT] Ready. Open http://localhost:1028 on this machine or http://<host-lan-ip>:1028 on your local network."
exec gosu smpmt /usr/bin/supervisord -n -c /etc/supervisor/conf.d/smpmt.conf
