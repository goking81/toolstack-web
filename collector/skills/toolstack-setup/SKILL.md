---
name: toolstack-setup
description: 在 Windows 安装、更新、迁移和诊断 ToolStack 土司收藏。用户要换电脑、接入 Chrome 或 Edge、连接采集器、启用 Qwen 截图摘要、排查未配对或 Alt+Shift+Z 无效时使用。
---

# ToolStack 土司采集器

告诉用户，日常收藏靠浏览器扩展和本机采集器。安装完成后可以关闭 Codex。仅浏览公开资源，直接打开 [资源库](https://toolstack.learnbox.cc/) 即可。

## 先确定目标

- 新电脑默认选轻量模式，提交链接后由一台正在运行的完整模式电脑处理。如果这是唯一的电脑，或旧电脑将停用，请明确建议选完整模式（向导输入 1 或传 `-Mode Full`，直接回车默认轻量）。完整模式会安装 Chromium 并调用用户指定的 Qwen 兼容服务，说明可能发生模型费用。原电脑还可用时，先核对扩展的待发送数。仅当选择影响安装且用户未说明时才询问。
- 通过文件是否存在识别当前用户的安装目录。新版为 `%LOCALAPPDATA%\ToolStack\Windows`，旧版可能为 `SharedCollector` 或 `Collector`。原有设备优先原地更新，不混用不同目录。端口 7331 已占用时，先核对是否为目标采集器，不终止其他程序。
- 使用用户选定的正式站或自建站。仅接受明确的 HTTPS 站点根地址。在同一电脑上 Chrome 和 Edge 可共用同一安装，换电脑要单独授权。不要复制旧设备的配对文件或加密配置。

## 准备安装包

若正在可信的源码目录或正式包中工作，使用含有 `setup.ps1` 的 `collector` 目录。单独安装本 Skill 时不要假定相邻文件存在。可用 PowerShell 7 在独立临时目录下载发布包并校验。

```powershell
$ErrorActionPreference = 'Stop'
$release = Invoke-RestMethod 'https://api.github.com/repos/goking81/toolstack-web/releases/latest'
$asset = $release.assets | Where-Object name -eq 'ToolStack-Windows.zip'
if (!$asset -or $asset.browser_download_url -cnotlike 'https://github.com/goking81/toolstack-web/releases/download/*/ToolStack-Windows.zip') { throw '安装包来源不符' }
$dir = Join-Path $env:TEMP ('ToolStack-' + [guid]::NewGuid())
New-Item -ItemType Directory -Path $dir | Out-Null
$zip = Join-Path $dir $asset.name
Invoke-WebRequest $asset.browser_download_url -OutFile $zip
if ('sha256:' + (Get-FileHash -LiteralPath $zip -Algorithm SHA256).Hash -ne $asset.digest) { throw '校验未通过，停止安装' }
Expand-Archive -LiteralPath $zip -DestinationPath $dir
$collector = Join-Path $dir 'collector'
```

若没有可用的 PowerShell 7，请用 [发布页](https://github.com/goking81/toolstack-web/releases/latest) 提供的 ZIP 和同名 `.sha256` 文件。在下载目录用 `certutil -hashfile ToolStack-Windows.zip SHA256` 逐位比较，不一致或缺失时停止。通过后全部解压，运行 `Install.cmd`。向导会先询问是否使用 WinGet 安装缺少的运行环境。尊重组织的脚本和扩展策略。

## 安装和验证

1. 让用户在可见的本机终端中交互。正式站运行包根目录的 `Install.cmd`。指定站点或模式时，在 `collector` 目录运行 `pwsh -NoProfile -File .\setup.ps1 -Mode Lite` 或 `-Mode Full`，自建站加 `-Site https://你的域名`。只有用户主动选择时才设置登录启动。
2. 当向导提示时，由管理员在站点的 `/admin#devices` 添加设备名并生成一次性授权码。让用户在向导中粘贴。管理员口令只用于站点登录，模型密钥只在本机窗口输入。不要在聊天、命令参数、截图、日志或仓库里展示这些值。
3. 仅在用户选定的浏览器配置里打开 `chrome://extensions/` 或 `edge://extensions/`。请用户确认开发者模式并加载安装目录的 `extension` 文件夹。不要加载 ZIP 中的源码目录。已加载同一路径时点「重新加载」。
4. 保持采集器窗口开启。运行安装目录的 `check.cmd` 或 `pwsh -NoProfile -File .\start.ps1 -Check`，再到扩展选项确认「本机采集器已连接」和待发送数量。打开扩展选项可以检查或设置真实快捷键。首次自动配对失败时先重连，仍失败才手选该安装目录的 `collector.json`。
5. 用户需要端到端测试时，使用其允许收藏的公开网页，点击吐司图标或实际绑定的快捷键。核对专用书签夹、后台采集记录和草稿。队列已收到、草稿已生成、管理员已公开是三个独立状态。不要自动发布或停用旧电脑。

## 维护

- 日常双击安装目录的 `start.cmd`。升级前核对浏览器配置和扩展实际路径，记下待发送数，联网后先重试待传。保留原扩展和数据，只在目标采集器的原窗口按 Ctrl+C 停止。更新使用新版包里的 `update.ps1 -InstallRoot <原安装目录>`，再重载扩展、重启采集器、核对待发送数。缺少 `device.dpapi` 的旧共享安装仍用原来的启动方式和账号。新版切换模式可重跑向导，用 `-ConfigureModel` 更新模型，用 `-Reauthorize` 重新授权。
- 快捷键无响应时，在普通公开网页对比点击图标和按键。仅按键失败时核对 `chrome://extensions/shortcuts` 或 `edge://extensions/shortcuts` 的「收藏当前页面到 ToolStack 土司」一行，排查快捷键冲突。两者都失败时核对连接和配对。
- 采集器离线时保留待传记录，恢复后点「重新连接并发送」。先排查登录、端口和配对，再查共享队列是否有完整模式电脑在线。GitHub Stars 的间隔和账号单独配置，见[运行说明](https://github.com/goking81/toolstack-web/blob/main/collector/README.md)。
- 汇报实际完成的步骤、仍缺少的验证和紧接着要做的事。没有实机结果时不要推断用户已完成安装、快捷键生效或登录自启动成功。
