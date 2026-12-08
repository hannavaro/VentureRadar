@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0deploy\public-platform.ps1" -Action stop
exit /b %errorlevel%
