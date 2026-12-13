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
