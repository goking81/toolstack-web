@echo off
chcp 65001 > nul
pwsh.exe -NoProfile -File "%~dp0start.ps1" -Check
pause
