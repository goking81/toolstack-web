# 由 supabase/device_smoke.mjs 在隔离测试项目中调用。只把站点请求转发给回环测试端口。
param([int]$Port, [string]$InstallRoot, [ValidateSet('Lite','Full')]$Mode)
chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
if (!$Port -or !$InstallRoot -or (Test-Path -LiteralPath $InstallRoot)) { throw '需要测试端口与空目录。' }
$source = if ($env:TOOLSTACK_TEST_PACKAGE) { $env:TOOLSTACK_TEST_PACKAGE } else { $PSScriptRoot }
$setup = Join-Path $source 'setup.ps1'
function Read-Host($Prompt,[switch]$MaskInput) {
    if ($Prompt -like '粘贴一次性授权码*' -and $MaskInput) { return [Console]::ReadLine() }
    if ($Prompt -like '选择模式*默认 1*') { return '' }
    if ($Prompt -eq 'Qwen 接口地址') { return 'https://model.example/v1/models/' }
    if ($Prompt -like '输入 model.example *' -and $MaskInput) { return 'fixture-only' }
    if ($Prompt -like '模型名*') { return '' }
    throw '非预期的交互'
}
function Invoke-RestMethod($Uri) {
    if ($Uri -ne 'https://model.example/v1/models') { throw '未知模型地址' }
    @{data=@(@{id='Qwen3.8'},@{id='Qwen4.0'})}
}
function Invoke-WebRequest($Uri,$Body,$Method,$ContentType,$MaximumRedirection) {
    if ($Uri -ne 'https://tools.example/api/setup/activate' -or $Method -ne 'Post' -or $MaximumRedirection -ne 0) {
        throw '未知授权请求'
    }
    Microsoft.PowerShell.Utility\Invoke-WebRequest -Method Post -Uri "http://127.0.0.1:$Port/api/setup/activate" -NoProxy -MaximumRedirection 0 -ContentType $ContentType -Body $Body
}
$options = if ($Mode -eq 'Lite') { @{ Mode='Lite' } } else { @{} }
& $setup @options -InstallRoot $InstallRoot -Site 'https://tools.example' -NoStart
if ($LASTEXITCODE) { throw '安装失败' }
. (Join-Path $InstallRoot 'config.ps1')
# 快捷方式只写入临时测试目录，不能影响当前用户真正的登录启动。
Set-ToolStackStartup $InstallRoot $InstallRoot
Set-ToolStackStartup $InstallRoot $InstallRoot
$deviceFile = Join-Path $InstallRoot 'device.dpapi'
$device = Read-ToolStackConfig $deviceFile
if ($device.mode -ne $Mode -or $device.password.Length -ne 64) { throw '设备配置不正确' }
if ((Get-Content -LiteralPath $deviceFile -Encoding UTF8 -Raw).Contains($device.password)) { throw '设备信息未加密' }
if ($Mode -eq 'Full') {
    $model = Read-ToolStackConfig (Join-Path $InstallRoot 'model-config.dpapi')
    if ($model.model -ne 'Qwen4.0' -or $model.baseUrl -ne 'https://model.example/v1') { throw '模型选择或地址不正确' }
} elseif (Test-Path -LiteralPath (Join-Path $InstallRoot '.venv')) { throw '轻量模式不应安装浏览器' }
$pairFile = Join-Path $InstallRoot 'extension/collector.json'
$pair = Get-Content -LiteralPath $pairFile -Encoding UTF8 -Raw | ConvertFrom-Json -AsHashtable
if ($pair.Count -ne 1 -or $pair.pairingKey -cnotmatch '^[a-f0-9]{64}$') { throw '扩展只应收到配对密钥' }
$original = (Get-FileHash -LiteralPath $pairFile).Hash
& (Join-Path $source 'update.ps1') -InstallRoot $InstallRoot
if ($LASTEXITCODE -or $original -ne (Get-FileHash -LiteralPath $pairFile).Hash) { throw '升级未保留配对' }
& (Join-Path $InstallRoot 'start.ps1') -Verify
if ($LASTEXITCODE -or (Read-ToolStackConfig $deviceFile).password -cne $device.password) { throw '升级未保留授权' }
Write-Host 'Windows 安装、加密凭据、自动配对文件、升级后登录检查通过。'
