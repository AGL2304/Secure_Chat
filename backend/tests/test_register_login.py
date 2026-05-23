"""Register + login + auth-protected route tests."""


def test_health_endpoint(client):
    r = client.get("/")
    assert r.status_code == 200
    body = r.json()
    assert body["status"] == "ok"
    assert body["service"] == "secure-chat-e2e"


def test_register_creates_user(client):
    r = client.post("/register", json={"username": "alice", "password": "password123"})
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice"
    assert "id" in body


def test_register_duplicate_username_fails(client):
    client.post("/register", json={"username": "alice", "password": "password123"})
    r = client.post("/register", json={"username": "alice", "password": "another1"})
    assert r.status_code == 400


def test_register_short_username_rejected(client):
    r = client.post("/register", json={"username": "ab", "password": "password123"})
    assert r.status_code == 422  # pydantic validation


def test_register_invalid_chars_rejected(client):
    r = client.post("/register", json={"username": "bad name!", "password": "password123"})
    assert r.status_code == 422


def test_register_short_password_rejected(client):
    r = client.post("/register", json={"username": "alice", "password": "12345"})
    assert r.status_code == 422


def test_login_returns_token(client):
    client.post("/register", json={"username": "alice", "password": "password123"})
    r = client.post("/login", data={"username": "alice", "password": "password123"})
    assert r.status_code == 200
    body = r.json()
    assert "access_token" in body
    assert body["token_type"] == "bearer"


def test_login_wrong_password_fails(client):
    client.post("/register", json={"username": "alice", "password": "password123"})
    r = client.post("/login", data={"username": "alice", "password": "wrong"})
    assert r.status_code == 401


def test_login_unknown_user_fails(client):
    r = client.post("/login", data={"username": "nobody", "password": "password123"})
    assert r.status_code == 401


def test_protected_route_requires_token(client):
    r = client.get("/users")
    assert r.status_code == 401


def test_protected_route_invalid_token(client):
    r = client.get("/users", headers={"Authorization": "Bearer not-a-real-token"})
    assert r.status_code == 401


def test_users_lists_others_not_self(client, alice_token, bob_token):
    r = client.get("/users", headers={"Authorization": f"Bearer {alice_token}"})
    assert r.status_code == 200
    names = [u["username"] for u in r.json()]
    assert "bob" in names
    assert "alice" not in names
