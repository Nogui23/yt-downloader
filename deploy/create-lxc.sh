#!/usr/bin/env bash
# Crea en Proxmox un contenedor Debian 13 sin privilegios e instala dentro Descargador.
# Se ejecuta en el host, como root. Nunca toca un contenedor o una máquina que ya exista.
set -euo pipefail

SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
USER_ID=1500 # El de install.sh. Fuera del contenedor es 100000 + 1500.

ID='' NAME=descargador STORAGE='' TEMPLATE_STORAGE='' DISK=40 RAM=4096 SWAP=512 CPU=4
BRIDGE=vmbr0 VLAN='' IP=dhcp GATEWAY='' DNS='' PORT=8080 KEEP=15 MEDIA='' YES=''

usage() {
    cat <<'T'
Uso: create-lxc.sh [opciones]

  --id N               ID del contenedor (por defecto, el siguiente libre)
  --name NOMBRE        Nombre en la red (descargador)
  --storage NOMBRE     Almacenamiento del disco (por defecto, el que tenga más sitio)
  --template-storage N Almacenamiento de la plantilla de Debian
  --disk GB            Disco (40)
  --ram MB             Memoria (4096)
  --cpu N              Núcleos (4)
  --bridge NOMBRE      Red (vmbr0)
  --vlan N             Etiqueta VLAN
  --ip IP/MÁSCARA      IP fija, por ejemplo 192.168.1.50/24 (por defecto, DHCP)
  --gw IP              Puerta de enlace, si la IP es fija
  --dns IP             Servidor DNS (por defecto, el del host)
  --port N             Puerto de la web (8080)
  --keep MIN           Minutos que dura cada descarga (15)
  --media RUTA         Carpeta del host, por ejemplo un NAS ya montado, para las descargas
  --yes                No pide confirmación
  -h, --help           Muestra esta ayuda
T
}

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }
number() { [[ $2 =~ ^[0-9]{1,7}$ ]] && ((10#$2 >= $3 && 10#$2 <= $4)) || die "$1 debe ser un número entre $3 y $4."; }

while (($#)); do
    case $1 in
        -h | --help) usage; exit 0 ;;
        --yes) YES=1; shift; continue ;;
        --id | --name | --storage | --template-storage | --disk | --ram | --cpu | --bridge | --vlan | --ip | --gw | --dns | --port | --keep | --media)
            (($# >= 2)) && [[ -n $2 ]] || die "Falta el valor de $1." ;;
        *) usage >&2; die "Opción desconocida: $1" ;;
    esac
    case $1 in
        --id) ID=$2 ;;
        --name) NAME=$2 ;;
        --storage) STORAGE=$2 ;;
        --template-storage) TEMPLATE_STORAGE=$2 ;;
        --disk) DISK=$2 ;;
        --ram) RAM=$2 ;;
        --cpu) CPU=$2 ;;
        --bridge) BRIDGE=$2 ;;
        --vlan) VLAN=$2 ;;
        --ip) IP=$2 ;;
        --gw) GATEWAY=$2 ;;
        --dns) DNS=$2 ;;
        --port) PORT=$2 ;;
        --keep) KEEP=$2 ;;
        --media) MEDIA=$2 ;;
    esac
    shift 2
done

((EUID == 0)) || die "Ejecútalo como root."
for tool in pct pvesm pveam pvesh; do
    command -v "$tool" >/dev/null || die "No encuentro $tool. Este script se ejecuta en el host Proxmox, no dentro de un contenedor."
done
[[ -f $SRC/VERSION && -f $SRC/frontend/dist/index.html ]] || die "Falta código en $SRC. Usa el paquete que genera deploy/package.py."

# --- Comprobaciones, antes de tocar nada -----------------------------------------------------

number --disk "$DISK" 8 100000
number --ram "$RAM" 1024 4000000
number --cpu "$CPU" 1 512
number --port "$PORT" 1 65535
number --keep "$KEEP" 1 999999
[[ -z $VLAN ]] || number --vlan "$VLAN" 1 4094
[[ $NAME =~ ^[A-Za-z0-9]([A-Za-z0-9-]{0,61}[A-Za-z0-9])?$ ]] || die "Nombre no válido: $NAME"
[[ $BRIDGE =~ ^[A-Za-z0-9_.-]+$ && -d /sys/class/net/$BRIDGE ]] || die "No existe la red $BRIDGE en este host."

ipv4='([0-9]{1,3}\.){3}[0-9]{1,3}'
if [[ $IP == dhcp ]]; then
    [[ -z $GATEWAY ]] || die "--gw solo se usa con una IP fija."
else
    [[ $IP =~ ^$ipv4/[0-9]{1,2}$ ]] || die "La IP debe llevar máscara, por ejemplo 192.168.1.50/24."
    [[ $GATEWAY =~ ^$ipv4$ ]] || die "Con una IP fija hace falta la puerta de enlace: --gw 192.168.1.1"
fi
[[ -z $DNS || $DNS =~ ^$ipv4$ ]] || die "DNS no válido: $DNS"

if [[ -z $ID ]]; then
    ID=$(pvesh get /cluster/nextid | tr -d '"[:space:]')
fi
number --id "$ID" 100 9999999
# nextid falla si el ID está cogido en cualquier nodo del clúster, sea contenedor o máquina virtual.
pvesh get /cluster/nextid --vmid "$ID" >/dev/null 2>&1 || die "El ID $ID ya está en uso. No se ha tocado nada."

# Almacenamientos activos que admiten un contenido, con sus kB libres: el que más tiene, primero.
storages() { pvesm status --content "$1" --enabled 1 | awk 'NR > 1 && $3 == "active" { print $1, $6 }' | sort -k2,2nr; }
choose() { # contenido, elegido por el usuario (o vacío), para qué
    local list
    list=$(storages "$1")
    [[ -n $list ]] || die "Ningún almacenamiento activo admite $3."
    if [[ -n $2 ]]; then
        awk -v name="$2" '$1 == name { print; found = 1 } END { exit !found }' <<<"$list" || die "El almacenamiento $2 no existe o no admite $3."
    else
        head -1 <<<"$list"
    fi
}
chosen=$(choose rootdir "$STORAGE" "contenedores")
read -r STORAGE free <<<"$chosen"
((free / 1024 / 1024 >= DISK)) || die "En $STORAGE quedan $((free / 1024 / 1024)) GB y el disco pide $DISK. Usa --disk o --storage."
chosen=$(choose vztmpl "$TEMPLATE_STORAGE" "plantillas")
read -r TEMPLATE_STORAGE _ <<<"$chosen"

if [[ -n $MEDIA ]]; then
    [[ $MEDIA == /* && $MEDIA != *[[:space:],=\"\'\\]* ]] || die "La ruta de --media debe ser absoluta y sin espacios, comas ni comillas."
    MEDIA=$(realpath -e "$MEDIA" 2>/dev/null) || die "No existe la carpeta de --media en este host."
    [[ -d $MEDIA && $MEDIA != / ]] || die "--media debe ser una carpeta."
fi

# --- Resumen ---------------------------------------------------------------------------------

network=$IP
[[ $IP == dhcp ]] && network='automática (DHCP)' || network="$IP, puerta de enlace $GATEWAY"
say "Se va a crear este contenedor"
cat <<T
  ID            $ID
  Nombre        $NAME
  Sistema       Debian 13, sin privilegios
  Disco         $DISK GB en $STORAGE
  Memoria       $RAM MB
  Núcleos       $CPU
  Red           $BRIDGE${VLAN:+, VLAN $VLAN}
  IP            $network
  Web           puerto $PORT
  Descargas     ${MEDIA:-en el disco del contenedor}, se borran a los $KEEP minutos
  Versión       $(<"$SRC/VERSION")
T
if [[ -z $YES ]]; then
    [[ -t 0 ]] || die "Sin terminal no puedo pedir confirmación. Añade --yes."
    read -rp $'\n¿Lo creo? [s/N] ' answer
    [[ $answer =~ ^[sS]([iIíÍ])?$ ]] || { echo "No se ha creado nada."; exit 0; }
fi

# --- Creación --------------------------------------------------------------------------------

say "Plantilla de Debian 13"
find_template() { grep -o 'debian-13-standard_[^ /]*_amd64\.tar\.[a-z]*' | sort -V | tail -1 || true; }
template=$(pveam list "$TEMPLATE_STORAGE" | find_template)
if [[ -z $template ]]; then
    pveam update >/dev/null
    template=$(pveam available --section system | find_template)
    [[ -n $template ]] || die "Proxmox no ofrece la plantilla de Debian 13. Actualiza el host."
    pveam download "$TEMPLATE_STORAGE" "$template"
fi
echo "$template"

net="name=eth0,bridge=$BRIDGE,ip=$IP,type=veth"
[[ $IP == dhcp ]] || net+=",gw=$GATEWAY"
[[ -z $VLAN ]] || net+=",tag=$VLAN"
options=(
    --hostname "$NAME" --ostype debian --unprivileged 1 --features nesting=1 --onboot 1
    --cores "$CPU" --memory "$RAM" --swap "$SWAP" --rootfs "$STORAGE:$DISK" --net0 "$net" --timezone host
    --description "Descargador de vídeos. Web en el puerto $PORT."
)
[[ -z $DNS ]] || options+=(--nameserver "$DNS")
install_options=(--port "$PORT" --keep "$KEEP")
if [[ -n $MEDIA ]]; then
    options+=(--mp0 "$MEDIA,mp=/srv/descargas")
    install_options+=(--media /srv/descargas)
fi

say "Creo el contenedor $ID"
pct create "$ID" "$TEMPLATE_STORAGE:vztmpl/$template" "${options[@]}"

help_after_failure() {
    local code=$?
    ((code)) || return 0
    cat >&2 <<T

El contenedor $ID está creado, pero la instalación no ha terminado. No lo he borrado.
  Reintentar:  bash $SRC/deploy/push.sh $ID install.sh ${install_options[*]}
  Entrar:      pct enter $ID
  Borrarlo:    pct stop $ID; pct destroy $ID
T
}
trap help_after_failure EXIT

pct start "$ID"
echo "Espero a que tenga red…"
online=
for _ in {1..60}; do
    if pct exec "$ID" -- getent ahosts deb.debian.org >/dev/null 2>&1; then online=1; break; fi
    sleep 1
done
[[ -n $online ]] || die "El contenedor no tiene conexión o no resuelve nombres. Revisa la red, la IP y el DNS."

if [[ -n $MEDIA ]] && ! pct exec "$ID" -- setpriv --reuid "$USER_ID" --regid "$USER_ID" --clear-groups test -w /srv/descargas; then
    cat >&2 <<T

El contenedor no puede escribir en $MEDIA.
Dentro usa el UID y GID $USER_ID, que en este host son $((100000 + USER_ID)). Si la carpeta es solo para esto:
  chown $((100000 + USER_ID)):$((100000 + USER_ID)) $MEDIA
Si está en un NAS, mira «Guardar en un NAS» en el README.
T
    exit 1
fi

bash "$SRC/deploy/push.sh" "$ID" install.sh "${install_options[@]}"
trap - EXIT

say "Contenedor $ID preparado"
echo "Para entrar:     pct enter $ID"
echo "Para actualizar: ./deploy/update.sh --ct $ID, desde el paquete nuevo"
