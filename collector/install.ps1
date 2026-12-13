param(
    [string]$Database,
    [string]$InstallRoot,
    [switch]$Shared,
    [string]$Python,
    [switch]$AutoStart
)
chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
$ErrorActionPreference = 'Stop'
if ($Shared -and ($Database -or $AutoStart)) {
    throw '共享模式请使用 setup.ps1 配置登录自启动，不需要本地数据库。'
}
if (-not $InstallRoot) {
    $folderName = if ($Shared) { 'ToolStack/SharedCollector' } else { 'ToolStack/Collector' }
    $InstallRoot = Join-Path ([Environment]::GetFolderPath('LocalApplicationData')) $folderName
}
if (-not $Shared -and -not $Database) { $Database = Join-Path (Split-Path -Parent $PSScriptRoot) 'catalog.sqlite' }
$destination = [IO.Path]::GetFullPath($InstallRoot)
if (!$Python) { $Python = (Get-Command python -CommandType Application -ErrorAction Stop | Select-Object -First 1).Source }
$probe = [Net.Sockets.TcpClient]::new()
try {
    $occupied = $probe.ConnectAsync('127.0.0.1', 7331).Wait(800)
} catch {
    $occupied = $false
} finally {
    $probe.Dispose()
}
if ($occupied) { throw '7331 正在使用。停止已有采集器后再安装或更新。' }
$source = [IO.Path]::GetFullPath($PSScriptRoot)
if ($source -ieq $destination -or $destination.StartsWith($source.TrimEnd('\') + '\', [StringComparison]::OrdinalIgnoreCase)) {
    throw '请选择源码目录之外的安装目录。'
}
$configPath = Join-Path $destination 'collector.json'
if ($Shared) {
    $modeOptions = @('--shared')
} else {
    $modeOptions = @('--db', (Resolve-Path -LiteralPath $Database).Path)
}
& $python -X utf8 (Join-Path $source 'receiver.py') setup --config $configPath @modeOptions
if ($LASTEXITCODE) { throw '未能创建或读取采集器配置。请核对安装模式；本地模式需要先启动网站初始化数据。' }

$extensionDir = Join-Path $destination 'extension'
New-Item -ItemType Directory -Path $extensionDir -Force | Out-Null
foreach ($name in 'receiver.py','shared_queue.py','capture.py','processor.py','stars.py','requirements-capture.txt','config.ps1','start.ps1','start.cmd','check.cmd','LICENSE.xiaoer') {
    Copy-Item -LiteralPath (Join-Path $source $name) -Destination (Join-Path $destination $name) -Force
}
foreach ($name in 'manifest.json','background.js','options.html','options.js','options.css','toast.svg','toast16.png','toast32.png','toast48.png','toast128.png') {
    Copy-Item -LiteralPath (Join-Path $source ('extension/' + $name)) -Destination (Join-Path $extensionDir $name) -Force
}
if ($Shared) {
    # 扩展只能读取安装时生成的本机配对密钥，不包含项目凭据或模型配置。
    $pairing = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
    $localPair = @{pairingKey=$pairing.pairingKey} | ConvertTo-Json -Compress
    [IO.File]::WriteAllText((Join-Path $extensionDir 'collector.json'), $localPair, [Text.UTF8Encoding]::new($false))
}
if ($AutoStart) {
    $pythonw = Join-Path (Split-Path -Parent $python) 'pythonw.exe'
    if (-not (Test-Path -LiteralPath $pythonw -PathType Leaf)) {
        throw '当前 Python 缺少 pythonw.exe，采集器文件已准备，请使用 start.cmd 手动启动。'
    }
    $startup = [Environment]::GetFolderPath('Startup')
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut((Join-Path $startup 'ToolStack Collector.lnk'))
    $shortcut.TargetPath = $pythonw
    $shortcut.WorkingDirectory = $destination
    $shortcut.Arguments = '-X utf8 "' + (Join-Path $destination 'receiver.py') + '" serve --config "' + $configPath + '"'
    $shortcut.Save()
}
Write-Output "本机采集器目录：$destination"
Write-Output "浏览器扩展目录：$extensionDir"
if (!$Shared) { Write-Output "扩展配对文件：$configPath" }
