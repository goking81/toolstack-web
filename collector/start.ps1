param([switch]$Process, [switch]$StarsOnly, [switch]$Once, [switch]$Check, [switch]$Verify, [switch]$Background, [string]$Tray)

chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'
. (Join-Path $PSScriptRoot 'config.ps1')
$configPath = Join-Path $PSScriptRoot 'collector.json'
$config = Get-Content -LiteralPath $configPath -Encoding UTF8 -Raw | ConvertFrom-Json
if (@($Process,$StarsOnly,$Once,$Check,$Verify,$Background).Where({ $_.IsPresent }).Count -gt 1) { throw '每次只能选择一种运行模式。' }
$worker = $Process -or $StarsOnly -or $Once
$deviceFile = Join-Path $PSScriptRoot 'device.dpapi'
$device = if (Test-Path -LiteralPath $deviceFile) { Read-ToolStackConfig $deviceFile }
$python = if ($device) { $device.python } else { 'python' }
$combined = $device.mode -eq 'Full' -and !$worker -and !$Check -and !$Verify
if (($device -or $worker) -and $config.mode -ne 'shared') { throw '当前安装不是共享模式。' }
if ($device -and !(Test-Path -LiteralPath $python -PathType Leaf)) { throw 'Python 环境已变化，请重新运行安装向导。' }

# 在独立进程运行托盘，启动窗口等到接收器就绪后即可关闭。
if ($Background -and $device) {
    $name = "Local\ToolStack-$([guid]::NewGuid())"
    $ready = [Threading.EventWaitHandle]::new($false,'ManualReset',$name)
    try {
        $hostProcess = Start-Process -FilePath (Join-Path $PSHOME 'pwsh.exe') -WindowStyle Hidden -PassThru -WorkingDirectory $PSScriptRoot -ArgumentList @('-NoProfile','-NonInteractive','-STA','-File',('"{0}"' -f $PSCommandPath),'-Tray',$name)
        for ($i=0; $i -lt 100; ++$i) {
            if ($ready.WaitOne(200)) {
                Write-Host '采集器已在后台运行。右键系统托盘中的吐司图标可退出。'
                exit 0
            }
            if ($hostProcess.HasExited) { break }
        }
        throw '后台启动未确认。请检查系统托盘是否已运行，或在安装目录运行 pwsh -File start.ps1 查看原因。'
    } finally { $ready.Dispose() }
}

function Start-ToolStackTray {
    Add-Type -AssemblyName System.Windows.Forms
    $ready = [Threading.EventWaitHandle]::OpenExisting($Tray)
    $bitmap = [Drawing.Bitmap]::new((Join-Path $PSScriptRoot 'extension/toast32.png'))
    $icon = [Windows.Forms.NotifyIcon]::new()
    $icon.Icon = [Drawing.Icon]::FromHandle($bitmap.GetHicon())
    $icon.Text = "ToolStack 土司 · $($device.mode)"
    $menu = [Windows.Forms.ContextMenuStrip]::new()
    $icon.ContextMenuStrip = $menu
    $status = $menu.Items.Add('采集器运行中')
    $status.Enabled = $false
    $quit = $menu.Items.Add('退出采集器')
    $timer = [Windows.Forms.Timer]::new()
    $timer.Interval = 500
    $info = [Diagnostics.ProcessStartInfo]::new($python)
    $info.UseShellExecute = $false
    $info.CreateNoWindow = $true
    $info.RedirectStandardInput = $true
    $info.RedirectStandardOutput = $true
    $info.RedirectStandardError = $true
    $info.StandardOutputEncoding = $info.StandardErrorEncoding = [Text.Encoding]::UTF8
    foreach ($arg in @('-B','-X','utf8','-u',(Join-Path $PSScriptRoot 'receiver.py'),'serve','--config',$configPath,'--tray') + $extra) {
        $info.ArgumentList.Add($arg)
    }
    $child = [Diagnostics.Process]::Start($info)
    try {
        $stream = @{ line=$child.StandardError.ReadLineAsync() }
        $line = $child.StandardOutput.ReadLineAsync()
        if (!$line.Wait(12000) -or $line.Result -notlike 'ToolStack 本机采集器已启动*') { throw '接收器未就绪。' }
        $null = $child.StandardOutput.BaseStream.CopyToAsync([IO.Stream]::Null)
        $quit.add_Click({
            $quit.Enabled = $false
            $status.Text = '正在结束当前任务…'
            $icon.Text = 'ToolStack 土司 · 正在退出'
            $child.StandardInput.Close()
        })
        $timer.add_Tick({
            while ($quit.Enabled -and $stream.line -and $stream.line.IsCompleted) {
                $message = $stream.line.Result
                if ($null -eq $message) { $stream.line = $null; break }
                if ($message -in '共享队列暂不可用，30 秒后重连。','共享队列已恢复。') {
                    $status.Text = $message
                    $icon.Text = "ToolStack 土司 · $message"
                }
                $stream.line = $child.StandardError.ReadLineAsync()
            }
            if ($child.HasExited) {
                $timer.Stop()
                if ($quit.Enabled) {
                    $icon.ShowBalloonTip(3000,'ToolStack 土司','采集器已停止，请重新运行 start.cmd。','Warning')
                    $timer.Interval = 3500
                    $quit.Enabled = $false
                    $timer.Start()
                } else { [Windows.Forms.Application]::ExitThread() }
            }
        })
        $icon.Visible = $true
        $timer.Start()
        $null = $ready.Set()
        [Windows.Forms.Application]::Run()
    } finally {
        $child.StandardInput.Close()
        $child.Dispose()
        $timer.Dispose()
        $icon.Dispose()
        $menu.Dispose()
        $bitmap.Dispose()
        $ready.Dispose()
    }
}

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
        if ($Tray) {
            Start-ToolStackTray
            exit 0
        }
        if ($device -and $action -eq 'serve') {
            Write-Host "ToolStack $($device.mode) · 请保持窗口开启，按 Ctrl+C 停止。"
            Write-Host '在 Chrome 或 Edge 中点击吐司图标或用已绑定的快捷键收藏公开网页。'
        }
        & $python -B -X utf8 (Join-Path $PSScriptRoot 'receiver.py') $action --config $configPath @extra
    }
    exit $LASTEXITCODE
} finally {
    foreach ($name in $saved.Keys) { [Environment]::SetEnvironmentVariable($name,$saved[$name],'Process') }
}
