"""Traduce los errores de yt-dlp a mensajes que digan qué ha pasado y qué se puede hacer."""

from __future__ import annotations

import re

_RULES = [
    (r"confirm you.?re not a bot", "YouTube pide comprobar que no eres un robot. Espera un rato o añade tus cookies en Ajustes."),
    (r"confirm your age|age.restricted|inappropriate for some users", "El vídeo tiene restricción de edad. Hace falta añadir cookies de tu cuenta en Ajustes."),
    (r"private video|video is private", "El vídeo es privado. Si tu cuenta tiene acceso, añade tus cookies en Ajustes."),
    (r"members.only|join this channel", "El vídeo es solo para miembros del canal. Si lo eres, añade tus cookies en Ajustes."),
    (r"drm", "El vídeo está protegido con DRM y no se puede descargar."),
    (r"not (made this video )?available in your country|geo.?restrict", "El vídeo no está disponible en tu país."),
    (r"copyright", "El vídeo se ha retirado por derechos de autor."),
    (r"premieres? in|live event will begin|not started", "El vídeo todavía no se ha estrenado."),
    (r"playlist type is unviewable", "Las mezclas automáticas de YouTube no se pueden descargar enteras. Pega el enlace de cada vídeo o de una playlist normal."),
    (r"playlist does not exist", "La playlist no existe o es privada."),
    (r"video (is )?unavailable|has been removed|no longer available|account.*terminated", "El vídeo no está disponible: puede haberse eliminado."),
    (r"http error 429|too many requests|rate.?limit", "YouTube está limitando las peticiones. Espera unos minutos y reinténtalo."),
    (r"http error 403", "YouTube ha rechazado la descarga (403). Reinténtalo; si continúa, actualiza yt-dlp."),
    (r"no space left", "El disco se ha llenado durante la descarga."),
    (r"requested format is not available", "Ese formato ya no está disponible para este vídeo. Elige otra calidad."),
    (r"getaddrinfo|name resolution|timed out|connection|network is unreachable|unable to download webpage", "No se ha podido conectar con YouTube. Comprueba la conexión del servidor."),
]  # fmt: skip


def clean(raw: str) -> str:
    text = re.sub(r"\x1b\[[0-9;]*m", "", raw)
    return re.sub(r"^(ERROR:\s*)?(\[[^\]]+\]\s*)?([\w-]{11}:\s*)?", "", text).strip()


def translate(raw: str) -> str:
    text = clean(raw)
    for pattern, message in _RULES:
        if re.search(pattern, text, re.I):
            return message
    first = text.splitlines()[0][:300] if text else "sin detalles"
    return f"La descarga ha fallado: {first}"
