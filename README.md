# Descargador

Aplicación web autoalojada para descargar vídeos de YouTube desde el navegador, pensada para uso personal en una red local.

> **Estado:** descarga vídeos, Shorts y playlists de principio a fin. Faltan el editor y la instalación en Proxmox.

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
- `cookies.txt` opcional.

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

## Copias de seguridad

Solo merece la pena copiar la carpeta de datos, con la aplicación parada: contiene los ajustes, la cola y, si las has subido, tus cookies. Guárdala en un sitio privado.

## Cuándo se borran las descargas

- A los 15 minutos de terminar. En una playlist, a los 15 minutos de que termine el último vídeo.
- Si en ese momento te estás guardando el archivo, el borrado espera a que acabe.
- En la cola queda la entrada «Caducado» durante un día, con un botón para volver a descargarlo.
- Mientras lo ves en el reproductor de la aplicación tampoco se borra.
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
- **Faltan calidades o hay errores 403.** Suele arreglarse actualizando yt-dlp: `.venv\Scripts\python -m pip install -U "yt-dlp[default,deno]"`. No hace falta reiniciar.
- **Un vídeo en 1440p o 4K no se ve en un dispositivo antiguo.** En esas calidades YouTube usa AV1 o VP9. Descárgalo en 1080p, que suele venir en H.264.
- **«Esta dirección no está permitida».** Entras con un dominio propio: añádelo a `DYT_ALLOWED_HOSTS`.
- **«Ya hay otro worker en marcha».** La aplicación ya está abierta con esa carpeta de datos.
