@echo off
setlocal
cd /d "%~dp0"
if not defined COMPOSE_PARALLEL_LIMIT set COMPOSE_PARALLEL_LIMIT=1
docker compose version >nul 2>nul
if errorlevel 1 (
  docker-compose.exe -f compose.yaml up --build --wait
) else (
  docker compose -f compose.yaml up --build --wait
)
if errorlevel 1 exit /b 1
echo VentureRadar is ready. The default address is http://127.0.0.1:3210/
exit /b 0
