param([switch]$Process, [switch]$StarsOnly, [switch]$Once)

chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
$configPath = Join-Path $PSScriptRoot 'collector.json'
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
$processorRequested = $Process -or $StarsOnly -or $Once
if ($processorRequested -and $config.mode -ne 'shared') { throw '请从共享采集安装目录启动处理器。' }
if (@($Process, $StarsOnly, $Once).Where({ $_.IsPresent }).Count -gt 1) {
    throw '请选择持续处理、处理一次或仅同步 Stars。'
}
$prompted = @()
try {
    if ($config.mode -eq 'shared') {
        $prompts = [ordered]@{
            TOOLSTACK_SUPABASE_URL = 'Supabase 项目地址'
            TOOLSTACK_SUPABASE_PUBLISHABLE_KEY = 'Supabase publishable key'
            TOOLSTACK_COLLECTOR_EMAIL = '这台电脑的采集账号'
            TOOLSTACK_COLLECTOR_PASSWORD = '采集账号口令'
        }
        if ($Process -or $Once) {
            $modelFile = Join-Path $PSScriptRoot 'model-config.dpapi'
            $modelVars = 'TOOLSTACK_MODEL_BASE_URL','TOOLSTACK_MODEL_NAME','TOOLSTACK_MODEL_API_KEY'
            if (-not ($modelVars | Where-Object { [Environment]::GetEnvironmentVariable($_, 'Process') }) -and
                (Test-Path -LiteralPath $modelFile -PathType Leaf)) {
                $protected = (Get-Content -LiteralPath $modelFile -Encoding UTF8 -Raw).Trim() | ConvertTo-SecureString
                try {
                    $modelConfig = [pscredential]::new('ToolStack', $protected).GetNetworkCredential().Password | ConvertFrom-Json -ErrorAction Stop
                    if (-not $modelConfig.baseUrl -or -not $modelConfig.model -or -not $modelConfig.apiKey) {
                        throw '本机的加密模型配置不完整。'
                    }
                    foreach ($setting in @{TOOLSTACK_MODEL_BASE_URL=$modelConfig.baseUrl;
                        TOOLSTACK_MODEL_NAME=$modelConfig.model;TOOLSTACK_MODEL_API_KEY=$modelConfig.apiKey}.GetEnumerator()) {
                        [Environment]::SetEnvironmentVariable($setting.Key, $setting.Value, 'Process')
                        $prompted += $setting.Key
                    }
                } finally {
                    $modelConfig = $null
                    $protected.Dispose()
                }
            }
            if ($modelVars | Where-Object { [Environment]::GetEnvironmentVariable($_, 'Process') }) {
                $prompts['TOOLSTACK_MODEL_BASE_URL'] = '模型接口地址'
                $prompts['TOOLSTACK_MODEL_NAME'] = '模型名称'
                $prompts['TOOLSTACK_MODEL_API_KEY'] = '模型 API Key'
            } else {
                $prompts['TOOLSTACK_DEEPSEEK_API_KEY'] = 'DeepSeek API Key'
                $prompts['TOOLSTACK_DEEPSEEK_MODEL'] = 'DeepSeek 模型'
            }
        }
        foreach ($name in $prompts.Keys) {
            if ([Environment]::GetEnvironmentVariable($name, 'Process')) { continue }
            $value = if ($name -in 'TOOLSTACK_COLLECTOR_PASSWORD','TOOLSTACK_DEEPSEEK_API_KEY','TOOLSTACK_MODEL_API_KEY') {
                Read-Host $prompts[$name] -MaskInput
            } else { Read-Host $prompts[$name] }
            if (-not $value) { throw '共享采集配置缺失。' }
            [Environment]::SetEnvironmentVariable($name, $value, 'Process')
            $prompted += $name
            $value = $null
        }
    }
    if ($processorRequested) {
        $processorArgs = @(if ($Process) { '--watch' } elseif ($StarsOnly) { '--stars-only' })
        python -B -X utf8 (Join-Path $PSScriptRoot 'processor.py') @processorArgs
    } else {
        python -X utf8 (Join-Path $PSScriptRoot 'receiver.py') serve --config $configPath
    }
    exit $LASTEXITCODE
} finally {
    foreach ($name in $prompted) { [Environment]::SetEnvironmentVariable($name, $null, 'Process') }
}
