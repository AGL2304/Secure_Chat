# Changelog

Toutes les modifications notables de ce projet sont documentées ici.
Format basé sur [Keep a Changelog](https://keepachangelog.com/fr/1.1.0/) ;
versioning [SemVer](https://semver.org/lang/fr/).

## [1.3.0] - 2026-05-23

Audit complet, correctifs critiques, amélioration UI/UX et ajout d'une suite de tests.

### 🐛 Corrigé (Frontend — critiques)

- **`scrollBottom()` cassé** — la signature de la fonction avait été perdue : un corps orphelin
  `const list = ...; list.scrollTop = ...; }` faisait échouer le parsing de tout le `main.js`.
  La fonction est restaurée et accompagnée de `hideScrollButton` / `showScrollButton` /
  `isNearBottom` pour ne pas casser la position de lecture quand un nouveau message arrive.
- **`saveUsername()` : re-keying des clés locales erroné** — le code copiait `privkey_${newUsername}`
  vers `privkey_${data.username}` (deux fois le nouveau nom) et lisait `state.username` *après*
  l'avoir écrasé. Les clés ECDH étaient orphelines après changement de pseudo. Le re-keying est
  maintenant fait *avant* la mise à jour du state, et l'ancien slot est nettoyé.
- **`loadOlderMessages()` no-op** — l'ancien code réassignait `state.msgSkip` à lui-même.
  Simplifié pour appeler directement `loadMessages(true)`.
- **`Notification.permission` au chargement du module** — provoquait un `ReferenceError` sur
  les navigateurs sans API Notification. Toutes les accesses passent maintenant par
  `typeof Notification !== 'undefined'`.

### 🐛 Corrigé (Backend — sécurité)

- **CORS trop permissif** — `allow_origins=["*"]` est restreint aux origines de dev locales
  (`localhost:5173`, `127.0.0.1:5173`, ports preview Vite). Personnalisable via la variable
  d'environnement `ALLOWED_ORIGINS` (CSV, ou `*` pour tout autoriser explicitement).
- **`SECRET_KEY` par défaut silencieuse** — `auth.py` génère désormais une clé éphémère
  par-processus avec `secrets.token_urlsafe(64)` et émet un `RuntimeWarning` si la variable
  d'environnement `SECRET_KEY` n'est pas définie. Les tokens ne survivent plus aux redémarrages
  tant qu'une vraie clé n'est pas fournie — comportement attendu en production.
- **Allowed methods/headers restreints** — `allow_methods` et `allow_headers` n'utilisent plus
  `["*"]` ; uniquement les verbes et en-têtes effectivement utilisés.

### ✨ Ajouté (Backend)

- **`GET /messages/unread/all`** — retourne `{sender: count}` des messages reçus non lus
  (`status != "read"` et `is_deleted == 0`). Utilisé par le frontend pour les badges de contacts.
- **Test deps dans `requirements.txt`** — `pytest==8.3.3`, `httpx==0.27.2`.
- **Suite de tests `pytest`** (≈ 40 tests sous `backend/tests/`) :
  - `test_auth.py` : hash bcrypt, vérification, tokens JWT (round-trip, expiration, mauvaise sig).
  - `test_register_login.py` : inscription, login, validation Pydantic, accès protégés.
  - `test_keys_and_profile.py` : upload/fetch clé publique, changement username/password/avatar,
    invalidation du vieux token, collisions, formats avatar (emoji + data URL).
  - `test_messages.py` : envoi, pagination, count, suppression (autorisation), badge unread.
  - `conftest.py` : DB SQLite en mémoire isolée par test via `StaticPool`.
- **`pytest.ini`** — discovery + filtrage des warnings.

### ✨ Ajouté (Frontend — UX)

- **Badges de messages non lus** sur les contacts (récupérés via `/messages/unread/all`), avec
  re-tri automatique de la sidebar : non-lus en haut, puis contacts avec clé, puis ordre alpha.
- **Bouton flottant « scroll-to-bottom »** quand l'utilisateur a remonté l'historique et qu'un
  nouveau message arrive — pour ne plus perdre sa position de lecture.
- **Sidebar mobile rétractable** — bouton hamburger `≡` (visible < `md`), overlay semi-transparent,
  fermeture auto après sélection d'un contact.
- **Son de notification** discret (WebAudio, sinus 880 Hz / 180 ms) quand l'onglet est en
  arrière-plan et qu'un message arrive d'un autre contact.
- **Persistance du dernier contact** sélectionné (`localStorage.last_contact`), re-sélectionné
  automatiquement après reload.
- **Fermeture du modal Profil sur Escape**.

### 🛠 Outillage

- **`start.bat`** + **`start.ps1`** à la racine — lancent backend (uvicorn) et frontend (Vite)
  dans deux fenêtres séparées en un double-clic, après un sanity-check du venv et de `node_modules`.
- **`npm test`** / **`npm run test:backend`** au niveau racine → `pytest -v` dans `backend/`.
- Version bump : `1.2.0` → `1.3.0` (FastAPI app + root `package.json`).

### 📝 Notes de migration

Pour exécuter les tests :

```bash
cd backend
pip install -r requirements.txt   # installe pytest + httpx
pytest -v
```

En production, **toujours** définir `SECRET_KEY` :

```powershell
$env:SECRET_KEY = "une-cle-secrete-tres-longue-aleatoire"
```

Pour restreindre les origines CORS en prod :

```powershell
$env:ALLOWED_ORIGINS = "https://chat.example.com,https://www.example.com"
```

---

## [1.2.0] - antérieur

Version de référence avant l'audit. Fonctionnalités E2E (ECDH P-256 + AES-256-GCM),
messagerie temps réel via WebSocket, profil utilisateur, avatars, notes vocales,
indicateurs de frappe, accusés de réception, suppression douce des messages.
