# Secure Chat E2E

Messagerie chiffree bout-en-bout:
- Backend: FastAPI + SQLAlchemy + JWT + bcrypt
- Frontend: SPA HTML/Tailwind/JS servie par Vite

## Structure

```text
New_Projet/
|-- backend/
|   |-- main.py
|   |-- auth.py
|   |-- database.py
|   |-- models.py
|   |-- schemas.py
|   |-- requirements.txt
|   `-- secure_chat.db
|-- frontend/
|   |-- index.html
|   |-- package.json
|   |-- vite.config.js
|   |-- src/
|   |   `-- main.js
|   `-- node_modules/
|-- package.json
`-- README.md
```

## Installation

### Backend

```bash
cd backend
pip install -r requirements.txt
```

### Frontend

```bash
cd frontend
npm install
```

## Lancement

### 1) Demarrer le backend

```bash
cd backend
uvicorn main:app --reload --port 8000
```

Ou depuis la racine:

```bash
npm run dev:backend
```

### 2) Demarrer le frontend avec npm run dev

Depuis la racine du projet:

```bash
npm run dev
```

Ou directement depuis `frontend/`:

```bash
npm run dev
```

Le frontend sera disponible sur `http://localhost:5173`.

Si `http://localhost:5173` renvoie un `404`, c'est souvent qu'un autre service tourne deja sur ce port.
Dans ce projet, Vite est en `strictPort`, donc il echoue explicitement si 5173 est pris.
Regarde l'output terminal de `npm run dev` et libere le port 5173 avant de relancer.

## Option securite backend

Pour la cle JWT:

- Linux/macOS: `export SECRET_KEY="une-cle-secrete-longue"`
- Windows PowerShell: `$env:SECRET_KEY="une-cle-secrete-longue"`

## Notes

- La cle privee reste dans le navigateur (jamais envoyee au serveur).
- Les messages stockes en base sont chiffres.
- API frontend par defaut: `http://localhost:8000`.
- Si besoin: `localStorage.setItem('api_base', 'http://localhost:8000')`.

## Depannage WSL (Rollup optionnel manquant)

Si `npm run dev` affiche une erreur du type `Cannot find module @rollup/rollup-linux-x64-gnu`:

```bash
cd frontend
rm -rf node_modules package-lock.json
npm install
npm run dev
```

Le projet contient aussi un script automatique (`predev`) qui tente d'installer le binaire Rollup natif manquant avant de lancer Vite.
