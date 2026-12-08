@echo off
setlocal
powershell.exe -NoProfile -File "%~dp0deploy\public-platform.ps1" -Action status
exit /b %errorlevel%
