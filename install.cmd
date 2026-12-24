@echo off
cd /d "%~dp0"
if not exist .venv\Scripts\python.exe (
  if exist "D:\scoop\apps\python\current\python.exe" (
    "D:\scoop\apps\python\current\python.exe" -m venv .venv || exit /b 1
  ) else (
    py -3 -m venv .venv || python -m venv .venv || exit /b 1
  )
)
.venv\Scripts\python.exe -m pip install -r backend\requirements.txt || exit /b 1
call npm.cmd --prefix frontend install --no-audit --no-fund || exit /b 1
call npm.cmd --prefix frontend run build
