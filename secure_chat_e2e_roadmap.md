# 🔐 Secure Chat E2E — Roadmap & Architecture
> Stack : Python · FastAPI · WebSockets · Cryptographie E2E

---

## 🎯 Vue d'ensemble du projet

Un système de messagerie chiffré bout-en-bout où **le serveur ne voit jamais le contenu des messages**.
Seuls les destinataires peuvent déchiffrer les messages grâce à leurs clés privées.

---

## 🏗️ Architecture Globale

```
┌─────────────────────────────────────────────────────────┐
│                     CLIENT A                            │
│  ┌──────────┐    ┌───────────┐    ┌─────────────────┐  │
│  │ Clé      │    │ Chiffre   │    │  WebSocket      │  │
│  │ Privée A │───▶│ msg avec  │───▶│  Connection     │  │
│  │ (locale) │    │ PubKey B  │    │                 │  │
│  └──────────┘    └───────────┘    └────────┬────────┘  │
└─────────────────────────────────────────────┼───────────┘
                                              │ Message chiffré
                                    ┌─────────▼─────────┐
                                    │   FASTAPI SERVER   │
                                    │  ❌ Voit jamais    │
                                    │  le contenu clair  │
                                    │                    │
                                    │  ✅ Route messages │
                                    │  ✅ Stocke clés    │
                                    │     publiques      │
                                    └─────────┬──────────┘
                                              │ Message chiffré
┌─────────────────────────────────────────────┼───────────┐
│                     CLIENT B                │           │
│  ┌──────────────┐    ┌─────────────────────▼─────────┐ │
│  │  Clé Privée B│◀───│   Déchiffre avec sa clé privée│ │
│  │  (locale)    │    │                               │ │
│  └──────────────┘    └───────────────────────────────┘ │
└─────────────────────────────────────────────────────────┘
```

---

## 📦 Stack Technique

| Composant | Technologie | Rôle |
|-----------|------------|------|
| Backend API | FastAPI | REST + WebSocket |
| Crypto | cryptography (PyCA) | X25519 + AES-GCM |
| Auth | JWT + bcrypt | Sessions utilisateurs |
| DB | SQLite + SQLAlchemy | Users, clés publiques, messages |
| Frontend | HTML/JS vanilla | Interface chat |
| Tests | pytest | Unit + intégration |

---

## 🔐 Protocole Cryptographique

### Algorithmes utilisés
```
Échange de clés   : X25519 (Diffie-Hellman sur courbe elliptique)
Chiffrement msgs  : AES-256-GCM (authentifié)
Hash mots de passe: bcrypt (coût 12)
Signatures        : Ed25519 (authenticité des messages)
Auth tokens       : JWT HS256
```

### Flux de chiffrement
```
1. Alice génère (privKey_A, pubKey_A) localement
2. Alice envoie pubKey_A au serveur (enregistrement)
3. Bob génère (privKey_B, pubKey_B) localement
4. Bob envoie pubKey_B au serveur

5. Alice veut écrire à Bob :
   a. Récupère pubKey_B depuis le serveur
   b. Calcule shared_secret = X25519(privKey_A, pubKey_B)
   c. Dérive clé AES : key = HKDF(shared_secret)
   d. Chiffre : ciphertext, nonce = AES-GCM(key, message)
   e. Envoie {ciphertext, nonce, sender: Alice} au serveur

6. Bob reçoit le message chiffré :
   a. Récupère pubKey_A depuis le serveur
   b. Calcule shared_secret = X25519(privKey_B, pubKey_A)
   c. Dérive clé AES : key = HKDF(shared_secret)
   d. Déchiffre : message = AES-GCM.decrypt(key, ciphertext, nonce)
```

---

## 📁 Structure du Projet

```
secure_chat_e2e/
├── backend/
│   ├── main.py                 # FastAPI app, routes, WebSocket
│   ├── models.py               # SQLAlchemy models
│   ├── schemas.py              # Pydantic schemas
│   ├── auth.py                 # JWT, bcrypt, login
│   ├── crypto_utils.py         # Helpers crypto serveur
│   ├── database.py             # Config DB
│   └── requirements.txt
│
├── frontend/
│   ├── index.html              # Interface principale
│   ├── crypto.js               # Crypto côté client (Web Crypto API)
│   ├── chat.js                 # Logique chat + WebSocket
│   └── style.css
│
├── tests/
│   ├── test_auth.py
│   ├── test_crypto.py
│   └── test_websocket.py
│
├── docs/
│   └── SECURITY.md             # Décisions de sécurité documentées
│
└── README.md
```

---

## 🗺️ Roadmap par Phases

### Phase 1 — Fondations (Semaine 1-2)
- [x] Setup FastAPI + SQLite + SQLAlchemy
- [ ] Modèle User (username, password_hash, public_key)
- [ ] Endpoints : /register, /login, /token
- [ ] Génération de clés X25519 côté client
- [ ] Upload/download de clé publique

**Livrable** : Auth fonctionnel + gestion des clés

---

### Phase 2 — Chiffrement E2E (Semaine 3-4)
- [ ] Implémentation X25519 + HKDF + AES-GCM en JS (Web Crypto API)
- [ ] Chiffrement d'un message test entre deux comptes
- [ ] Déchiffrement et vérification
- [ ] Gestion des nonces (unicité garantie)

**Livrable** : Messages chiffrés déchiffrables

---

### Phase 3 — WebSocket temps réel (Semaine 5)
- [ ] WebSocket manager dans FastAPI
- [ ] Rooms par conversation (user_A:user_B)
- [ ] Broadcast de messages chiffrés
- [ ] Reconnexion automatique côté client

**Livrable** : Chat temps réel

---

### Phase 4 — Interface & UX (Semaine 6)
- [ ] UI chat propre (HTML/CSS/JS)
- [ ] Liste de contacts
- [ ] Indicateur de chiffrement (🔐)
- [ ] Stockage local des clés (localStorage chiffré)

**Livrable** : Application utilisable

---

### Phase 5 — Sécurité avancée (Semaine 7-8) 🔥
- [ ] **Perfect Forward Secrecy** : renouvellement des clés de session
- [ ] **Signatures Ed25519** : authentifier l'expéditeur du message
- [ ] **Key fingerprints** : vérifier l'identité (anti MITM)
- [ ] Rate limiting + protection brute force
- [ ] Audit de sécurité + writeup

**Livrable** : Version portfolio-ready

---

## 🚀 Concepts Cybersécurité Appris

| Concept | Application dans le projet |
|---------|---------------------------|
| Asymmetric cryptography | X25519 key exchange |
| ECDH | Calcul du shared secret |
| Authenticated encryption | AES-256-GCM |
| Key derivation | HKDF pour dériver des clés |
| Perfect Forward Secrecy | Rotation des clés de session |
| Zero-knowledge server | Le serveur ne déchiffre rien |
| Replay attacks | Nonces uniques + timestamps |
| MITM protection | Key fingerprints + Ed25519 |

---

## ⚠️ Pièges à éviter (erreurs classiques)

```python
# ❌ JAMAIS : réutiliser un nonce avec la même clé
nonce = b'\x00' * 12  # FAUX

# ✅ Toujours : nonce aléatoire et unique
nonce = os.urandom(12)

# ❌ JAMAIS : stocker la clé privée côté serveur
# La clé privée ne quitte JAMAIS le client

# ❌ JAMAIS : utiliser ECB mode
# ✅ Utiliser GCM (authentifié) ou CTR

# ❌ JAMAIS : comparer des hashes avec ==
# ✅ Utiliser hmac.compare_digest()
```

---

## 📚 Ressources recommandées

- [cryptography.io](https://cryptography.io) — lib Python PyCA
- [Web Crypto API MDN](https://developer.mozilla.org/en-US/docs/Web/API/Web_Crypto_API)
- [Signal Protocol](https://signal.org/docs/) — inspiration pour aller plus loin
- [Cryptopals Challenges](https://cryptopals.com/) — exercices crypto pratiques
- RFC 7748 — Spécification X25519
