class AppError(Exception):
    """Error con un mensaje pensado para enseñárselo al usuario."""

    def __init__(self, message: str, status: int = 400):
        super().__init__(message)
        self.message = message
        self.status = status
