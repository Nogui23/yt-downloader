# Descargador

Aplicación web autoalojada para descargar vídeos de YouTube desde el navegador, pensada para uso personal en una red local.

> **Estado: fase 1 de 5.** Descarga vídeos y Shorts de principio a fin. Todavía no están las playlists (fase 2), la biblioteca (fase 3), el editor (fase 4) ni la instalación en Proxmox (fase 5).

## Qué hace ahora

- Vista previa con miniatura, canal, duración y calidades reales con su tamaño estimado. Admite varios enlaces a la vez.
- Vídeo en MP4, MKV o WebM, sin recodificar. Audio en MP3, M4A, Opus, FLAC o WAV. También solo la miniatura.
- Capítulos, metadatos y miniatura incrustados cuando el formato lo permite; subtítulos incrustados o en `.srt`.
- Cola persistente con progreso en directo, cancelar, reintentar y límite de descargas simultáneas. Tras un reinicio continúa donde estaba.
- Acceso con contraseña y `cookies.txt` opcional.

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

Abre <http://localhost:8080>. La primera vez pide un código de instalación, que se obtiene en otra terminal, también desde `backend`:

```powershell
..\.venv\Scripts\python -m app.cli setup-code
```

## Configuración

| Variable | Por defecto | Uso |
|---|---|---|
| `DYT_DATA_DIR` | `.data` | Base de datos, temporales, miniaturas y secretos |
| `DYT_MEDIA_DIR` | `<datos>/media` | Archivos descargados |
| `DYT_FFMPEG_DIR` | `.tools/ffmpeg/bin` o el `PATH` | Carpeta de ffmpeg y ffprobe |
| `DYT_HOST` / `DYT_PORT` | `127.0.0.1` / `8080` | Dirección en la que escucha |
| `DYT_FORWARDED_ALLOW_IPS` | `127.0.0.1` | Proxy inverso de confianza, para detectar HTTPS |

## Tests

No usan YouTube: las descargas completas se prueban contra un servidor local. Necesitan ffmpeg.

```powershell
cd backend
..\.venv\Scripts\python -m pytest -n 6
```

## Copias de seguridad

Para la aplicación y copia las carpetas de datos y de medios. La de datos contiene el hash de la contraseña y, si las has subido, tus cookies: guárdala en un sitio privado.

## Problemas frecuentes

- **«YouTube pide comprobar que no eres un robot».** Espera un rato. Si sigue, sube un `cookies.txt` en Ajustes. Usar cookies puede acarrear restricciones en la cuenta.
- **Faltan calidades o hay errores 403.** Suele arreglarse actualizando yt-dlp: `.venv\Scripts\python -m pip install -U "yt-dlp[default,deno]"`. No hace falta reiniciar.
- **Un vídeo en 1440p o 4K no se ve en un dispositivo antiguo.** En esas calidades YouTube usa AV1 o VP9. Descárgalo en 1080p, que suele venir en H.264.
- **He olvidado la contraseña.** Desde `backend`: `..\.venv\Scripts\python -m app.cli reset-password`.
- **«Ya hay otro worker en marcha».** La aplicación ya está abierta con esa carpeta de datos.
