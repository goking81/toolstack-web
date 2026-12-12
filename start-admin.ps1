chcp 65001 > $null
[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new()
Set-Location -LiteralPath $PSScriptRoot
$toolstackAdminPassword = Read-Host '设置本次预览的管理员口令（12 到 128 个字符）' -MaskInput
if ($toolstackAdminPassword.Length -lt 12 -or $toolstackAdminPassword.Length -gt 128) {
    Write-Error '管理员口令长度必须为 12 到 128 个字符。'
    exit 1
}
try {
    $env:TOOLSTACK_ADMIN_PASSWORD = $toolstackAdminPassword
    $env:TOOLSTACK_PORT = '8031'
    Write-Host '管理入口：http://127.0.0.1:8031/admin'
    node server.cjs
} finally {
    Remove-Item Env:TOOLSTACK_ADMIN_PASSWORD -ErrorAction SilentlyContinue
    Remove-Item Env:TOOLSTACK_PORT -ErrorAction SilentlyContinue
    $toolstackAdminPassword = $null
}
