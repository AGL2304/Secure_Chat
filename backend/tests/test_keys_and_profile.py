"""Tests for public-key upload, profile updates (username/password/avatar)."""

GOOD_PUB_KEY = "A" * 88  # any string >=16 chars passes schema


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def test_upload_and_fetch_public_key(client, alice_token, bob_token):
    r = client.post("/keys/upload", headers=auth(alice_token), json={"public_key": GOOD_PUB_KEY})
    assert r.status_code == 200

    # Bob can read alice's key
    r = client.get("/keys/alice", headers=auth(bob_token))
    assert r.status_code == 200
    assert r.json()["public_key"] == GOOD_PUB_KEY


def test_fetch_unknown_key_returns_404(client, alice_token):
    r = client.get("/keys/ghost", headers=auth(alice_token))
    assert r.status_code == 404


def test_fetch_key_for_user_without_key_returns_404(client, alice_token, bob_token):
    # Bob never uploaded a key
    r = client.get("/keys/bob", headers=auth(alice_token))
    assert r.status_code == 404


def test_upload_empty_key_rejected(client, alice_token):
    # schema requires min_length=16 → 422
    r = client.post("/keys/upload", headers=auth(alice_token), json={"public_key": "short"})
    assert r.status_code == 422


def test_profile_me(client, alice_token):
    r = client.get("/profile/me", headers=auth(alice_token))
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice"
    assert body["has_key"] is False
    assert body["avatar"] is None


def test_update_username_success(client, alice_token):
    r = client.patch(
        "/profile/username",
        headers=auth(alice_token),
        json={"new_username": "alice2", "current_password": "passwordA"},
    )
    assert r.status_code == 200
    body = r.json()
    assert body["username"] == "alice2"
    assert "access_token" in body

    # Old token is still valid (signed for "alice" which no longer exists)
    r = client.get("/profile/me", headers=auth(alice_token))
    assert r.status_code == 401

    # New token works
    r = client.get("/profile/me", headers=auth(body["access_token"]))
    assert r.status_code == 200
    assert r.json()["username"] == "alice2"


def test_update_username_wrong_password(client, alice_token):
    r = client.patch(
        "/profile/username",
        headers=auth(alice_token),
        json={"new_username": "alice2", "current_password": "WRONG"},
    )
    assert r.status_code == 401


def test_update_username_collision(client, alice_token, bob_token):
    r = client.patch(
        "/profile/username",
        headers=auth(alice_token),
        json={"new_username": "bob", "current_password": "passwordA"},
    )
    assert r.status_code == 400


def test_update_password_success_and_login(client, alice_token):
    r = client.patch(
        "/profile/password",
        headers=auth(alice_token),
        json={"current_password": "passwordA", "new_password": "BrandNewPwd123"},
    )
    assert r.status_code == 200

    # Old password fails
    r = client.post("/login", data={"username": "alice", "password": "passwordA"})
    assert r.status_code == 401
    # New password works
    r = client.post("/login", data={"username": "alice", "password": "BrandNewPwd123"})
    assert r.status_code == 200


def test_update_password_same_rejected(client, alice_token):
    r = client.patch(
        "/profile/password",
        headers=auth(alice_token),
        json={"current_password": "passwordA", "new_password": "passwordA"},
    )
    assert r.status_code == 400


def test_avatar_emoji(client, alice_token):
    r = client.patch("/profile/avatar", headers=auth(alice_token), json={"avatar": "🦊"})
    assert r.status_code == 200
    assert r.json()["avatar"] == "🦊"


def test_avatar_data_url(client, alice_token):
    data_url = "data:image/png;base64," + "A" * 32
    r = client.patch("/profile/avatar", headers=auth(alice_token), json={"avatar": data_url})
    assert r.status_code == 200


def test_avatar_invalid_format_rejected(client, alice_token):
    r = client.patch("/profile/avatar", headers=auth(alice_token), json={"avatar": "not-a-data-url-and-too-long"})
    assert r.status_code == 400


def test_avatar_delete(client, alice_token):
    client.patch("/profile/avatar", headers=auth(alice_token), json={"avatar": "🦊"})
    r = client.delete("/profile/avatar", headers=auth(alice_token))
    assert r.status_code == 200
    r = client.get("/profile/me", headers=auth(alice_token))
    assert r.json()["avatar"] is None
