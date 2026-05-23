"""Shared pytest fixtures: isolated in-memory SQLite + FastAPI TestClient."""
import os
import sys
from pathlib import Path

# Ensure backend/ is on sys.path so `import main` works when pytest is run from repo root.
BACKEND_DIR = Path(__file__).resolve().parent.parent
if str(BACKEND_DIR) not in sys.path:
    sys.path.insert(0, str(BACKEND_DIR))

# Use a deterministic secret key for tests
os.environ.setdefault("SECRET_KEY", "test-secret-key-for-pytest")

import pytest
from fastapi.testclient import TestClient
from sqlalchemy import create_engine
from sqlalchemy.orm import sessionmaker
from sqlalchemy.pool import StaticPool

import database
import main
from database import Base


@pytest.fixture()
def client():
    """Fresh in-memory DB + TestClient per test."""
    engine = create_engine(
        "sqlite:///:memory:",
        connect_args={"check_same_thread": False},
        poolclass=StaticPool,
    )
    TestingSessionLocal = sessionmaker(autocommit=False, autoflush=False, bind=engine)
    Base.metadata.create_all(bind=engine)

    def override_get_db():
        db = TestingSessionLocal()
        try:
            yield db
        finally:
            db.close()

    main.app.dependency_overrides[database.get_db] = override_get_db
    # Also override SessionLocal usage in WebSocket paths
    original_session_local = main.SessionLocal
    main.SessionLocal = TestingSessionLocal

    with TestClient(main.app) as c:
        yield c

    main.SessionLocal = original_session_local
    main.app.dependency_overrides.clear()
    Base.metadata.drop_all(bind=engine)


def register_and_login(client, username="alice", password="password123"):
    r = client.post("/register", json={"username": username, "password": password})
    assert r.status_code == 200, r.text
    r = client.post(
        "/login",
        data={"username": username, "password": password},
    )
    assert r.status_code == 200, r.text
    return r.json()["access_token"]


@pytest.fixture()
def alice_token(client):
    return register_and_login(client, "alice", "passwordA")


@pytest.fixture()
def bob_token(client):
    return register_and_login(client, "bob", "passwordB")
