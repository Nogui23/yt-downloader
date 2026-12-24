#!/usr/bin/env bash
# Prueba create-lxc.sh y update.sh --ct sin Proxmox: órdenes pct/pvesm/… de mentira que apuntan lo que se les pide.
# Se ejecuta como root en cualquier Linux, desde el paquete descomprimido.
set -uo pipefail
DEPLOY=$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
export LOG=$work/log
mkdir "$work/bin" "$work/nas"

cat >"$work/bin/pvesh" <<'T'
#!/bin/bash
[[ $* == "get /cluster/nextid" ]] && { echo 120; exit; }
[[ $4 == 105 ]] && { echo "VM 105 already exists" >&2; exit 2; }
echo "$4"
T
cat >"$work/bin/pvesm" <<'T'
#!/bin/bash
echo "Name             Type     Status           Total            Used       Available        %"
[[ $* == *rootdir* ]] && echo "local-lvm     lvmthin     active       365760512        51206471       314554040   14.00%"
[[ $* == *rootdir* ]] && echo "apagado           nfs   inactive               0               0               0    0.00%"
[[ $* == *rootdir* ]] && echo "pequeno           dir     active        20000000         1000000        19000000    5.00%"
[[ $* == *vztmpl* ]] && echo "local             dir     active        98497780        12345678        81102556   12.53%"
exit 0
T
cat >"$work/bin/pveam" <<'T'
#!/bin/bash
echo "pveam $*" >>"$LOG"
case $1 in
    list) echo "NAME   SIZE"; [[ -z ${HAVE_TEMPLATE:-} ]] || echo "local:vztmpl/debian-13-standard_13.1-2_amd64.tar.zst   123.90MB" ;;
    available) printf 'system          debian-%s\n' 12-standard_12.12-1_amd64.tar.zst 13-standard_13.1-2_amd64.tar.zst 13-standard_13.6-1_amd64.tar.zst 13-standard_13.6-1_arm64.tar.zst ;;
esac
T
cat >"$work/bin/pct" <<'T'
#!/bin/bash
echo "pct $*" >>"$LOG"
[[ $1 == status ]] && echo "status: running"
[[ $* == *"test -w"* && -n ${NO_WRITE:-} ]] && exit 1
[[ $* == *"install.sh"* && -n ${FAIL_INSTALL:-} ]] && exit 7
exit 0
T
printf '#!/bin/sh\n' >"$work/bin/sleep"
chmod +x "$work"/bin/*
export PATH=$work/bin:$PATH

failed=0
check() { # descripción, código esperado, texto esperado en la salida o en el registro, órdenes…
    local name=$1 code=$2 text=$3 got
    shift 3
    : >"$LOG"
    out=$("$@" 2>&1 </dev/null)
    got=$?
    if [[ $got != "$code" ]] || ! grep -qF -- "$text" <<<"$out$(<"$LOG")"; then
        printf 'FALLA  %s (código %s)\n%s\n%s\n' "$name" "$got" "$out" "$(<"$LOG")"
        failed=1
    else
        echo "bien   $name"
    fi
}
untouched() { ! grep -qE 'pct (create|start|set|destroy|stop)|download' "$LOG" || { echo "FALLA  se ha tocado algo"; cat "$LOG"; failed=1; }; }
create=(bash "$DEPLOY/create-lxc.sh" --bridge lo)

check "valores por defecto" 0 "pct create 120 local:vztmpl/debian-13-standard_13.6-1_amd64.tar.zst --hostname descargador --ostype debian --unprivileged 1 --features nesting=1 --onboot 1 --cores 4 --memory 4096 --swap 512 --rootfs local-lvm:40 --net0 name=eth0,bridge=lo,ip=dhcp,type=veth" "${create[@]}" --yes
grep -q "pveam download local debian-13-standard_13.6-1_amd64" "$LOG" || { echo "FALLA  no descarga la plantilla"; failed=1; }
grep -q "install.sh --port 8080 --keep 15" "$LOG" || { echo "FALLA  no instala"; failed=1; }
HAVE_TEMPLATE=1 check "usa la plantilla que ya hay" 0 "vztmpl/debian-13-standard_13.1-2_amd64" "${create[@]}" --yes
! grep -q download "$LOG" || { echo "FALLA  descarga de más"; failed=1; }
check "IP fija y VLAN" 0 "ip=192.168.1.50/24,type=veth,gw=192.168.1.1,tag=30" "${create[@]}" --yes --ip 192.168.1.50/24 --gw 192.168.1.1 --vlan 30
check "carpeta del host" 0 "--mp0 $work/nas,mp=/srv/descargas" "${create[@]}" --yes --media "$work/nas"
grep -q "install.sh --port 8080 --keep 15 --media /srv/descargas" "$LOG" || { echo "FALLA  no usa la carpeta"; failed=1; }
NO_WRITE=1 check "NAS sin permisos" 1 "chown 101500:101500" "${create[@]}" --yes --media "$work/nas"
FAIL_INSTALL=1 check "falla la instalación" 7 "push.sh 120 install.sh --port 8080" "${create[@]}" --yes
! grep -qE 'destroy|pct stop' "$LOG" || { echo "FALLA  ha borrado el contenedor"; failed=1; }

check "ID ocupado" 1 "ya está en uso" "${create[@]}" --yes --id 105; untouched
check "sin confirmación" 1 "Añade --yes" "${create[@]}"; untouched
check "no cabe" 1 "Usa --disk o --storage" "${create[@]}" --yes --storage pequeno; untouched
check "almacenamiento apagado" 1 "no existe o no admite" "${create[@]}" --yes --storage apagado; untouched
check "IP sin máscara" 1 "máscara" "${create[@]}" --yes --ip 192.168.1.50; untouched
check "IP sin puerta de enlace" 1 "--gw" "${create[@]}" --yes --ip 192.168.1.50/24; untouched
check "red inexistente" 1 "No existe la red" bash "$DEPLOY/create-lxc.sh" --yes --bridge nada0; untouched
check "opción con trampa" 1 "Nombre no válido" "${create[@]}" --yes --name 'a,ip=x'; untouched
check "opción desconocida" 1 "Opción desconocida" "${create[@]}" --borrar; untouched

check "actualizar desde el host" 0 "/root/descargador/deploy/update.sh --keep 30" bash "$DEPLOY/update.sh" --ct 120 --keep 30

((failed)) && exit 1
echo "Todo bien"
