param(
    [ValidateSet('Lite','Full')][string]$Mode,
    [string]$InstallRoot = (Join-Path $env:LOCALAPPDATA 'ToolStack\Windows'),
    [string]$Site = 'https://toolstack.learnbox.cc',
    [switch]$Reauthorize,
    [switch]$ConfigureModel,
    [switch]$NoStart
)
chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'config.ps1')
$InstallRoot = [IO.Path]::GetFullPath($InstallRoot)
$devicePath = Join-Path $InstallRoot 'device.dpapi'
$modelPath = Join-Path $InstallRoot 'model-config.dpapi'
$device = if (Test-Path -LiteralPath $devicePath) { Read-ToolStackConfig $devicePath }
if ($device -and !$PSBoundParameters.ContainsKey('Site')) { $Site = $device.site }
function Get-ToolStackEndpoint([string]$Value) {
    $uri = [uri]$Value
    if (!$uri.IsAbsoluteUri -or $uri.Scheme -ne 'https' -or $uri.UserInfo -or $uri.Query -or $uri.Fragment) {
        throw '请使用完整的 HTTPS 地址，不要在地址里填写密码或密钥。'
    }
    $uri.AbsoluteUri.TrimEnd('/')
}
$Site = Get-ToolStackEndpoint $Site
if (([uri]$Site).AbsolutePath -ne '/' -or ($device -and $device.site -ne $Site)) {
    throw '请核对站点根地址。连接其他站点时请另选安装目录。'
}

function Find-ToolStackPython {
    $candidates = @((Join-Path $env:LOCALAPPDATA 'Programs\Python\Python312\python.exe'))
    if (Get-Command py.exe -ErrorAction SilentlyContinue) {
        $candidates += & py.exe -3.12 -c 'import sys; print(sys.executable)' 2>$null
    }
    $candidates += (Get-Command python.exe -All -ErrorAction SilentlyContinue).Source
    foreach ($item in $candidates) {
        if (!$item -or $item -like '*\Microsoft\WindowsApps\python.exe' -or !(Test-Path -LiteralPath $item -PathType Leaf)) { continue }
        & $item -I -c 'import sys; sys.exit(sys.version_info < (3, 10))' 2>$null
        if (!$LASTEXITCODE) { return $item }
    }
}

Write-Host 'ToolStack 土司   /   Windows 采集器' -ForegroundColor Green
Write-Host "站点 $Site"
if (!$Mode) {
    Write-Host '1  完整模式    收藏、截图和 Qwen 简介，需要模型接口与密钥'
    Write-Host '2  轻量模式    只收藏链接，由其他已开启的完整模式电脑处理'
    $default = if ($device.mode -eq 'Lite') { '2' } else { '1' }
    do { $choice = Read-Host "选择模式 [默认 $default]" } until ($choice -in '','1','2')
    $Mode = if (($choice ? $choice : $default) -eq '1') { 'Full' } else { 'Lite' }
}
Write-Host '[1/4] 检查 Python 和安装目录'
$python = Find-ToolStackPython
if (!$python) {
    if (!(Get-Command winget.exe -ErrorAction SilentlyContinue) -or
        (Read-Host '需要 Python 3.12，使用 WinGet 为当前用户安装？[y/N]') -ne 'y') {
        throw '请安装 Python 3.12 后重新运行安装向导。https://www.python.org/downloads/windows/'
    }
    & winget.exe install --exact --id Python.Python.3.12 --source winget --scope user
    $python = Find-ToolStackPython
    if (!$python) { throw '未找到 Python，请检查安装结果并重新打开安装向导。' }
}
& (Join-Path $PSScriptRoot 'install.ps1') -Shared -InstallRoot $InstallRoot -Python $python
if ($LASTEXITCODE) { throw '文件准备失败。' }

Write-Host '[2/4] 准备采集环境'
if ($Mode -eq 'Full') {
    $venv = Join-Path $InstallRoot '.venv'
    $runtime = Join-Path $venv 'Scripts\python.exe'
    if (!(Test-Path -LiteralPath $runtime)) {
        & $python -I -m venv $venv
        if ($LASTEXITCODE) { throw '无法建立独立的 Python 环境。' }
    }
    $python = $runtime
    & $python -X utf8 -m pip install --disable-pip-version-check -r (Join-Path $InstallRoot 'requirements-capture.txt')
    if ($LASTEXITCODE) { throw '截图依赖安装失败，请检查网络后重试，或选择轻量模式。' }
    & $python -m playwright install chromium --only-shell
    if ($LASTEXITCODE) { throw 'Chromium 安装失败，请检查网络后重试，或选择轻量模式。' }
    if ($ConfigureModel -or !(Test-Path -LiteralPath $modelPath)) {
        Write-Host '仅在本机保存模型配置。填写兼容 OpenAI 的服务地址，通常以 /v1 结尾。'
        $base = (Get-ToolStackEndpoint (Read-Host 'Qwen 接口地址').Trim()) -replace '/models$',''
        $apiKey = Read-Host "输入 $(([uri]$base).Host) 的模型密钥" -MaskInput
        if (!$apiKey) { throw '缺少模型密钥。' }
        $names = @()
        try {
            $models = Invoke-RestMethod -Uri "$base/models" -Headers @{Authorization="Bearer $apiKey"} -TimeoutSec 12 -MaximumRedirection 0
            $names = @($models.data.id | Where-Object { $_ -is [string] -and $_ -match '^[a-zA-Z0-9_./:+-]{1,150}$' } | Select-Object -First 30)
        } catch {
            if ([int]$_.Exception.Response.StatusCode -in 401,403) { throw '模型服务拒绝密钥，请核对后重试。' }
            Write-Host '服务未返回模型列表，可手动填写模型名。'
        }
        $preferred = $names | Where-Object { $_ -match 'qwen[-_ .]?4(?!\d)' } | Select-Object -First 1
        if (!$preferred) { $preferred = $names | Where-Object { $_ -match 'qwen' } | Select-Object -First 1 }
        if (!$preferred -and $names.Count) { $preferred = $names[0] }
        if ($names.Count) { Write-Host ($names -join '  /  ') }
        $model = (Read-Host "模型名 [默认 $preferred]").Trim()
        if (!$model) { $model = $preferred }
        if (!$model) { throw '缺少模型名。' }
        Write-ToolStackConfig $modelPath @{baseUrl=$base; model=$model; apiKey=$apiKey}
        $apiKey=$null
    }
} else { Write-Host '轻量模式无需截图浏览器和模型密钥。' }

Write-Host '[3/4] 连接资源库'
if (!$device -or $Reauthorize) {
    Write-Host "在 $Site/admin#devices 登录，填写设备名称并生成一次性授权码。"
    if (!$NoStart) {
        try { Start-Process -FilePath "$Site/admin#devices" }
        catch { Write-Host '请在浏览器手动打开上方地址。' }
    }
    $code = (Read-Host '粘贴一次性授权码（不要输入管理员口令）' -MaskInput).Trim()
    if ($code -cnotmatch '^[A-Za-z0-9_-]{40,128}$') { throw '请复制完整授权码后再试。' }
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    $body = @{code=$code;password=$password} | ConvertTo-Json -Compress
    try {
        $reply = Invoke-WebRequest -Method Post -Uri "$Site/api/setup/activate" -ContentType 'application/json' -Body $body -TimeoutSec 40 -MaximumRedirection 0 -SkipHttpErrorCheck
    } catch { throw '暂时无法连接站点，请检查网络。如授权码已使用，请停用本次登记后重试。' }
    if ($reply.StatusCode -ne 200) { throw "授权未完成 (HTTP $($reply.StatusCode))。请核对授权码、有效期和设备状态。" }
    $identity = $reply.Content | ConvertFrom-Json
    $url = Get-ToolStackEndpoint $identity.url
    if (([uri]$url).AbsolutePath -ne '/' -or $identity.key -cnotmatch '^sb_publishable_[A-Za-z0-9_-]+$' -or
        $identity.email -cnotmatch '^win-[0-9a-f-]{36}@toolstack\.example$') { throw '站点返回的设备信息不完整。' }
    $device = [pscustomobject]@{url=$url;key=$identity.key;email=$identity.email;password=$password;site=$Site;mode=$Mode;python=$python}
}
$device.mode = $Mode
$device.python = $python
Write-ToolStackConfig $devicePath $device
& (Join-Path $InstallRoot 'start.ps1') -Verify
if ($LASTEXITCODE) { throw '设备资料已保存，请检查网络或后台授权后重试。' }

Write-Host '[4/4] 设置启动与浏览器扩展'
$extension = Join-Path $InstallRoot 'extension'
Write-Host "Chrome 打开 chrome://extensions/，Edge 打开 edge://extensions/。"
Write-Host '开启开发者模式，选择「加载已解压的扩展」，选中此文件夹。'
Write-Host $extension -ForegroundColor Green
Write-Host '已经加载过同一目录时，点击扩展卡片的“重新加载”。'
if (!$NoStart) {
    $shortcut = Join-Path ([Environment]::GetFolderPath('Startup')) 'ToolStack Windows.lnk'
    $existing = Test-Path -LiteralPath $shortcut
    if (!$existing) {
        do { $auto = (Read-Host '登录 Windows 后在系统托盘启动采集器？回车确认，输入 N 跳过 [Y/n]').Trim() } until ($auto -in '','y','n')
    }
    if ($existing -or $auto -ne 'n') {
        try {
            Set-ToolStackStartup $InstallRoot
            Write-Host '已核对登录启动项。可在 shell:startup 中移除 ToolStack Windows。'
        } catch { Write-Warning "未能设置登录启动，可手动启动。$($_.Exception.Message)" }
    }
    Write-Host '以后需要手动启动时，双击安装目录中的 start.cmd。'
    Invoke-Item -LiteralPath $InstallRoot
    & (Join-Path $InstallRoot 'start.ps1') -Background
    exit $LASTEXITCODE
}
