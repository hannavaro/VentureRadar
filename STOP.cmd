@echo off
setlocal
cd /d "%~dp0"
docker compose version >nul 2>nul
if errorlevel 1 (
  docker-compose.exe -f compose.yaml stop
) else (
  docker compose -f compose.yaml stop
)
