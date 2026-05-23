# auth.py - JWT + bcrypt
from datetime import datetime, timedelta, timezone
import hmac
import os
import secrets
import warnings
from typing import Optional

import bcrypt
import jwt

_DEFAULT_KEY = "change-me-in-production"
SECRET_KEY = os.getenv("SECRET_KEY") or _DEFAULT_KEY
if SECRET_KEY == _DEFAULT_KEY:
    # Generate a per-process ephemeral key and warn loudly. Tokens won't survive restarts.
    SECRET_KEY = secrets.token_urlsafe(64)
    warnings.warn(
        "SECRET_KEY environment variable not set. Using an ephemeral key for this process — "
        "set SECRET_KEY in production to keep sessions valid across restarts.",
        RuntimeWarning,
        stacklevel=2,
    )

ALGORITHM = "HS256"
TOKEN_EXPIRE_HOURS = int(os.getenv("TOKEN_EXPIRE_HOURS", "24"))


def hash_password(password: str) -> str:
    return bcrypt.hashpw(password.encode(), bcrypt.gensalt(rounds=12)).decode()


def verify_password(password: str, hashed: str) -> bool:
    try:
        hashed_bytes = hashed.encode()
        candidate_hash = bcrypt.hashpw(password.encode(), hashed_bytes)
        return hmac.compare_digest(candidate_hash, hashed_bytes)
    except ValueError:
        return False


def create_token(data: dict) -> str:
    payload = data.copy()
    payload["exp"] = datetime.now(timezone.utc) + timedelta(hours=TOKEN_EXPIRE_HOURS)
    return jwt.encode(payload, SECRET_KEY, algorithm=ALGORITHM)


def decode_token(token: str) -> Optional[dict]:
    try:
        return jwt.decode(token, SECRET_KEY, algorithms=[ALGORITHM])
    except jwt.PyJWTError:
        return None
