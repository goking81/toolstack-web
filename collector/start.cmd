@echo off
chcp 65001 > nul
pwsh -NoProfile -File "%~dp0start.ps1"
pause
