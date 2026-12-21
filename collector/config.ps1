# 仅将当前 Windows 用户加密后的内容落盘，替换前先写完临时文件。
function Read-ToolStackConfig([string]$Path) {
    $encrypted = (Get-Content -Encoding UTF8 -LiteralPath $Path -Raw).Trim() | ConvertTo-SecureString
    try { [pscredential]::new('ToolStack', $encrypted).GetNetworkCredential().Password | ConvertFrom-Json }
    finally { $encrypted.Dispose() }
}
function Write-ToolStackConfig([string]$Path, $Value) {
    $tmp = Join-Path (Split-Path $Path) ([IO.Path]::GetRandomFileName())
    $secure = ConvertTo-SecureString -AsPlainText -Force ($Value | ConvertTo-Json -Compress)
    try {
        [IO.File]::WriteAllText($tmp, ($secure | ConvertFrom-SecureString), [Text.UTF8Encoding]::new($false))
        [IO.File]::Move($tmp, $Path, $true)
    } finally {
        $secure.Dispose()
        if (Test-Path -LiteralPath $tmp) { Remove-Item -LiteralPath $tmp }
    }
}

function Set-ToolStackStartup([string]$InstallRoot, [string]$StartupFolder = [Environment]::GetFolderPath('Startup')) {
    $shortcut = Join-Path $StartupFolder 'ToolStack Windows.lnk'
    $target = Join-Path $InstallRoot 'start.cmd'
    if (!(Test-Path -LiteralPath $target -PathType Leaf)) { throw '缺少启动文件。' }
    $shell = New-Object -ComObject WScript.Shell
    $link = $shell.CreateShortcut($shortcut)
    if ((Test-Path -LiteralPath $shortcut) -and ($link.TargetPath -ne $target -or $link.Arguments)) {
        throw '已有其他安装的启动项。请先在 shell:startup 核对 ToolStack Windows。'
    }
    $link.TargetPath = $target
    $link.WorkingDirectory = $InstallRoot
    $link.WindowStyle = 7
    $link.Description = 'ToolStack 土司 · 登录后在系统托盘启动采集器'
    $link.Save()
    $saved = $shell.CreateShortcut($shortcut)
    if ($saved.TargetPath -ne $target -or $saved.WindowStyle -ne 7 -or $saved.WorkingDirectory -ne $InstallRoot) {
        throw '快捷方式校验未通过。'
    }
}
