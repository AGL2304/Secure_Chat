"""Unit tests for auth helpers (hashing, token round-trip)."""
import time

import jwt
import pytest

from auth import (
    SECRET_KEY,
    ALGORITHM,
    create_token,
    decode_token,
    hash_password,
    verify_password,
)


def test_hash_password_returns_bcrypt_string():
    h = hash_password("hunter2")
    assert isinstance(h, str)
    assert h.startswith("$2")  # bcrypt prefix
    assert h != "hunter2"


def test_hash_password_is_salted_unique():
    a = hash_password("same-password")
    b = hash_password("same-password")
    assert a != b  # different salts


def test_verify_password_success():
    h = hash_password("correct-horse")
    assert verify_password("correct-horse", h) is True


def test_verify_password_failure():
    h = hash_password("correct-horse")
    assert verify_password("wrong", h) is False


def test_verify_password_bad_hash_returns_false():
    assert verify_password("anything", "not-a-bcrypt-hash") is False


def test_create_and_decode_token_round_trip():
    token = create_token({"sub": "alice"})
    decoded = decode_token(token)
    assert decoded is not None
    assert decoded["sub"] == "alice"
    assert "exp" in decoded


def test_decode_invalid_token_returns_none():
    assert decode_token("garbage.token.value") is None


def test_decode_token_with_wrong_signature_returns_none():
    forged = jwt.encode({"sub": "mallory"}, "different-secret", algorithm=ALGORITHM)
    assert decode_token(forged) is None


def test_decode_expired_token_returns_none():
    import datetime as dt
    expired_payload = {
        "sub": "alice",
        "exp": dt.datetime.now(dt.timezone.utc) - dt.timedelta(seconds=10),
    }
    expired = jwt.encode(expired_payload, SECRET_KEY, algorithm=ALGORITHM)
    assert decode_token(expired) is None
