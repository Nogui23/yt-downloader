#!/usr/bin/env bash
# Actualiza Descargador conservando descargas, cola y ajustes. Si la versión nueva no arranca, vuelve a la anterior.
#
#   Dentro del contenedor o la máquina virtual:   ./deploy/update.sh
#   Desde el host Proxmox:                        ./deploy/update.sh --ct 120
set -euo pipefail
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
die() { printf '\n\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

((EUID == 0)) || die "Ejecútalo como root."

if [[ ${1:-} == --ct ]]; then
    [[ ${2:-} =~ ^[0-9]+$ ]] || die "Indica el ID del contenedor: --ct 120"
    command -v pct >/dev/null || die "--ct solo funciona en el host Proxmox."
    [[ $(pct status "$2") == *running* ]] || die "El contenedor $2 no está en marcha."
    pct exec "$2" -- test -L /opt/descargador/current || die "En el contenedor $2 no está instalado Descargador."
    exec bash "$SRC/deploy/push.sh" "$2" update.sh "${@:3}"
fi

if [[ ! -L /opt/descargador/current ]]; then
    die "Aquí no está instalado. Usa install.sh, o --ct ID si estás en el host Proxmox."
fi
echo "Versión actual: $(cat /opt/descargador/current/VERSION)"
echo "Versión nueva:  $(cat "$SRC/VERSION")"
exec bash "$SRC/deploy/install.sh" "$@"
