@echo off
REM Secure Chat E2E — one-click launcher (Windows)
REM Démarre le backend (FastAPI) + le frontend (Vite) dans deux fenêtres séparées.

setlocal
set "ROOT=%~dp0"
set "BACKEND=%ROOT%backend"
set "FRONTEND=%ROOT%frontend"
set "PYEXE=%BACKEND%\venv\Scripts\python.exe"

if not exist "%PYEXE%" (
  echo [!] venv backend introuvable.
  echo     Crée-le d'abord :  python -m venv backend\venv
  echo                        backend\venv\Scripts\pip install -r backend\requirements.txt
  pause
  exit /b 1
)

if not exist "%FRONTEND%\node_modules" (
  echo [!] node_modules frontend introuvable.
  echo     Lance d'abord :  cd frontend ^&^& npm install
  pause
  exit /b 1
)

echo [*] Démarrage backend  → http://localhost:8000
start "secure-chat backend"  cmd /k ""%PYEXE%" -m uvicorn main:app --reload --port 8000 --app-dir "%BACKEND%""

echo [*] Démarrage frontend → http://localhost:5173
start "secure-chat frontend" cmd /k "cd /d "%FRONTEND%" && npm run dev"

echo [OK] Les deux serveurs sont lancés dans des fenêtres séparées.
echo      Ouvre http://localhost:5173 dans ton navigateur.
endlocal
