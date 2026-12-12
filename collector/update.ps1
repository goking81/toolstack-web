param(
    [string]$InstallRoot = (Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) 'ToolStack/Collector')
)
chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $InstallRoot 'collector.json'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw '未找到已有安装，请先运行 install.ps1。' }
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
$modeOptions = if ($config.mode -eq 'shared') { @{ Shared = $true } } else { @{ Database = $config.database } }
& (Join-Path $PSScriptRoot 'install.ps1') -InstallRoot $InstallRoot @modeOptions
Write-Output '更新文件已复制。请在浏览器扩展页面点击重新加载，然后重启采集器。'
