param(
    [string]$InstallRoot
)
chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
if (!$InstallRoot) {
    $installs = @('Windows','SharedCollector','Collector' |
        ForEach-Object { Join-Path $env:LOCALAPPDATA "ToolStack/$_" } |
        Where-Object { Test-Path -LiteralPath (Join-Path $_ 'collector.json') -PathType Leaf })
    if ($installs.Count -ne 1) { throw '未找到唯一的旧安装。请用 -InstallRoot 指定原安装目录。' }
    $InstallRoot = $installs[0]
}
$configPath = Join-Path $InstallRoot 'collector.json'
if (-not (Test-Path -LiteralPath $configPath -PathType Leaf)) { throw '未找到已有安装，请先运行 install.ps1。' }
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
$modeOptions = if ($config.mode -eq 'shared') { @{ Shared = $true } } else { @{ Database = $config.database } }
$device = Join-Path $InstallRoot 'device.dpapi'
if (Test-Path -LiteralPath $device) {
    . (Join-Path $PSScriptRoot 'config.ps1')
    $modeOptions.Python = (Read-ToolStackConfig $device).python
}
& (Join-Path $PSScriptRoot 'install.ps1') -InstallRoot $InstallRoot @modeOptions
Write-Output '更新文件已复制。请在浏览器扩展页面点击重新加载，然后重启采集器。'
