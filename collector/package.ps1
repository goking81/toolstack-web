param([Parameter(Mandatory)][string]$OutputDirectory, [switch]$ExtensionOnly)
chcp 65001 > $null
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
$ErrorActionPreference = 'Stop'

# 只打包明确列出的发行文件，绝不递归复制安装目录或浏览器配置。
$files = @(
    'Install.cmd','README.md','setup.ps1','install.ps1','config.ps1','update.ps1','start.ps1','start.cmd','check.cmd',
    'receiver.py','shared_queue.py','processor.py','capture.py','stars.py','requirements-capture.txt','LICENSE.xiaoer',
    'extension/manifest.json','extension/background.js','extension/options.html','extension/options.js','extension/options.css',
    'extension/toast.svg','extension/toast16.png','extension/toast32.png','extension/toast48.png','extension/toast128.png',
    'skills/toolstack-setup/SKILL.md','skills/toolstack-setup/agents/openai.yaml'
)
$folder = [IO.Directory]::CreateDirectory($OutputDirectory).FullName
$name = if ($ExtensionOnly) { 'ToolStack-Extension.zip' } else { 'ToolStack-Windows.zip' }
$path = Join-Path $folder $name
if ((Test-Path -LiteralPath $path) -or (Test-Path -LiteralPath "$path.sha256")) { throw '已有发行包，请另选空目录。' }
$zip = [IO.Compression.ZipFile]::Open($path, 'Create')
try {
    foreach ($file in $files) {
        if ($ExtensionOnly -and $file -notlike 'extension/*' -and $file -ne 'LICENSE.xiaoer') { continue }
        $entry = if ($ExtensionOnly) { $file } elseif ($file -eq 'Install.cmd') { $file } else { "collector/$file" }
        $source = Join-Path $PSScriptRoot $file
        if ($file.EndsWith('.cmd')) {
            $stream = $zip.CreateEntry($entry).Open()
            try {
                $content = (Get-Content -LiteralPath $source -Raw -Encoding UTF8).ReplaceLineEndings([Environment]::NewLine)
                $stream.Write([Text.Encoding]::UTF8.GetBytes($content))
            } finally { $stream.Dispose() }
        } else {
            [void][IO.Compression.ZipFileExtensions]::CreateEntryFromFile($zip,$source,$entry)
        }
    }
} finally { $zip.Dispose() }
$hash = (Get-FileHash -LiteralPath $path -Algorithm SHA256).Hash.ToLowerInvariant()
Set-Content -LiteralPath "$path.sha256" -Encoding UTF8 -Value "$hash  $name"
Write-Host "$path  $hash"
