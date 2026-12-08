@echo off
setlocal
cd /d "%~dp0"
docker compose version >nul 2>nul
if errorlevel 1 (
  docker-compose.exe -f compose.yaml exec -T api python -m radar.mcp_server
) else (
  docker compose -f compose.yaml exec -T api python -m radar.mcp_server
)
exit /b %errorlevel%
