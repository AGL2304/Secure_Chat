"""Tests for the messaging endpoints."""

GOOD_PUB = "A" * 88


def auth(token):
    return {"Authorization": f"Bearer {token}"}


def send_msg(client, token, recipient, text="hello"):
    return client.post(
        "/messages/send",
        headers=auth(token),
        json={
            "recipient": recipient,
            "ciphertext": "ENC:" + text,
            "nonce": "NONCE12345678",
            "ephemeral_key": GOOD_PUB,
        },
    )


def test_send_message_success(client, alice_token, bob_token):
    r = send_msg(client, alice_token, "bob", "hi bob")
    assert r.status_code == 200
    body = r.json()
    assert "id" in body
    assert body["status"] in ("sent", "delivered")


def test_send_to_unknown_user_404(client, alice_token):
    r = send_msg(client, alice_token, "ghost")
    assert r.status_code == 404


def test_get_messages_returns_history(client, alice_token, bob_token):
    send_msg(client, alice_token, "bob", "msg1")
    send_msg(client, alice_token, "bob", "msg2")

    r = client.get("/messages/alice", headers=auth(bob_token))
    assert r.status_code == 200
    msgs = r.json()
    assert len(msgs) == 2
    assert all(m["sender"] == "alice" and m["recipient"] == "bob" for m in msgs)


def test_message_count(client, alice_token, bob_token):
    send_msg(client, alice_token, "bob", "x")
    send_msg(client, alice_token, "bob", "y")
    r = client.get("/messages/bob/count", headers=auth(alice_token))
    assert r.status_code == 200
    assert r.json()["total"] == 2


def test_messages_pagination(client, alice_token, bob_token):
    for i in range(5):
        send_msg(client, alice_token, "bob", f"m{i}")
    r = client.get("/messages/alice?skip=0&limit=2", headers=auth(bob_token))
    assert r.status_code == 200
    assert len(r.json()) == 2


def test_message_limit_clamped_to_100(client, alice_token, bob_token):
    # Should not error even when requesting more than max
    r = client.get("/messages/bob?limit=9999", headers=auth(alice_token))
    assert r.status_code == 200


def test_delete_own_message(client, alice_token, bob_token):
    r = send_msg(client, alice_token, "bob", "delete me")
    msg_id = r.json()["id"]
    r = client.delete(f"/messages/{msg_id}", headers=auth(alice_token))
    assert r.status_code == 200

    # Deleted message no longer appears in history
    r = client.get("/messages/bob", headers=auth(alice_token))
    assert all(m["id"] != msg_id for m in r.json())


def test_delete_others_message_forbidden(client, alice_token, bob_token):
    r = send_msg(client, alice_token, "bob", "alice's msg")
    msg_id = r.json()["id"]
    r = client.delete(f"/messages/{msg_id}", headers=auth(bob_token))
    assert r.status_code == 403


def test_delete_unknown_message_404(client, alice_token):
    r = client.delete("/messages/999999", headers=auth(alice_token))
    assert r.status_code == 404


def test_unread_counts_endpoint(client, alice_token, bob_token):
    send_msg(client, alice_token, "bob", "1")
    send_msg(client, alice_token, "bob", "2")
    r = client.get("/messages/unread/all", headers=auth(bob_token))
    assert r.status_code == 200
    assert r.json().get("alice") == 2

    # Alice has nothing unread from bob
    r = client.get("/messages/unread/all", headers=auth(alice_token))
    assert r.json() == {}


def test_message_recipient_validation(client, alice_token):
    # Invalid recipient pattern → 422
    r = client.post(
        "/messages/send",
        headers=auth(alice_token),
        json={
            "recipient": "bad name!",
            "ciphertext": "x",
            "nonce": "n",
            "ephemeral_key": GOOD_PUB,
        },
    )
    assert r.status_code == 422
