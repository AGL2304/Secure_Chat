# Secure Chat E2E - one-click launcher (PowerShell)
# Lance backend + frontend dans deux fenetres separees.

$root     = $PSScriptRoot
$backend  = Join-Path $root 'backend'
$frontend = Join-Path $root 'frontend'
$pyExe    = Join-Path $backend 'venv\Scripts\python.exe'

if (-not (Test-Path $pyExe)) {
    Write-Host "[!] venv backend introuvable a $pyExe" -ForegroundColor Red
    Write-Host "    Cree-le :  python -m venv backend\venv"
    Write-Host "               backend\venv\Scripts\pip install -r backend\requirements.txt"
    exit 1
}
if (-not (Test-Path (Join-Path $frontend 'node_modules'))) {
    Write-Host "[!] node_modules frontend introuvable." -ForegroundColor Red
    Write-Host "    Lance :  cd frontend; npm install"
    exit 1
}

Write-Host '[*] Demarrage backend  -> http://localhost:8000' -ForegroundColor Cyan
Start-Process -FilePath 'cmd.exe' -ArgumentList @(
    '/k', "`"$pyExe`" -m uvicorn main:app --reload --port 8000 --app-dir `"$backend`""
) -WorkingDirectory $backend

Write-Host '[*] Demarrage frontend -> http://localhost:5173' -ForegroundColor Cyan
Start-Process -FilePath 'cmd.exe' -ArgumentList @(
    '/k', 'npm run dev'
) -WorkingDirectory $frontend

Write-Host '[OK] Backend + frontend lances. Ouvre http://localhost:5173' -ForegroundColor Green
