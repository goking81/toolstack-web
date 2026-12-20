# 站长只需为站点执行一次。新设备通过浏览器生成的一次性授权码激活。
param(
    [Parameter(Mandatory)][ValidatePattern('^[a-z0-9]([a-z0-9-]{0,37}[a-z0-9])?$')][string]$Login,
    [switch]$AdminLogin,
    [string]$WranglerJs
)
chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
$site = (Get-Content -LiteralPath (Join-Path $PSScriptRoot 'wrangler.jsonc') -Encoding UTF8 -Raw | ConvertFrom-Json).vars.TOOLSTACK_PUBLIC_ORIGIN
if ($site -cnotmatch '^https://[a-z0-9.-]+$') { throw '请检查正式站点地址。' }
function Invoke-ToolStackWrangler {
    if ($WranglerJs) { $input | & node $WranglerJs @args }
    else { $input | & wrangler @args }
}
Push-Location $PSScriptRoot
try {
    $bindings = Invoke-ToolStackWrangler secret list --format json | ConvertFrom-Json
    if ($LASTEXITCODE -or 'TOOLSTACK_SUPABASE_URL' -notin $bindings.name) { throw '请先登录 Wrangler，核对站点部署。' }
    if ('TOOLSTACK_STARS' -in $bindings.name) { throw '已有云端 Stars 授权，本次未修改。' }
    Write-Host "站点 $site · GitHub Stars / $Login"
    if ($AdminLogin) {
        Write-Host '仅向上方正式站点登录一次，登记「云端 Stars」采集设备。口令不会保存或传给 Wrangler。'
        $admin = Read-Host 'ToolStack 管理员口令（输入后按回车）' -MaskInput
        if (!$admin) { throw '已取消。' }
        $options = @{Method='Post';Headers=@{Origin=$site};ContentType='application/json; charset=utf-8';MaximumRedirection=0;TimeoutSec=40}
        try {
            $null = Invoke-RestMethod @options -Uri "$site/api/admin/session" -Body (@{password=$admin}|ConvertTo-Json -Compress) -SessionVariable browser
            $admin=$null
            $device = Invoke-RestMethod @options -Uri "$site/api/admin/devices" -WebSession $browser -Body (@{operation='issue';name='云端 Stars'}|ConvertTo-Json -Compress)
            $code = $device.code
        } catch { throw "登录或登记未完成，HTTP $([int]$_.Exception.Response.StatusCode)。请核对口令和已有设备。" }
        finally {
            if ($browser) {
                try { $null=Invoke-RestMethod @options -Uri "$site/api/admin/logout" -WebSession $browser -Body '{}' } catch { Write-Warning '未确认退出临时登录。' }
            }
            $admin=$browser=$device=$null
        }
    } else {
        Write-Host "请在 $site/admin#devices 登记一个独立设备，例如「云端 Stars」。"
        $code = (Read-Host '请在这里粘贴此设备的一次性授权码（不输入管理员口令）' -MaskInput).Trim()
    }
    if ($code -cnotmatch '^[A-Za-z0-9_-]{40,128}$') { throw '授权码格式不正确。' }
    $password = [Convert]::ToHexString([Security.Cryptography.RandomNumberGenerator]::GetBytes(32)).ToLowerInvariant()
    $payload = @{code=$code;password=$password} | ConvertTo-Json -Compress
    try {
        $identity = Invoke-RestMethod -Method Post -Uri "$site/api/setup/activate" -ContentType 'application/json' -Body $payload -MaximumRedirection 0 -TimeoutSec 40
    } catch { throw '激活失败。请检查授权码与站点网络。' }
    if ($identity.email -cnotmatch '^win-[a-f0-9-]{36}@toolstack\.example$') { throw '云端设备登记失败。' }
    $binding = @{email=$identity.email;password=$password;login=$Login.ToLowerInvariant()} | ConvertTo-Json -Compress
    $binding | Invoke-ToolStackWrangler secret put TOOLSTACK_STARS
    if ($LASTEXITCODE) { throw '未能确认写入。请先检查站点授权状态，必要时停用本次登记后重新配置。' }
    Write-Host '站点已获得独立的采集设备授权。'
} finally {
    $code=$password=$payload=$binding=$null
    Pop-Location
}
