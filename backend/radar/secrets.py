import os
from pathlib import Path
from tempfile import NamedTemporaryFile

from cryptography.fernet import Fernet, InvalidToken


def runtime_secret(name: str) -> bytes:
    directory = Path(os.environ.get("RADAR_SECRETS_DIR", "/run/radar-secrets"))
    path = directory / name
    try:
        return path.read_bytes()
    except FileNotFoundError:
        pass
    with NamedTemporaryFile(dir=directory, delete=False) as temporary:
        temporary_path = Path(temporary.name)
        try:
            temporary.write(Fernet.generate_key())
            temporary.close()
            try:
                os.link(temporary_path, path)
            except FileExistsError:
                pass
            return path.read_bytes()
        finally:
            temporary_path.unlink(missing_ok=True)


def seal(key: str) -> bytes:
    return Fernet(runtime_secret("master.key")).encrypt(key.encode())


def unseal(ciphertext: bytes) -> str:
    try:
        return Fernet(runtime_secret("master.key")).decrypt(ciphertext).decode()
    except InvalidToken:
        return ""
