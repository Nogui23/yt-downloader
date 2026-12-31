# Descargador

Aplicación web autoalojada para descargar vídeos de YouTube y editarlos desde el navegador, pensada para uso personal en una red local.

> **Estado:** descarga vídeos, Shorts y playlists de principio a fin y los edita en el navegador. Se instala en Proxmox con un script.

> **No tiene contraseña.** Cualquiera que llegue a su dirección puede usarla. Mantenla dentro de tu red local: no abras su puerto en el router. Para usarla desde fuera, conéctate antes a tu red con una VPN.

## Qué hace ahora

- Vista previa con miniatura, canal, duración y calidades reales con su tamaño estimado. Admite varios enlaces a la vez.
- Playlists: se eligen los vídeos uno a uno, todos o por rango, con un formato común. Cada una va a su carpeta, con los archivos numerados según su posición. Un vídeo privado o con error no detiene al resto.
- Guardar una playlist en tu ordenador como un solo ZIP, que se genera al vuelo sin ocupar memoria ni disco en el servidor.
- Vídeo en MP4, MKV o WebM, sin recodificar. Audio en MP3, M4A, Opus, FLAC o WAV. También solo la miniatura.
- Capítulos, metadatos y miniatura incrustados cuando el formato lo permite; subtítulos incrustados o en `.srt`.
- Cola persistente con progreso en directo, cancelar, reintentar y límite de descargas simultáneas. Tras un reinicio continúa donde estaba.
- Las descargas son de paso: se borran solas a los 15 minutos. Guárdalas antes en tu dispositivo.
- Se pueden ver y oír en la propia aplicación.
- Editor: cortar, dividir, quitar partes, reordenar y unir vídeos; recortar la imagen, girarla y voltearla; velocidad, volumen y fundidos; textos; exportar a vídeo, audio, GIF o una foto.
- `cookies.txt` opcional.
- Actualización de yt-dlp desde Ajustes y, en el servidor, sola cada día.

## Instalar en Proxmox

Crea un contenedor LXC con Debian 13, sin privilegios y sin Docker. Descarga la plantilla de Debian si no la tienes.

1. **En tu ordenador**, prepara el paquete. Necesita Python, Git y Node 22. Crea `descargador.tar.gz`:

   ```powershell
   python deploy\package.py
   ```

2. Cópialo al host, cambiando la IP por la de tu Proxmox:

   ```powershell
   scp descargador.tar.gz root@192.168.1.10:/root/
   ```

3. **En el host Proxmox**, por SSH o en su consola:

   ```bash
   cd /root && rm -rf descargador && tar xzf descargador.tar.gz
   ./descargador/deploy/create-lxc.sh
   ```

Enseña un resumen y pide confirmación antes de crear nada. Al acabar escribe la dirección de la web. Si el ID que pides ya existe, se detiene sin tocarlo.

Por defecto usa el siguiente ID libre, 4 núcleos, 4 GB de memoria, 40 GB de disco, la red `vmbr0` y DHCP. Todo se puede cambiar; `--help` enseña la lista completa:

```bash
./descargador/deploy/create-lxc.sh --id 120 --storage local-lvm --disk 60 --ip 192.168.1.50/24 --gw 192.168.1.1
```

Con DHCP, reserva la IP en el router para que no cambie.

### En una máquina virtual o un Debian que ya tengas

Copia el paquete dentro, descomprímelo y, como root:

```bash
./descargador/deploy/install.sh
```

### Cambiar ajustes

`install.sh` se puede repetir. Lo que no indiques se queda como estaba. Dentro del contenedor (`pct enter 120`):

```bash
bash /opt/descargador/current/deploy/install.sh --port 80 --keep 30
```

| Opción | Uso |
|---|---|
| `--port N` | Puerto de la web |
| `--keep MIN` | Minutos que dura cada descarga |
| `--media RUTA` | Carpeta de las descargas |
| `--hosts LISTA` | Dominios propios, separados por comas |

### Dónde está cada cosa

| Ruta en el contenedor | Contenido |
|---|---|
| `/opt/descargador/current` | Programa. Se conserva también la versión anterior |
| `/var/lib/descargador` | Cola, ajustes, cookies, yt-dlp actualizado y copias |
| `/etc/descargador/descargador.env` | Configuración |

Funciona con el usuario `descargador`, sin privilegios, y solo puede escribir en sus datos y en la carpeta de medios.

Ver el estado y los registros:

```bash
systemctl status descargador-web descargador-worker
journalctl -u 'descargador*' -n 100
```

## Actualizar

**La aplicación.** Genera y copia el paquete nuevo, igual que en los pasos 1 y 2. Después, en el host:

```bash
cd /root && rm -rf descargador && tar xzf descargador.tar.gz
./descargador/deploy/update.sh --ct 120
```

Conserva la cola, los ajustes y las descargas; lo que esté a medias continúa después. Guarda antes una copia de la base de datos y, si la versión nueva no arranca, vuelve sola a la anterior.

**yt-dlp.** Se actualiza solo cada madrugada, sobre las 5. Si algo falla antes, pulsa «Actualizar» en Ajustes. Solo se empieza a usar la versión nueva después de comprobar que funciona, y las descargas en marcha no se cortan.

**Debian.** Dentro del contenedor: `apt update && apt upgrade`.

## Guardar en un NAS

Como las descargas duran 15 minutos, el disco del contenedor suele bastar. Si prefieres un NAS, móntalo **en el host Proxmox** y pásale la carpeta al contenedor. Usa una carpeta solo para esto.

Al crear el contenedor, añade `--media /mnt/pve/nas/descargas`. En uno que ya existe:

```bash
pct set 120 -mp0 /mnt/pve/nas/descargas,mp=/srv/descargas
pct reboot 120
pct exec 120 -- bash /opt/descargador/current/deploy/install.sh --media /srv/descargas
```

**Permisos.** Dentro, el programa usa el UID y el GID 1500. En un contenedor sin privilegios, el host y el NAS los ven como **101500** (100000 + 1500). Ese número debe poder escribir en la carpeta:

- **Disco local o NFS:** `chown 101500:101500 /mnt/pve/nas/descargas` en el host. Si el NFS no deja cambiar el dueño (`root_squash`), hazlo en el propio NAS.
- **SMB/CIFS:** el dueño se elige al montar. En `/etc/fstab` del host, con las credenciales en un archivo que solo lea root:

  ```
  //192.168.1.20/descargas /mnt/descargas cifs credentials=/root/.smb-nas,uid=101500,gid=101500,_netdev,nofail 0 0
  ```

Si `id descargador` no dice 1500 dentro del contenedor, porque ese número ya estaba ocupado, suma 100000 al que diga.

**Si el NAS exige un UID concreto**, por ejemplo el 1000, haz que el 1500 del contenedor sea el 1000 del host. Con el contenedor parado (`pct stop 120`):

1. Permítelo en el host:

   ```bash
   echo "root:1000:1" >> /etc/subuid
   echo "root:1000:1" >> /etc/subgid
   ```

2. Añade al final de `/etc/pve/lxc/120.conf`. Si hay instantáneas, van antes de la primera sección entre corchetes:

   ```
   lxc.idmap: u 0 100000 1500
   lxc.idmap: g 0 100000 1500
   lxc.idmap: u 1500 1000 1
   lxc.idmap: g 1500 1000 1
   lxc.idmap: u 1501 101501 64035
   lxc.idmap: g 1501 101501 64035
   ```

3. Los archivos que ya tenía el programa siguen con el número antiguo. Corrígelos y arranca:

   ```bash
   pct mount 120
   find /var/lib/lxc/120/rootfs -xdev -uid 101500 -exec chown -h 1000 {} +
   find /var/lib/lxc/120/rootfs -xdev -gid 101500 -exec chgrp -h 1000 {} +
   pct unmount 120
   pct start 120
   ```

## Instalarla como aplicación en el móvil

El navegador solo deja instalarla si se entra por HTTPS. Por HTTP funciona igual, como una página normal.

Si ya tienes un proxy inverso, apúntalo a `http://IP-DEL-CONTENEDOR:8080` y añade su dominio con `--hosts`. Con Caddy basta esto en el `Caddyfile`:

```
descargas.casa.lan {
    tls internal
    reverse_proxy 192.168.1.50:8080
}
```

`tls internal` usa un certificado propio: instala en cada dispositivo la autoridad raíz de Caddy o verás un aviso. Los nombres acabados en `.lan` no necesitan `--hosts`. En Nginx, desactiva `proxy_buffering` para que el progreso llegue en directo.

## Editor

En la cola, pulsa «Editar» en cualquier vídeo o audio terminado. El original no se modifica nunca: cada exportación es un archivo nuevo, que aparece en la cola con sus propios 15 minutos.

- **Quitar una parte del medio:** ponte donde empieza y pulsa «Dividir»; ponte donde acaba y divide otra vez; elige ese trozo y pulsa «Quitar trozo».
- **Ajustar un corte:** elige el trozo y arrastra sus bordes rojos, o escribe el tiempo exacto.
- **Reordenar:** arrastra los trozos con el ratón. En el móvil, usa las flechas del panel.
- **Unir otro:** añade al final cualquier otro vídeo que siga en la cola. El tamaño de la imagen lo marca el primer trozo; los demás se encajan con bandas negras si hace falta.
- **Teclado:** espacio, flechas, `I`, `O`, `S`, `Supr`, `Ctrl+Z`. El botón del teclado enseña la lista completa.

Se guarda solo. Mientras tengas el editor abierto no caduca nada de lo que usas; al cerrarlo quedan unos 15 minutos para volver. Después se borran los archivos y el montaje.

**Corte preciso o rápido.** El preciso corta justo donde marcas y vuelve a codificar en H.264 y AAC. El rápido copia el vídeo tal cual, sin perder calidad y casi al instante, pero cada trozo empieza en el fotograma clave anterior: el diálogo dice cuánto se adelanta. No sirve si has cambiado la imagen, la velocidad o el sonido, ni con textos.

Si el navegador no puede reproducir un archivo, se prepara una versión ligera solo para verlo. Se exporta siempre desde el original.

### Exportar con la gráfica (opcional)

Con una gráfica Intel o AMD, el corte preciso puede codificar por hardware (VAAPI). Si falla con algún vídeo, se repite solo con el procesador. En el host Proxmox, cambiando 120 por tu contenedor:

```bash
ls /dev/dri/renderD128
pct set 120 --dev0 /dev/dri/renderD128,gid=1500
pct reboot 120
pct exec 120 -- bash /opt/descargador/current/deploy/install.sh
```

Después aparece «Exportar con la gráfica» en Ajustes, por si prefieres apagarlo.

## Ponerlo en marcha en Windows (desarrollo)

Requisitos: Python 3.12 o posterior, Node 22 o posterior y ffmpeg con ffprobe. ffmpeg puede estar en el `PATH` o en `.tools/ffmpeg/bin`.

```powershell
py -3.12 -m venv .venv
.venv\Scripts\python -m pip install -r backend\requirements-dev.txt
npm --prefix frontend ci
npm --prefix frontend run build
```

Deno, que yt-dlp necesita para YouTube, se instala con las dependencias de Python.

Arrancar web y worker desde la carpeta `backend`:

```powershell
cd backend
..\.venv\Scripts\python -m app.dev
```

Abre <http://localhost:8080>.

## Configuración

| Variable | Por defecto | Uso |
|---|---|---|
| `DYT_DATA_DIR` | `.data` | Base de datos, temporales, miniaturas y secretos |
| `DYT_MEDIA_DIR` | `<datos>/media` | Archivos descargados |
| `DYT_FFMPEG_DIR` | `.tools/ffmpeg/bin` o el `PATH` | Carpeta de ffmpeg y ffprobe |
| `DYT_HOST` / `DYT_PORT` | `127.0.0.1` / `8080` | Dirección en la que escucha |
| `DYT_KEEP_MINUTES` | `15` | Minutos que dura una descarga en el servidor |
| `DYT_ALLOWED_HOSTS` | vacío | Dominios propios desde los que se puede abrir, separados por comas |

Sin configurar nada se puede entrar por IP, por el nombre del equipo o por nombres locales (`.local`, `.lan`, `.home`, `.home.arpa`, `.internal`). Los demás dominios se rechazan, para que una web ajena no pueda usar tu navegador como puente hacia la aplicación.

## Tests

No usan YouTube: las descargas completas se prueban contra un servidor local. Necesitan ffmpeg.

```powershell
cd backend
..\.venv\Scripts\python -m pytest -n 6
```

`deploy/tests/create-lxc.test.sh` prueba el script de Proxmox con órdenes simuladas. Se ejecuta como root en cualquier Linux.

## Copias de seguridad

Las descargas son de paso, así que lo único que importa son los ajustes, la cola y, si las has subido, tus cookies.

- **Contenedor entero.** Es lo más cómodo: prográmalo en Proxmox, en *Centro de datos → Copia de seguridad*. Una carpeta pasada con `--media` no se incluye.
- **Solo los datos.** Guarda el archivo en un sitio privado, porque puede contener tus cookies:

  ```bash
  systemctl stop descargador-web descargador-worker
  tar -C /var/lib -czf /root/descargador-datos.tar.gz --exclude=descargador/media --exclude=descargador/tmp --exclude=descargador/cache descargador
  systemctl start descargador-web descargador-worker
  ```

  Para recuperarlos en una instalación nueva: para los servicios, `tar -C /var/lib -xzf descargador-datos.tar.gz`, `chown -R descargador: /var/lib/descargador` y arráncalos.
- **Automáticas.** Cada actualización guarda la base de datos en `/var/lib/descargador/backups` y conserva las cinco últimas.

En Windows, los datos están en la carpeta `.data`.

## Cuándo se borran las descargas

- A los 15 minutos de terminar. En una playlist, a los 15 minutos de que termine el último vídeo.
- Si en ese momento te estás guardando el archivo, el borrado espera a que acabe.
- En la cola queda la entrada «Caducado» durante un día, con un botón para volver a descargarlo.
- Mientras lo ves en el reproductor, lo editas o se está exportando tampoco se borra.
- Para borrarlo antes, usa la papelera de la cola.

## Playlists: detalles útiles

- El número de cada archivo es el que tiene en la playlist. Si más adelante descargas los vídeos que faltan, conservarán su número.
- Se muestran como máximo los 1000 primeros vídeos.
- Un enlace a un vídeo abierto desde una playlist se trata como un vídeo suelto; el botón «Ver la playlist entera» carga el resto.
- Las mezclas automáticas de YouTube no se pueden listar. Las playlists privadas, como «Ver más tarde», necesitan tus cookies.
- «Reintentar» en una playlist repite solo lo que falló o se canceló.

## Problemas frecuentes

- **«YouTube pide comprobar que no eres un robot».** Espera un rato. Si sigue, sube un `cookies.txt` en Ajustes. Usar cookies puede acarrear restricciones en la cuenta.
- **Falla casi toda una playlist larga.** YouTube limita las peticiones cuando se descargan cientos de vídeos seguidos. Espera un rato y pulsa «Reintentar»; bajar las descargas simultáneas a 1 en Ajustes también ayuda.
- **Faltan calidades o hay errores 403.** Suele arreglarse actualizando yt-dlp: Ajustes → Actualizaciones → «Actualizar».
- **Un vídeo en 1440p o 4K no se ve en un dispositivo antiguo.** En esas calidades YouTube usa AV1 o VP9. Descárgalo en 1080p, que suele venir en H.264.
- **«Esta dirección no está permitida».** Entras con un dominio propio: añádelo con `install.sh --hosts` (o en `DYT_ALLOWED_HOSTS`).
- **«Ya hay otro worker en marcha».** La aplicación ya está abierta con esa carpeta de datos.
- **La web no abre después de instalar.** Mira `systemctl status descargador-web` y `journalctl -u descargador-web -n 50` dentro del contenedor.
- **El contenedor se crea, pero la instalación se corta.** No se borra: el propio script enseña la orden para reintentar. Casi siempre es la red o el DNS del contenedor.
- **«No puede escribir en…».** Son los permisos de la carpeta: mira «Guardar en un NAS».
- **«No hay espacio suficiente».** Amplía el disco desde el host con `pct resize 120 rootfs +20G` o baja la reserva en Ajustes.
- **Una descarga pesada va lenta al final.** Unir vídeo y audio depende del disco, no del procesador.
- **Una exportación tarda mucho.** El corte preciso vuelve a codificar el vídeo. Prueba el rápido, un tamaño menor o la gráfica.

## Demo estática

Una versión para enseñar el proyecto en internet: la misma interfaz, con el servidor simulado en el navegador. Usa vídeos de ejemplo propios y no se conecta a YouTube, así que se puede publicar sin exponer tu servidor. **La aplicación de verdad no debe publicarse**, porque no tiene contraseña.

```powershell
cd frontend
npm run build:demo
```

Crea `frontend/dist-demo`. Sirve cualquier alojamiento de archivos estáticos, siempre en la raíz de un dominio o subdominio. En Vercel, elige `frontend` como carpeta raíz: el resto lo configura `vercel.json`.

La dirección para buscadores y redes es `https://yt-downloader.asiernogues.com`. Para usar otra, define `DEMO_URL` antes de compilar.

La demo está en `frontend/src/demo` y sustituye a `frontend/src/lib/server.ts`, por donde pasa todo lo que se pide al servidor.

## Licencia

[MIT](LICENSE).
