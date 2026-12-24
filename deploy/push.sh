#!/usr/bin/env bash
# Uso interno, en el host Proxmox: copia este paquete a un contenedor y ejecuta allí uno de sus scripts.
#   push.sh ID script.sh [opciones]
set -euo pipefail
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
ct=$1 script=$2
shift 2

bundle=$(mktemp)
trap 'rm -f "$bundle"' EXIT
tar -C "$SRC" -czf "$bundle" VERSION backend deploy frontend/dist
pct push "$ct" "$bundle" /root/descargador.tar.gz
pct exec "$ct" -- sh -c 'rm -rf /root/descargador && mkdir /root/descargador && tar -C /root/descargador -xzf /root/descargador.tar.gz && rm /root/descargador.tar.gz'
pct exec "$ct" -- bash "/root/descargador/deploy/$script" "$@"
