import os
from cryptography.fernet import Fernet
from pathlib import Path

# Support Docker volume persistence for the encryption key
DATA_DIR = Path("/app/data")
if DATA_DIR.exists():
    KEY_FILE = DATA_DIR / ".encryption_key"
else:
    KEY_FILE = Path(".data/.encryption_key")

def _get_or_create_key() -> bytes:
    if KEY_FILE.exists():
        with open(KEY_FILE, "rb") as f:
            return f.read()
    else:
        key = Fernet.generate_key()
        KEY_FILE.parent.mkdir(parents=True, exist_ok=True)
        with open(KEY_FILE, "wb") as f:
            f.write(key)
        return key

_fernet = Fernet(_get_or_create_key())

def encrypt_value(value: str) -> str:
    if not value:
        return ""
    return _fernet.encrypt(value.encode()).decode()

def decrypt_value(encrypted_value: str) -> str:
    if not encrypted_value:
        return ""
    try:
        return _fernet.decrypt(encrypted_value.encode()).decode()
    except Exception:
        return ""
