# main.py - Secure Chat E2E backend
from collections import defaultdict, deque
from threading import Lock
import time
from typing import Deque, Dict, List
import json

from fastapi import Depends, FastAPI, HTTPException, Request, WebSocket, WebSocketDisconnect
from fastapi.middleware.cors import CORSMiddleware
from fastapi.security import OAuth2PasswordBearer, OAuth2PasswordRequestForm
from sqlalchemy.orm import Session

try:
    from .auth import create_token, decode_token, hash_password, verify_password
    from .database import engine, get_db, SessionLocal
    from .models import Base, Message, User
    from .schemas import (
        AvatarUpdate, MessageIn, MessageOut, PasswordUpdate,
        PublicKeyUpdate, UserCreate, UserOut, UsernameUpdate,
    )
except ImportError:
    from auth import create_token, decode_token, hash_password, verify_password
    from database import engine, get_db, SessionLocal
    from models import Base, Message, User
    from schemas import (
        AvatarUpdate, MessageIn, MessageOut, PasswordUpdate,
        PublicKeyUpdate, UserCreate, UserOut, UsernameUpdate,
    )

# Create DB tables if they do not exist yet (with soft migration for new columns).
Base.metadata.create_all(bind=engine)

# Soft-migrate: add new columns if they don't exist yet
_MIGRATIONS = [
    "ALTER TABLE users ADD COLUMN avatar TEXT",
    "ALTER TABLE messages ADD COLUMN status TEXT NOT NULL DEFAULT 'sent'",
    "ALTER TABLE messages ADD COLUMN is_deleted INTEGER NOT NULL DEFAULT 0",
]
try:
    from sqlalchemy import text
    with engine.connect() as conn:
        for stmt in _MIGRATIONS:
            try:
                conn.execute(text(stmt))
                conn.commit()
            except Exception:
                pass  # column already exists
except Exception:
    pass

app = FastAPI(title="Secure Chat E2E", version="1.3.0")

# CORS: restrict to local dev hosts by default; override via ALLOWED_ORIGINS env var
# (comma-separated). Use "*" to disable the check explicitly.
import os as _os
_default_origins = [
    "http://localhost:5173",
    "http://127.0.0.1:5173",
    "http://localhost:4173",
    "http://127.0.0.1:4173",
]
_env_origins = _os.getenv("ALLOWED_ORIGINS", "")
if _env_origins.strip() == "*":
    allow_origins = ["*"]
    allow_credentials = False
elif _env_origins.strip():
    allow_origins = [o.strip() for o in _env_origins.split(",") if o.strip()]
    allow_credentials = True
else:
    allow_origins = _default_origins
    allow_credentials = True

app.add_middleware(
    CORSMiddleware,
    allow_origins=allow_origins,
    allow_credentials=allow_credentials,
    allow_methods=["GET", "POST", "PATCH", "DELETE", "OPTIONS"],
    allow_headers=["Authorization", "Content-Type"],
)

oauth2_scheme = OAuth2PasswordBearer(tokenUrl="login")


class RateLimiter:
    def __init__(self, max_attempts: int, window_seconds: int):
        self.max_attempts = max_attempts
        self.window_seconds = window_seconds
        self._events: Dict[str, Deque[float]] = defaultdict(deque)
        self._lock = Lock()

    def allow(self, key: str) -> bool:
        now = time.monotonic()
        min_ts = now - self.window_seconds
        with self._lock:
            attempts = self._events[key]
            while attempts and attempts[0] < min_ts:
                attempts.popleft()
            if len(attempts) >= self.max_attempts:
                return False
            attempts.append(now)
            return True


register_limiter = RateLimiter(max_attempts=5, window_seconds=60)
login_limiter    = RateLimiter(max_attempts=10, window_seconds=60)
profile_limiter  = RateLimiter(max_attempts=10, window_seconds=60)


class ConnectionManager:
    def __init__(self):
        self.active: Dict[str, WebSocket] = {}

    async def connect(self, username: str, ws: WebSocket):
        previous = self.active.get(username)
        if previous:
            await previous.close(code=1000)
        await ws.accept()
        self.active[username] = ws

    def disconnect(self, username: str):
        self.active.pop(username, None)

    async def send_to(self, username: str, data: dict):
        ws = self.active.get(username)
        if not ws:
            return
        try:
            await ws.send_text(json.dumps(data))
        except Exception:
            self.disconnect(username)

    def is_online(self, username: str) -> bool:
        return username in self.active


manager = ConnectionManager()


def get_current_user(token: str = Depends(oauth2_scheme), db: Session = Depends(get_db)) -> User:
    payload = decode_token(token)
    if not payload:
        raise HTTPException(status_code=401, detail="Token invalide")
    username = payload.get("sub")
    if not username:
        raise HTTPException(status_code=401, detail="Token invalide")
    user = db.query(User).filter(User.username == username).first()
    if not user:
        raise HTTPException(status_code=401, detail="Utilisateur introuvable")
    return user


def get_client_ip(request: Request) -> str:
    if request.client and request.client.host:
        return request.client.host
    return "unknown"


# ─── Health ────────────────────────────────────────────────────────────────────

@app.get("/")
def healthcheck():
    return {"status": "ok", "service": "secure-chat-e2e", "version": "1.3.0"}


# ─── Auth ──────────────────────────────────────────────────────────────────────

@app.post("/register", response_model=UserOut)
def register(user_data: UserCreate, request: Request, db: Session = Depends(get_db)):
    if not register_limiter.allow(f"register:{get_client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Trop de tentatives. Reessaie dans une minute.")
    if db.query(User).filter(User.username == user_data.username).first():
        raise HTTPException(status_code=400, detail="Username deja pris")

    user = User(
        username=user_data.username,
        password_hash=hash_password(user_data.password),
        public_key=None,
        avatar=None,
    )
    db.add(user)
    db.commit()
    db.refresh(user)
    return user


@app.post("/login")
def login(request: Request, form: OAuth2PasswordRequestForm = Depends(), db: Session = Depends(get_db)):
    if not login_limiter.allow(f"login:{get_client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Trop de tentatives. Reessaie dans une minute.")
    user = db.query(User).filter(User.username == form.username).first()
    if not user or not verify_password(form.password, user.password_hash):
        raise HTTPException(status_code=401, detail="Identifiants incorrects")

    token = create_token({"sub": user.username})
    return {
        "access_token": token,
        "token_type": "bearer",
        "avatar": user.avatar or None,
    }


# ─── Keys ──────────────────────────────────────────────────────────────────────

@app.post("/keys/upload")
def upload_public_key(
    data: PublicKeyUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not data.public_key.strip():
        raise HTTPException(status_code=400, detail="Cle publique vide")
    current_user.public_key = data.public_key
    db.commit()
    return {"message": "Cle publique enregistree"}


@app.get("/keys/{username}")
def get_public_key(
    username: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    user = db.query(User).filter(User.username == username).first()
    if not user or not user.public_key:
        raise HTTPException(status_code=404, detail="Cle publique introuvable")
    return {"username": username, "public_key": user.public_key}


# ─── Profile ───────────────────────────────────────────────────────────────────

@app.get("/profile/me")
def get_my_profile(current_user: User = Depends(get_current_user)):
    return {
        "id": current_user.id,
        "username": current_user.username,
        "avatar": current_user.avatar,
        "has_key": bool(current_user.public_key),
    }


@app.patch("/profile/username")
def update_username(
    data: UsernameUpdate,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not profile_limiter.allow(f"profile:{get_client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Trop de tentatives.")

    if not verify_password(data.current_password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Mot de passe incorrect")

    if data.new_username == current_user.username:
        raise HTTPException(status_code=400, detail="Meme username qu'actuellement")

    existing = db.query(User).filter(User.username == data.new_username).first()
    if existing:
        raise HTTPException(status_code=400, detail="Username deja pris")

    old_username = current_user.username
    current_user.username = data.new_username

    # Update all messages referencing the old username
    db.query(Message).filter(Message.sender == old_username).update({"sender": data.new_username})
    db.query(Message).filter(Message.recipient == old_username).update({"recipient": data.new_username})

    db.commit()

    # Issue a fresh token with the new username
    new_token = create_token({"sub": data.new_username})
    return {"message": "Username mis a jour", "access_token": new_token, "username": data.new_username}


@app.patch("/profile/password")
def update_password(
    data: PasswordUpdate,
    request: Request,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if not profile_limiter.allow(f"profile:{get_client_ip(request)}"):
        raise HTTPException(status_code=429, detail="Trop de tentatives.")

    if not verify_password(data.current_password, current_user.password_hash):
        raise HTTPException(status_code=401, detail="Mot de passe actuel incorrect")

    if data.current_password == data.new_password:
        raise HTTPException(status_code=400, detail="Le nouveau mot de passe doit etre different")

    current_user.password_hash = hash_password(data.new_password)
    db.commit()
    return {"message": "Mot de passe mis a jour"}


@app.patch("/profile/avatar")
def update_avatar(
    data: AvatarUpdate,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    avatar_val = data.avatar.strip()
    if not avatar_val:
        raise HTTPException(status_code=400, detail="Avatar vide")

    # Validate: either a short emoji string or a data URL (image/*)
    is_emoji = len(avatar_val) <= 8 and not avatar_val.startswith("data:")
    is_data_url = avatar_val.startswith("data:image/") and ";base64," in avatar_val

    if not is_emoji and not is_data_url:
        raise HTTPException(status_code=400, detail="Format avatar invalide (emoji ou image base64)")

    current_user.avatar = avatar_val
    db.commit()
    return {"message": "Avatar mis a jour", "avatar": avatar_val}


@app.delete("/profile/avatar")
def delete_avatar(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    current_user.avatar = None
    db.commit()
    return {"message": "Avatar supprime"}


@app.get("/users")
def list_users(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    users = db.query(User).filter(User.username != current_user.username).all()
    return [
        {"username": u.username, "has_key": bool(u.public_key), "avatar": u.avatar}
        for u in users
    ]


# ─── Messages ──────────────────────────────────────────────────────────────────

@app.post("/messages/send")
async def send_message(
    msg: MessageIn,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    recipient = db.query(User).filter(User.username == msg.recipient).first()
    if not recipient:
        raise HTTPException(status_code=404, detail="Destinataire introuvable")

    db_msg = Message(
        sender=current_user.username,
        recipient=msg.recipient,
        ciphertext=msg.ciphertext,
        nonce=msg.nonce,
        ephemeral_key=msg.ephemeral_key,
    )
    db.add(db_msg)
    db.commit()
    db.refresh(db_msg)

    if manager.is_online(msg.recipient):
        await manager.send_to(
            msg.recipient,
            {
                "type": "new_message",
                "id": db_msg.id,
                "sender": current_user.username,
                "recipient": msg.recipient,
                "ciphertext": msg.ciphertext,
                "nonce": msg.nonce,
                "ephemeral_key": msg.ephemeral_key,
                "status": "delivered",
                "created_at": db_msg.created_at.isoformat() if db_msg.created_at else None,
            },
        )
        # Update status to delivered immediately
        db_msg.status = "delivered"
        db.commit()

    return {"message": "Envoye", "id": db_msg.id, "status": db_msg.status}


@app.delete("/messages/{message_id}")
async def delete_message(
    message_id: int,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    msg = db.query(Message).filter(Message.id == message_id).first()
    if not msg:
        raise HTTPException(status_code=404, detail="Message introuvable")
    if msg.sender != current_user.username:
        raise HTTPException(status_code=403, detail="Suppression non autorisée")
    msg.is_deleted = 1
    db.commit()
    await manager.send_to(msg.recipient, {"type": "message_deleted", "id": message_id})
    return {"message": "Supprimé", "id": message_id}


@app.get("/messages/unread/all")
def unread_counts(
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    """Return a {sender: count} map of messages sent to me that I haven't read."""
    rows = (
        db.query(Message.sender)
        .filter(
            Message.recipient == current_user.username,
            Message.status != "read",
            Message.is_deleted == 0,
        )
        .all()
    )
    counts: Dict[str, int] = {}
    for (sender,) in rows:
        counts[sender] = counts.get(sender, 0) + 1
    return counts


@app.get("/messages/{username}/count")
def count_messages(
    username: str,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    total = (
        db.query(Message)
        .filter(
            ((Message.sender == current_user.username) & (Message.recipient == username))
            | ((Message.sender == username) & (Message.recipient == current_user.username))
        )
        .filter(Message.is_deleted == 0)
        .count()
    )
    return {"total": total}


@app.get("/messages/{username}", response_model=List[MessageOut])
def get_messages(
    username: str,
    skip: int = 0,
    limit: int = 50,
    current_user: User = Depends(get_current_user),
    db: Session = Depends(get_db),
):
    if limit > 100:
        limit = 100
    messages = (
        db.query(Message)
        .filter(
            ((Message.sender == current_user.username) & (Message.recipient == username))
            | ((Message.sender == username) & (Message.recipient == current_user.username))
        )
        .filter(Message.is_deleted == 0)
        .order_by(Message.created_at.desc())
        .offset(skip)
        .limit(limit)
        .all()
    )
    return list(reversed(messages))


# ─── WebSocket ─────────────────────────────────────────────────────────────────

@app.websocket("/ws/{token}")
async def websocket_endpoint(websocket: WebSocket, token: str):
    payload = decode_token(token)
    if not payload:
        await websocket.close(code=1008)
        return

    username = payload.get("sub")
    if not username:
        await websocket.close(code=1008)
        return

    await manager.connect(username, websocket)

    # Mark all messages sent to this user as delivered on connect
    db = SessionLocal()
    try:
        undelivered = (
            db.query(Message)
            .filter(Message.recipient == username, Message.status == "sent", Message.is_deleted == 0)
            .all()
        )
        senders_to_notify = set()
        for msg in undelivered:
            msg.status = "delivered"
            senders_to_notify.add(msg.sender)
        if undelivered:
            db.commit()
        for sender in senders_to_notify:
            await manager.send_to(sender, {"type": "bulk_delivered", "recipient": username})
    finally:
        db.close()

    try:
        while True:
            data = await websocket.receive_text()
            try:
                msg_data = json.loads(data)
            except json.JSONDecodeError:
                continue

            msg_type = msg_data.get("type")

            if msg_type == "ping":
                await websocket.send_text(json.dumps({"type": "pong"}))

            elif msg_type == "typing":
                # Forward typing indicator to recipient
                recipient = msg_data.get("recipient")
                if recipient and recipient != username:
                    await manager.send_to(recipient, {
                        "type": "typing",
                        "sender": username,
                    })

            elif msg_type == "read":
                # Mark all messages from sender→me as read
                sender = msg_data.get("sender")
                if sender:
                    _db = SessionLocal()
                    try:
                        msgs = (
                            _db.query(Message)
                            .filter(
                                Message.sender == sender,
                                Message.recipient == username,
                                Message.status != "read",
                                Message.is_deleted == 0,
                            )
                            .all()
                        )
                        ids = [m.id for m in msgs]
                        for m in msgs:
                            m.status = "read"
                        if msgs:
                            _db.commit()
                        # Notify original sender their messages were read
                        if ids:
                            await manager.send_to(sender, {
                                "type": "read",
                                "reader": username,
                                "ids": ids,
                            })
                    finally:
                        _db.close()

    except WebSocketDisconnect:
        pass
    finally:
        manager.disconnect(username)