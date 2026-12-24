#!/usr/bin/env bash
# Instala o actualiza Descargador en un Debian 13 (LXC o máquina virtual). Se puede repetir sin miedo.
set -euo pipefail

APP=/opt/descargador
DATA=/var/lib/descargador
ETC=/etc/descargador
ENV_FILE=$ETC/descargador.env
USER_NAME=descargador
USER_ID=1500
SERVICES=(descargador-web descargador-worker)
UNITS=/etc/systemd/system
GPU=/dev/dri/renderD128
SRC=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)

usage() {
    cat <<'T'
Uso: install.sh [opciones]

  --media RUTA     Carpeta de las descargas (por defecto /var/lib/descargador/media)
  --port N         Puerto de la web (por defecto 8080)
  --keep MIN       Minutos que dura cada descarga (por defecto 15)
  --hosts LISTA    Dominios propios para entrar, separados por comas
  -h, --help       Muestra esta ayuda

Lo que no indiques se queda como estuviera. Los ajustes se guardan en /etc/descargador/descargador.env.
T
}

say() { printf '\n\033[1m%s\033[0m\n' "$*"; }
die() { printf '\n\033[31mError: %s\033[0m\n' "$*" >&2; exit 1; }

declare -A WANTED=()
while (($#)); do
    case $1 in
        -h | --help) usage; exit 0 ;;
        --media | --port | --keep | --hosts) (($# >= 2)) || die "Falta el valor de $1." ;;
        *) usage >&2; die "Opción desconocida: $1" ;;
    esac
    case $1 in
        --media)
            [[ $2 == /* && $2 != / && $2 != *[[:space:]\"\'\\%\$]* ]] || die "La ruta de medios debe ser absoluta y sin espacios ni comillas."
            WANTED[DYT_MEDIA_DIR]=${2%/} ;;
        --port)
            [[ $2 =~ ^[0-9]{1,5}$ ]] && ((10#$2 >= 1 && 10#$2 <= 65535)) || die "Puerto no válido: $2"
            WANTED[DYT_PORT]=$((10#$2)) ;;
        --keep)
            [[ $2 =~ ^[0-9]{1,6}$ ]] && ((10#$2 >= 1)) || die "Los minutos deben ser un número a partir de 1."
            WANTED[DYT_KEEP_MINUTES]=$((10#$2)) ;;
        --hosts)
            [[ $2 =~ ^[A-Za-z0-9.,-]*$ ]] || die "Dominios no válidos: $2"
            WANTED[DYT_ALLOWED_HOSTS]=$2 ;;
    esac
    shift 2
done

((EUID == 0)) || die "Ejecútalo como root."
[[ -d /run/systemd/system ]] || die "Hace falta un sistema con systemd."
command -v apt-get >/dev/null || die "Solo funciona en Debian 13 y derivados."
[[ -f $SRC/backend/app/main.py && -f $SRC/VERSION ]] || die "Falta código en $SRC. Usa el paquete que genera deploy/package.py."
[[ -f $SRC/frontend/dist/index.html ]] || die "El paquete no trae la web compilada."

exec 9>/run/descargador-install.lock
flock -n 9 || die "Ya hay otra instalación en marcha."

VERSION=$(<"$SRC/VERSION")
[[ $VERSION =~ ^[A-Za-z0-9._-]+$ ]] || die "Versión no válida: $VERSION"
RELEASE=$APP/releases/$VERSION
PREVIOUS=$(readlink -f "$APP/current" 2>/dev/null || true)
[[ -d $PREVIOUS ]] || PREVIOUS=

say "Paquetes del sistema"
export DEBIAN_FRONTEND=noninteractive LC_ALL=C.UTF-8
missing=()
for package in python3 python3-venv ffmpeg ca-certificates; do
    [[ $(dpkg-query -W -f='${db:Status-Status}' "$package" 2>/dev/null) == installed ]] || missing+=("$package")
done
if ((${#missing[@]})); then
    apt-get update -q
    apt-get install -yq --no-install-recommends "${missing[@]}"
else
    echo "Ya están."
fi
if [[ -c $GPU ]]; then
    driver=
    case $(cat /sys/class/drm/renderD128/device/vendor 2>/dev/null) in
        0x8086) driver=intel-media-va-driver ;;
        0x1002) driver=mesa-va-drivers ;;
    esac
    # Sin gráfica se exporta con el procesador: que falle esto no impide instalar.
    if [[ -n $driver && $(dpkg-query -W -f='${db:Status-Status}' "$driver" 2>/dev/null) != installed ]]; then
        { apt-get update -q && apt-get install -yq --no-install-recommends "$driver"; } || echo "No se ha podido instalar $driver: se usará el procesador."
    fi
    echo "Hay una gráfica: se usará para exportar si responde."
fi
python3 -c 'import sys; sys.exit(sys.version_info < (3, 12))' || die "Hace falta Python 3.12 o posterior: usa Debian 13."

say "Usuario y carpetas"
if ! id "$USER_NAME" &>/dev/null; then
    # Un número fijo facilita dar permisos en un NAS. Si está ocupado, el sistema elige otro.
    ids=()
    if ! getent passwd "$USER_ID" >/dev/null && ! getent group "$USER_ID" >/dev/null; then
        groupadd --gid "$USER_ID" "$USER_NAME"
        ids=(--uid "$USER_ID" --gid "$USER_ID")
    else
        ids=(--system --user-group)
    fi
    useradd "${ids[@]}" --home-dir "$DATA" --no-create-home --shell /usr/sbin/nologin "$USER_NAME"
fi
install -d -m 755 "$APP" "$APP/releases"
install -d -m 750 -o "$USER_NAME" -g "$USER_NAME" "$DATA"
install -d -m 750 -o root -g "$USER_NAME" "$ETC"
echo "Usuario $(id "$USER_NAME")"

say "Configuración"
ENV_BACKUP=
if [[ -f $ENV_FILE ]]; then
    ENV_BACKUP=$(mktemp)
    cp -p "$ENV_FILE" "$ENV_BACKUP"
else
    cat >"$ENV_FILE" <<T
# Ajustes de Descargador. Para cambiarlos, vuelve a ejecutar install.sh con la opción
# correspondiente: así también se dan permisos a la carpeta de medios.
DYT_DATA_DIR=$DATA
DYT_MEDIA_DIR=$DATA/media
DYT_HOST=0.0.0.0
DYT_PORT=8080
DYT_KEEP_MINUTES=15
DYT_ALLOWED_HOSTS=
PYTHONDONTWRITEBYTECODE=1
T
fi
setting() { sed -n "s/^$1=//p" "$ENV_FILE" | tail -1; }
OLD_MEDIA=$(setting DYT_MEDIA_DIR)
for key in "${!WANTED[@]}"; do
    if grep -q "^$key=" "$ENV_FILE"; then
        sed -i "s|^$key=.*|$key=${WANTED[$key]}|" "$ENV_FILE"
    else
        echo "$key=${WANTED[$key]}" >>"$ENV_FILE"
    fi
done
chown root:"$USER_NAME" "$ENV_FILE"
chmod 640 "$ENV_FILE"
MEDIA=$(setting DYT_MEDIA_DIR)
PORT=$(setting DYT_PORT)
grep -v '^#' "$ENV_FILE"

answers() { # puerto: espera hasta 20 s a que la web responda
    local _
    for _ in {1..40}; do
        if python3 - "$1" 2>/dev/null <<'P'
import json, sys, urllib.request
json.load(urllib.request.urlopen(f"http://127.0.0.1:{sys.argv[1]}/api/system", timeout=3))
P
        then return 0; fi
        sleep 0.5
    done
    return 1
}

SWITCHED=
DB_BACKUP=
rollback() {
    local code=$?
    trap - EXIT
    ((code)) || return 0
    [[ -z $ENV_BACKUP ]] || mv "$ENV_BACKUP" "$ENV_FILE"
    if [[ -n $SWITCHED ]]; then
        journalctl -u descargador-web -u descargador-worker -n 30 --no-pager -o cat >&2 || true
        systemctl stop "${SERVICES[@]}" || true
        if [[ -n $PREVIOUS ]]; then
            printf '\nVuelvo a la versión anterior (%s).\n' "$(basename "$PREVIOUS")" >&2
            ln -sfn "$PREVIOUS" "$APP/current"
            [[ $PREVIOUS == "$RELEASE" ]] || rm -rf "$RELEASE"
            if [[ -n $DB_BACKUP ]]; then
                rm -f "$DATA/app.db-wal" "$DATA/app.db-shm"
                install -m 640 -o "$USER_NAME" -g "$USER_NAME" "$DB_BACKUP" "$DATA/app.db"
            fi
            write_units "$PREVIOUS" "$(setting DYT_MEDIA_DIR)"
            systemctl start "${SERVICES[@]}" || true
            if answers "$(setting DYT_PORT)"; then
                echo "La versión anterior vuelve a funcionar." >&2
            else
                echo "La versión anterior tampoco responde. Mira: journalctl -u descargador-web -n 50" >&2
            fi
        fi
    fi
    printf '\n\033[31mLa instalación no se ha completado.\033[0m\n' >&2
    exit "$code"
}

write_units() { # versión, carpeta de medios
    install -m 644 "$1"/deploy/systemd/descargador-*.{service,timer} "$UNITS/"
    local unit
    for unit in descargador-web descargador-worker descargador-ytdlp; do
        install -d "$UNITS/$unit.service.d"
        sed "s|@MEDIA@|$2|g" "$1/deploy/systemd/proteccion.conf" >"$UNITS/$unit.service.d/proteccion.conf"
        rm -f "$UNITS/$unit.service.d/z-grafica.conf"
    done
    if [[ -c $GPU ]]; then
        # Solo se abre ese dispositivo; los demás siguen vetados.
        for unit in descargador-web descargador-worker; do
            printf '[Service]\nPrivateDevices=no\nDevicePolicy=closed\nDeviceAllow=%s rw\nSupplementaryGroups=%s\n' \
                "$GPU" "$(stat -c %g "$GPU")" >"$UNITS/$unit.service.d/z-grafica.conf"
        done
    fi
    systemctl daemon-reload
}
trap rollback EXIT

say "Carpeta de medios: $MEDIA"
if [[ ! -d $MEDIA ]]; then
    install -d -m 755 -o "$USER_NAME" -g "$USER_NAME" "$MEDIA"
fi
# No se cambia el dueño de una carpeta que ya existía: puede ser un NAS con más cosas.
if ! runuser -u "$USER_NAME" -- sh -c 't=$(mktemp "$1/.prueba.XXXXXX") && rm "$t"' _ "$MEDIA"; then
    die "El usuario $USER_NAME (UID $(id -u "$USER_NAME")) no puede escribir en $MEDIA. Mira «Guardar en un NAS» en el README."
fi
echo "Se puede escribir."

say "Versión $VERSION"
if [[ -f $RELEASE/.completa ]]; then
    echo "Ya estaba instalada."
else
    rm -rf "$RELEASE"
    install -d -m 755 "$RELEASE/frontend"
    cp -r "$SRC/backend" "$SRC/deploy" "$SRC/VERSION" "$RELEASE/"
    cp -r "$SRC/frontend/dist" "$RELEASE/frontend/"
    chown -R root:root "$RELEASE"
    chmod -R u=rwX,go=rX "$RELEASE"
    python3 -m venv "$RELEASE/venv"
    "$RELEASE/venv/bin/pip" install --quiet --disable-pip-version-check --no-cache-dir --only-binary :all: \
        -r "$RELEASE/backend/requirements.txt" -c "$RELEASE/backend/constraints.txt"
    "$RELEASE/venv/bin/python" -m compileall -q "$RELEASE/backend/app" "$RELEASE/venv/lib" || true
    touch "$RELEASE/.completa"
fi

say "Servicios"
SWITCHED=1
systemctl stop "${SERVICES[@]}" 2>/dev/null || true
if [[ -f $DATA/app.db ]]; then
    install -d -m 700 -o "$USER_NAME" -g "$USER_NAME" "$DATA/backups"
    DB_BACKUP=$DATA/backups/app-$(date +%Y%m%d-%H%M%S).db
    runuser -u "$USER_NAME" -- python3 - "$DATA/app.db" "$DB_BACKUP" <<'P'
import sqlite3, sys
source, target = (sqlite3.connect(path) for path in sys.argv[1:])
source.backup(target)
P
    # Quedan las cinco copias más recientes.
    find "$DATA/backups" -name 'app-*.db' | sort -r | tail -n +6 | xargs -r rm -f
fi
ln -sfn "$RELEASE" "$APP/current"
write_units "$RELEASE" "$MEDIA"
systemctl enable --quiet "${SERVICES[@]}" descargador-ytdlp.timer
systemctl restart "${SERVICES[@]}" descargador-ytdlp.timer

answers "$PORT" || die "La web no responde en el puerto $PORT."
sleep 2
for service in "${SERVICES[@]}"; do
    # Uno a uno: con varios a la vez, a systemctl le basta con que funcione alguno.
    systemctl is-active --quiet "$service" && [[ $(systemctl show -P NRestarts "$service") == 0 ]] ||
        die "El servicio $service no se mantiene en marcha."
done

trap - EXIT
[[ -z $ENV_BACKUP ]] || rm -f "$ENV_BACKUP"
# Quedan esta versión y la anterior. Si solo se han cambiado ajustes, no se borra nada.
if [[ $PREVIOUS != "$RELEASE" ]]; then
    for old in "$APP"/releases/*/; do
        old=${old%/}
        [[ $old == "$RELEASE" || $old == "$PREVIOUS" ]] || rm -rf "$old"
    done
fi
if [[ $OLD_MEDIA != "$MEDIA" && -n $(ls -A "$OLD_MEDIA" 2>/dev/null) ]]; then
    say "Quedan archivos en la carpeta anterior, $OLD_MEDIA"
    echo "No se mueven ni se borran solos: revísalos y bórralos tú si no los quieres."
fi

address=$(hostname -I | tr ' ' '\n' | grep -m1 '\.' || hostname)
say "Listo. Abre http://$address:$PORT"
echo "No tiene contraseña: úsala solo dentro de tu red y no abras el puerto en el router."
