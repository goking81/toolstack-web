param([switch]$Process, [switch]$StarsOnly, [switch]$Once, [switch]$Check, [switch]$Verify)

chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'config.ps1')
$configPath = Join-Path $PSScriptRoot 'collector.json'
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
if (@($Process,$StarsOnly,$Once,$Check,$Verify).Where({ $_.IsPresent }).Count -gt 1) { throw '每次只能选择一种运行模式。' }
$worker = $Process -or $StarsOnly -or $Once
$deviceFile = Join-Path $PSScriptRoot 'device.dpapi'
$device = if (Test-Path -LiteralPath $deviceFile) { Read-ToolStackConfig $deviceFile }
$python = if ($device) { $device.python } else { 'python' }
$combined = $device.mode -eq 'Full' -and !$worker -and !$Check -and !$Verify
if (($device -or $worker) -and $config.mode -ne 'shared') { throw '当前安装不是共享模式。' }
if ($device -and !(Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Python 环境已变化，请重新运行安装向导。' }

# 只在当前进程提供设备与模型配置，退出时恢复调用者原来的环境。
$saved = @{}
function Set-ToolStackVariable([string]$Name, [string]$Value) {
    if (!$Value) { throw '采集配置缺失。' }
    $saved[$Name] = [Environment]::GetEnvironmentVariable($Name, 'Process')
    [Environment]::SetEnvironmentVariable($Name,$Value,'Process')
}
try {
    if ($config.mode -eq 'shared') {
        $prompts = [ordered]@{
            TOOLSTACK_SUPABASE_URL='Supabase 项目地址'
            TOOLSTACK_SUPABASE_PUBLISHABLE_KEY='Supabase publishable key'
            TOOLSTACK_COLLECTOR_EMAIL='这台电脑的采集账号'
            TOOLSTACK_COLLECTOR_PASSWORD='采集账号口令'
        }
        if ($device) {
            Set-ToolStackVariable TOOLSTACK_SUPABASE_URL $device.url
            Set-ToolStackVariable TOOLSTACK_SUPABASE_PUBLISHABLE_KEY $device.key
            Set-ToolStackVariable TOOLSTACK_COLLECTOR_EMAIL $device.email
            Set-ToolStackVariable TOOLSTACK_COLLECTOR_PASSWORD $device.password
        }
        if ($Process -or $Once -or $combined) {
            $modelFile = Join-Path $PSScriptRoot 'model-config.dpapi'
            $haveEnv = $env:TOOLSTACK_MODEL_BASE_URL -or $env:TOOLSTACK_MODEL_NAME -or $env:TOOLSTACK_MODEL_API_KEY
            if (($device -or !$haveEnv) -and (Test-Path -LiteralPath $modelFile)) {
                $model = Read-ToolStackConfig $modelFile
                Set-ToolStackVariable TOOLSTACK_MODEL_BASE_URL $model.baseUrl
                Set-ToolStackVariable TOOLSTACK_MODEL_NAME $model.model
                Set-ToolStackVariable TOOLSTACK_MODEL_API_KEY $model.apiKey
            } elseif ($combined) { throw '缺少完整模式的模型配置，请重新运行安装向导。' }
            elseif ($haveEnv) {
                $prompts['TOOLSTACK_MODEL_BASE_URL']='模型接口地址'
                $prompts['TOOLSTACK_MODEL_NAME']='模型名称'
                $prompts['TOOLSTACK_MODEL_API_KEY']='模型 API Key'
            } else {
                $prompts['TOOLSTACK_DEEPSEEK_API_KEY']='DeepSeek API Key'
                $prompts['TOOLSTACK_DEEPSEEK_MODEL']='DeepSeek 模型'
            }
        }
        foreach ($name in $prompts.Keys) {
            if ([Environment]::GetEnvironmentVariable($name,'Process')) { continue }
            $value = if ($name -match 'PASSWORD|API_KEY') { Read-Host $prompts[$name] -MaskInput } else { Read-Host $prompts[$name] }
            Set-ToolStackVariable $name $value
        }
    }
    if ($worker) {
        $extra = @(if ($Process) { '--watch' } elseif ($StarsOnly) { '--stars-only' })
        & $python -B -X utf8 (Join-Path $PSScriptRoot 'processor.py') @extra
    } else {
        $action = if ($Check) { 'check' } elseif ($Verify) { 'verify' } else { 'serve' }
        $extra = @(if ($combined) { '--process' })
        if ($device -and $action -eq 'serve') {
            Write-Host "ToolStack $($device.mode) · 请保持窗口开启，按 Ctrl+C 停止。"
            Write-Host '在 Chrome 或 Edge 中按 Alt+Shift+Z 收藏公开网页。'
        }
        & $python -B -X utf8 (Join-Path $PSScriptRoot 'receiver.py') $action --config $configPath @extra
    }
    exit $LASTEXITCODE
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
}
