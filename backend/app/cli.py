"""Tareas de administración: python -m app.cli setup-code | reset-password"""

from __future__ import annotations

import getpass
import sys

from .core import auth, db
from .core.errors import AppError


def main() -> int:
    command = sys.argv[1] if len(sys.argv) == 2 else ""
    db.migrate()
    if command == "setup-code":
        print(auth.ensure_setup_code() or "La contraseña ya está creada.")
        return 0
    if command == "reset-password":
        try:
            auth.set_password(getpass.getpass("Contraseña nueva: "))
        except AppError as error:
            print(error.message, file=sys.stderr)
            return 1
        auth.ensure_setup_code()  # Retira un código pendiente, si lo había.
        print("Contraseña cambiada. Se han cerrado todas las sesiones.")
        return 0
    print(__doc__, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main())
