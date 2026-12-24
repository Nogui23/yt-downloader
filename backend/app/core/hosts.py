"""La aplicación no tiene contraseña: confía en la red local. Falta cubrir un hueco: una web ajena
puede apuntar su propio dominio a esta máquina (DNS rebinding) y usar el navegador de alguien de casa
como puente. En ese caso la cabecera Host lleva el dominio ajeno, así que basta con rechazarlo."""

from __future__ import annotations

import ipaddress

LOCAL_SUFFIXES = (".local", ".lan", ".home", ".home.arpa", ".internal", ".localhost")


def is_local(header: str, extra: frozenset[str] = frozenset()) -> bool:
    header = header.strip().lower()
    host = header[1:].partition("]")[0] if header.startswith("[") else header.partition(":")[0]
    host = host.removesuffix(".")
    if not host:
        return False
    try:
        ipaddress.ip_address(host)
        return True
    except ValueError:
        # Un nombre sin puntos («minipc») solo puede resolverse dentro de la red.
        return "." not in host or host.endswith(LOCAL_SUFFIXES) or host in extra
