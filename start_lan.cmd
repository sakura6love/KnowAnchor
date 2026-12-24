@echo off
setlocal
pushd "%~dp0"
echo Starting KnowAnchor on 0.0.0.0:8765 (LAN). Open http://YOUR-LAN-IP:8765/mobile on phone.
".venv\Scripts\python.exe" -m uvicorn backend.app.main:app --host 0.0.0.0 --port 8765
popd
endlocal
