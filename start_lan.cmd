@echo off
rem 局域网真机访问：监听 0.0.0.0:8765，供同一 Wi-Fi 下手机访问
cd /d %~dp0
echo Starting KnowAnchor on 0.0.0.0:8765 (LAN). Open http://<your-LAN-IP>:8765/mobile on phone.
.venv\Scripts\python.exe -m uvicorn backend.app.main:app --host 0.0.0.0 --port 8765
