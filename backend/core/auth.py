import hmac
import json
import time
import base64
import hashlib
from pathlib import Path
from dataclasses import dataclass
from fastapi import Depends, HTTPException, Request

from backend.core.config import config

APP_USERNAME = config["app_username"]
APP_PASSWORD = config["app_password"]
TOKEN_TTL = int(config["auth_token_ttl"])

@dataclass
class CurrentUser:
    id: int = 1
    username: str = APP_USERNAME
    role: str = "ADMIN"

def _secret() -> bytes:
    """HMAC signing secret. Prefer auth_secret from config; otherwise reuse the persistent
    encryption key file so tokens survive restarts without extra config."""
    s = config.get("auth_secret")
    if s:
        return s.encode()
    try:
        from backend.core.crypto import KEY_FILE
        return Path(KEY_FILE).read_bytes()
    except Exception:
        return b"insecure-default-secret-change-me"

def _b64e(b: bytes) -> str:
    return base64.urlsafe_b64encode(b).decode().rstrip("=")

def _b64d(s: str) -> bytes:
    return base64.urlsafe_b64decode(s + "=" * (-len(s) % 4))

def create_token(user: any = None) -> str:
    username = (getattr(user, "username", None) or getattr(user, "email", None) or APP_USERNAME) if user else APP_USERNAME
    role = getattr(user, "role", None) or "ADMIN" if user else "ADMIN"
    payload = {
        "uid": 1,
        "u": username,
        "role": role,
        "exp": int(time.time()) + TOKEN_TTL
    }
    body = _b64e(json.dumps(payload).encode())
    sig = _b64e(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
    return f"{body}.{sig}"

def decode_token(token: str) -> dict | None:
    """Return the full token payload if valid, unexpired, and current-format, else None."""
    try:
        body, sig = token.split(".")
        expected = _b64e(hmac.new(_secret(), body.encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected):
            return None
        payload = json.loads(_b64d(body))
        if "uid" not in payload:
            return None
        if int(payload.get("exp", 0)) < int(time.time()):
            return None
        return payload
    except Exception:
        return None

def check_credentials(username: str, password: str) -> bool:
    return hmac.compare_digest(username or "", APP_USERNAME) and hmac.compare_digest(password or "", APP_PASSWORD)

def get_current_user(request: Request) -> CurrentUser:
    """FastAPI dependency: validates that the request was authenticated by AuthMiddleware."""
    user_id = getattr(request.state, "user_id", None)
    username = getattr(request.state, "username", None)
    if user_id is None and username is None:
        raise HTTPException(status_code=401, detail="Not authenticated")
    role = getattr(request.state, "role", "ADMIN")
    return CurrentUser(id=user_id or 1, username=username or APP_USERNAME, role=role)

def get_current_admin(current_user: CurrentUser = Depends(get_current_user)) -> CurrentUser:
    if current_user.role != "ADMIN":
        raise HTTPException(status_code=403, detail="Admin only")
    return current_user
