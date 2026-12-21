@echo off
chcp 65001 > nul
setlocal
set "PS7=%ProgramFiles%\PowerShell\7\pwsh.exe"
if not exist "%PS7%" set "PS7=pwsh.exe"
"%PS7%" -NoProfile -File "%~dp0start.ps1" -Background
if errorlevel 1 pause
