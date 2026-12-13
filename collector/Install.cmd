@echo off
setlocal
chcp 65001 > nul
set "SETUP=%~dp0collector\setup.ps1"
if not exist "%SETUP%" set "SETUP=%~dp0setup.ps1"
if not exist "%SETUP%" (
  echo 请先右键压缩包，选择「全部解压」，再运行 Install.cmd。
  pause
  exit /b 1
)
set "PS7=%ProgramFiles%\PowerShell\7\pwsh.exe"
if exist "%PS7%" goto start
where pwsh.exe > nul 2>&1
if not errorlevel 1 (
  set "PS7=pwsh.exe"
  goto start
)
echo 土司安装向导需要 PowerShell 7。
where winget.exe > nul 2>&1
if errorlevel 1 goto missing
choice /c YN /n /m "使用 WinGet 安装微软 PowerShell 7？[Y/N] "
if errorlevel 2 goto missing
winget.exe install --id Microsoft.PowerShell --exact --source winget
if not exist "%PS7%" goto missing
:start
"%PS7%" -NoProfile -File "%SETUP%"
if errorlevel 1 goto failed
exit /b 0
:missing
echo 请安装 PowerShell 7 后重开此向导。https://aka.ms/powershell
:failed
echo 安装未完成，请查看上方提示。若 Windows 阻止运行，请先核验下载来源与压缩包，参阅 collector 里的 README.md。
pause
exit /b 1
