# ToolStack 土司 · Windows 安装与换机

[下载 Windows 安装包](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip) · [核对 SHA-256](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip.sha256) · [打开采集设备](https://toolstack.learnbox.cc/admin#devices) · [可选的 Codex 安装助手](skills/toolstack-setup/SKILL.md)

浏览器扩展负责收藏，Windows 采集器负责收件。两者都装在新电脑上，安装结束后可以关闭 Codex。只想搜索公开资源，直接访问[资源库](https://toolstack.learnbox.cc/)即可。

## 先选模式

| 你的情况 | 向导里选 | 这台电脑做什么 |
| --- | --- | --- |
| 换掉原电脑，或只有这一台 | **1 · 完整模式** | 收集链接，给共享队列中的网页截图，调用 Qwen 生成中文简介和分类 |
| 另一台完整模式电脑会定期开机 | **2 · 轻量模式** | 把链接交给共享队列，无需安装截图浏览器或输入模型密钥 |

首次安装按回车选择完整模式。升级默认沿用原模式。所有完整模式电脑都关机时，已经提交的链接保留在共享队列中，等处理器恢复。每个网站实例只需要部署一次。

## 第一步　运行向导

1. 使用 Windows 10 或 11、较新版本的 Chrome 或 Edge（扩展最低要求 Chromium 132，建议使用最新稳定版）。在[发行页](https://github.com/goking81/toolstack-web/releases/latest)选择 **ToolStack-Windows.zip**。不要下载 Source code。
2. 右键压缩包选择「全部解压」，双击 **Install.cmd**。缺少 PowerShell 7 或 Python 时，按提示决定是否使用 WinGet 安装。手动安装建议选 [PowerShell 7](https://aka.ms/powershell) 和 [Python 3.12](https://www.python.org/downloads/windows/)。
3. 输入模式编号，按回车。完整模式自动准备独立的 Python 环境、Playwright 和 Chromium。只在本机向导内填写你信任的 Qwen 兼容 HTTPS 接口和密钥。可以粘贴以 `/v1` 或 `/v1/models` 结尾的地址，向导优先推荐列表中的 Qwen 4，请核对模型名。调用成本取决于所用服务。

需要核对文件时，在下载目录的终端运行 `certutil -hashfile ToolStack-Windows.zip SHA256`，与同版本的 `.sha256` 文件逐位比较。如下载不完整或校验不一致，请停止安装。若系统拦截脚本，请先核实来源和签名要求，受管电脑应按组织策略操作。

## 第二步　用一次性授权码连接

向导会打开[管理后台的采集设备页](https://toolstack.learnbox.cc/admin#devices)。由管理员登录，填一个容易辨认的名字，如「家里笔记本」。点击「生成一次性授权码」，复制到新电脑向导里，按回车。也可以由管理员在另一台可信设备上生成授权码。

![采集设备页示例，左侧填写新设备名，右侧可停用已有设备](https://raw.githubusercontent.com/goking81/toolstack-web/main/docs/images/devices.png)

- 每台电脑单独授权一次。生成的代码仅显示一次，不转发到聊天或工单。如已过期，先在后台停用未完成的登记，再生成新码。
- 新设备不需要 Supabase 管理密钥、审核账号或旧设备文件。设备凭据和模型配置保存在当前 Windows 用户加密的本地文件里。服务端验证通过后才会提示加载扩展。
- 提示登录自启时回车确认，或输入 N 跳过。启用后，登录 Windows 自动在系统托盘启动，临时断网时完整模式会等待网络恢复。如需取消已有自启，按 Win+R 输入 `shell:startup`，移除其中的 `ToolStack Windows` 快捷方式。

## 第三步　加载浏览器扩展

安装好后，资源管理器会打开本机安装目录。确认系统托盘有吐司图标，安装窗口可以关闭。**选安装目录中的 extension 文件夹**，压缩包内的同名目录不含本机配对信息。

| 浏览器 | 在地址栏输入 | 操作 |
| --- | --- | --- |
| Chrome | `chrome://extensions/` | 打开右上角「开发者模式」→「加载已解压的扩展程序」 |
| Edge | `edge://extensions/` | 打开左侧「开发人员模式」→「加载解压缩的扩展」 |

文件选择框可直接粘贴下面的路径，再点「选择文件夹」。

```text
%LOCALAPPDATA%\ToolStack\Windows\extension
```

第一次加载时，扩展会尝试自动配对并打开选项页。确认显示「本机采集器已连接」。若提示「快捷键未绑定」，点「设置快捷键」，给「收藏当前页面到 ToolStack 土司」指定组合键。同一台电脑的两个浏览器可分别加载同一个安装目录。只需要一个采集器进程。

![扩展设置展示本机连接、待发送数量与实际快捷键](https://raw.githubusercontent.com/goking81/toolstack-web/main/docs/images/extension.png)

## 360 极速浏览器 X 兼容试用

已在 Chrome for Testing 132 和 Chromium 151 验证，360 定制内核仍需实机确认。已能用 Chrome 收藏的电脑不用再装采集器。单独扩展包可用 `pwsh -File collector/package.ps1 -ExtensionOnly -OutputDirectory dist` 构建。

1. 将 ToolStack-Extension.zip 全部解压到固定目录，保留文件夹。
2. 在 360 打开 `chrome://extensions/`，选择「加载已解压的扩展程序」，选解压出来的 `extension` 文件夹。文件夹选择窗口只显示目录。
3. 在扩展选项里选择「手动配对」，文件名填 `%LOCALAPPDATA%\ToolStack\Windows\collector.json`，打开后点「连接采集器」。只用这台电脑的配对文件。
4. 打开普通网页，点击吐司图标验证。快捷键要在 360 单独检查。若仍提示版本 134，请确认加载的是新版解压目录。

## 第一次收藏

打开一个愿意交给采集服务处理的公开网页，点吐司图标，或按已绑定的 **Alt + Shift + Z**。也可以把书签移入「ToolStack 土司」文件夹。普通文件夹和既有历史不会批量导入。

1. 书签出现，表示浏览器已经记录。已配对的扩展在断线时会保留待发送记录，恢复后会重试。
2. 「已加入共享采集队列」表示服务端收到了链接。后台「采集记录」可以核对进度、失败原因和重试结果。
3. 完整模式下，AI 生成的名称、中文简介、标签和分类验证通过，且配图保存成功后，资源自动公开。含常见授权参数的链接和采集中途被屏蔽的域名留作私有。仅收藏允许公开的内容。管理员可在后台随时修改、设为私有或撤回。

采集会提交网址和标题，网址去掉页内锚点但保留查询参数。模型服务会收到页面标题和部分正文。不要提交带登录令牌、内部数据或私人内容的链接。共享队列只接收信任的处理设备。

## 下次启动、排查与升级

按 Win+R 打开 `%LOCALAPPDATA%\ToolStack\Windows`。双击 `start.cmd` 启动，采集器在系统托盘运行，右键吐司图标选择「退出采集器」，当前任务结束后停止。需要排查时，先退出托盘，再在安装目录运行 `pwsh -File start.ps1`，这个前台窗口按 Ctrl+C 停止。另开 `check.cmd` 可以核对资源库权限和两种浏览器来源的本机配对。

| 遇到的情况 | 怎样处理 |
| --- | --- |
| 浏览器工具栏没有吐司 | 先在当前浏览器配置的扩展页确认已加载并启用，再从扩展菜单固定「ToolStack 土司收藏」。 |
| 书签重复 | 快捷键和图标复用土司目录内相同网址的书签，忽略页内锚点，保留查询参数。重连只重发待传任务。历史重复项不会自动删除。 |
| 共享队列暂不可用 | 右键托盘图标可查看完整模式的重连提示。本机正在重试连接资源库，与浏览器快捷键无关。检查网络和设备授权，运行 check.cmd 核对连接。 |
| 已连接，按键无效 | 在普通公开网页试点图标。若有效，在扩展选项点「设置快捷键」，给「收藏当前页面到 ToolStack 土司」绑定按键，避开系统冲突。 |
| 未连接或一直待发送 | 保持采集器开启，点「重新连接并发送」。核对扩展目录与运行的采集器一致。仍不匹配时，展开「手动配对」，选择安装目录里的 `collector.json`。 |
| 7331 端口已占用 | 检查是否已经运行了另一套采集器。只在确认后停止对应窗口，避免同时运行两份。 |
| 已入队却未出现在首页 | 核对至少一台完整模式电脑正在处理同一站点，再看后台采集记录。截图失败、模型失败和 Blocklist 拦截原因不同。 |
| 旧电脑即将停用 | 先发完旧扩展的待传书签。在新电脑装完整模式并验证一条允许公开的收藏，再由管理员决定是否停用旧设备。停用不删除已有资源。 |

**升级前保留原扩展和待传记录。** 关闭原采集器后，对新版安装可重跑同站点的 `Install.cmd`，随后在扩展管理页点「重新加载」。原授权和配对会保留。只想更新程序文件或仍使用旧版目录时，在新版包解压目录用 PowerShell 运行以下命令，路径改为实际安装目录。

```powershell
pwsh -NoProfile -File .\collector\update.ps1 -InstallRoot "$env:LOCALAPPDATA\ToolStack\Windows"
```

在同一目录运行 `pwsh -NoProfile -File .\collector\setup.ps1 -Mode Full -ConfigureModel` 可修改模型配置。已停用的设备重新接入需用 `-Reauthorize` 和新授权码。自建站首次运行时加 `-Site https://你的站点域名`，不同站点另用 `-InstallRoot` 指定独立目录。

## 用 Codex 帮忙安装（可选）

在新电脑的 Codex 里复制下面这句话。把浏览器和旧电脑的情况改成自己的即可。

> 请从 https://github.com/goking81/toolstack-web/tree/main/collector/skills/toolstack-setup 安装 toolstack-setup，帮这台 Windows 电脑配置 ToolStack 土司。我要用 Edge，旧电脑准备停用。请在本机向导里让我填写密钥，保留原设备，最后检查连接状态。

如果 Codex 提示重启才能识别新 Skill，重启后输入 `$toolstack-setup 帮我继续配置土司收藏`。授权码和模型密钥请在安装窗口输入。

## 旧版与本地开发

旧版 `SharedCollector` 和本机 `Collector` 沿用原路径、原启动方式。升级不会自动把旧测试库切换到正式站，新旧目录不能同时占用 7331 端口。

收藏入口沿用小耳 Save 的 Chromium 收藏事件到本机 HTTP 接收器。适配固定的 ToolStack 土司书签夹、Windows 快捷键和私有入库。原项目 [Jane-xiaoer/wtf-was-that-site@4c95777](https://github.com/Jane-xiaoer/wtf-was-that-site/tree/4c95777ebf85d89c287c2f8d9c4a37cacbdef226)。保留 [作者 MIT 许可](LICENSE.xiaoer)。参考文件为 chrome-extension/background.js 和 watcher.py 中的本机接收器。

## Windows 本机试用

1. 启动 ToolStack 网站开发版一次，生成 catalog.sqlite。电脑需要 Python 3.12、PowerShell 7 和较新的 Chrome 或 Edge。
2. 在项目下运行 `pwsh -NoProfile -File collector/install.ps1`。默认安装到当前用户的 `%LOCALAPPDATA%\ToolStack\Collector`，也可指定 -InstallRoot 和 -Database。安装只准备文件与配对配置。如果明确要在 Windows 登录后启动，再带 -AutoStart 运行。
3. 双击安装目录的 start.cmd。打开 Chrome 的 chrome://extensions/ 或 Edge 的 edge://extensions/。在你选择的浏览器配置中启用开发者模式，加载安装目录中的 extension 文件夹。
4. 打开扩展设置，选择同一安装目录中的 collector.json 配对。配对文件只留在本机。采集器暂停时，已经配对的扩展保留待发送收藏，在再次连接后重试。
5. 打开一个允许收录的网页，按 Alt+Shift+Z 或点扩展图标。也可把书签手动移入书签栏内的「ToolStack 土司」。后台刷新后，可在采集记录看到结果，在资源管理找到相应的私有草稿。普通书签夹无采集行为。

更新时，先停止采集器，再运行 `pwsh -NoProfile -File collector/update.ps1`，重新加载扩展并启动采集器。诊断命令为 `python -X utf8 receiver.py check --config collector.json`，在安装目录运行。可从扩展设置查看待发送数量。

### 本机模式范围

- 网站与采集器读取同一个本地测试库。重复链接在写入前通过本机 SQLite 事务判断。一条链接只保留一条资源。后台采集日志展示收录、重复和 Blocklist 拦截。重复或被拦截都不会写入新资源。
- URL 保留查询参数与路径，去掉页内锚点。对带有临时凭据、登录授权或私人内容的 URL，请勿公开草稿。未分析的收藏总是先作为私有草稿保存。
- 只处理配对后的新增和移入收藏，当前没有浏览器历史导入。收录后立即断线，重发时会去重。
- 本机模式入库时保留原页面标题。共享模式另有独立的截图和简介生成处理器，见下方说明。

## 共享模式联调

共享队列的 SQL 和项目准备见 [共享采集队列](https://github.com/goking81/toolstack-web/blob/main/supabase/README.md)。专用测试项目就绪后执行 `pwsh -NoProfile -File collector/install.ps1 -Shared`。默认安装在 `%LOCALAPPDATA%\ToolStack\SharedCollector`。浏览器加载安装目录的扩展，更新版可自动配对。本机 SQLite 模式与共享模式都使用 7331 端口，一次启动其中一个。

用安装目录的 start.cmd 手动启动。输入项目 HTTPS 地址、publishable key、这台电脑的采集账号和口令，口令只在本次进程使用。启动时也接受相应的进程变量 TOOLSTACK_SUPABASE_URL、TOOLSTACK_SUPABASE_PUBLISHABLE_KEY、TOOLSTACK_COLLECTOR_EMAIL、TOOLSTACK_COLLECTOR_PASSWORD。配对文件只包含本机密钥和模式，留在本机。不要传入 Supabase secret key 或 service_role key。

收藏成功时扩展显示“已加入共享采集队列”。要更新共享安装，传入 `-InstallRoot` 指向原 SharedCollector 目录。

## 处理共享队列

完整模式的向导会自动准备环境并在后台持续处理。以下步骤供旧版手动运行。项目管理员确认专用测试项目已按顺序应用 `supabase/migrations` 下的迁移后，可以在安装目录用同一个 Python 安装依赖和浏览器。

~~~powershell
python -m pip install -r requirements-capture.txt
python -m playwright install chromium --only-shell
~~~

在安装目录另开一个 PowerShell 窗口，运行 `pwsh -NoProfile -File start.ps1 -Process`。按提示填写设备账号和模型凭据。处理器持续领取任务，书签接收仍在原窗口运行。单条验收可在队列中看到目标任务后运行 `pwsh -NoProfile -File start.ps1 -Once`，处理器最多领取一条，完成后退出。实际请求的费用取决于模型服务。

使用 Qwen 等兼容 Chat Completions 的服务时，可以在当前进程设置 `TOOLSTACK_MODEL_BASE_URL`、`TOOLSTACK_MODEL_NAME` 和 `TOOLSTACK_MODEL_API_KEY`。启动脚本也可读取安装目录里的 `model-config.dpapi`。这个文件由当前 Windows 用户加密保存接口地址、模型名和密钥。未配置新接口时，原 DeepSeek 配置仍然可用。

- Playwright 生成 1280 × 720 的 JPEG。先截取无需登录的公网静态 HTML。若正文是空容器或图片近乎空白，在独立无登录环境里加载同源脚本和只读 JSON 后再拍一次。无法安全渲染的页面会记录失败。需要登录、第三方脚本、内联脚本或仅有 IPv6 的页面仍可能失败。
- 对已公开、未屏蔽且链接未更改的资源，在「资源管理 → 编辑」点击「重新截图」。保持一台 v0.4.2 以上完整模式电脑在线。补图不调用模型，失败保留原图，最多尝试两次。
- 模型服务收到截取的网页标题和正文，用于生成中文简介和分类。采集器从共享库读取用途和形态。GitHub 仓库优先使用作者设置的分享图或 README 产品图，其次使用仓库分享卡，最后回退到网页截图。访客从本站读取图片。
- GitHub Stars 目录包含同步项目和手动收藏的 GitHub 仓库首页。后台保留原始采集来源。重复同步可更新星数，不重复入库，也不改变管理员设置的可见性。
- 截图失败、模型输出无效和任务接手后禁止重复生成，都会留下原因。管理员在采集记录中确认重试后，后台允许一次新的生成尝试。

## GitHub Stars

使用已启用云端同步的站点，换电脑无需再填 GitHub 账号或令牌。站点约每小时检查最近 500 个公开星标。所有电脑关机时先排队，完整模式上线并连上模型后再处理。正常同步逾期 10 分钟后，完整模式可用共享库已绑定的用户名补同步。站点和多台电脑共用一把锁，尊重限流等待时间。停用旧电脑时保留「云端 Stars」设备。

自建站的站长可按[部署说明](https://github.com/goking81/toolstack-web/blob/main/DEVELOPMENT.md#云端-stars)配置。需要自行指定桌面同步时，在持续运行的处理器开始前，设定 `TOOLSTACK_GITHUB_LOGIN`、`TOOLSTACK_GITHUB_STARS_LIMIT`（1–500 条）和 `TOOLSTACK_GITHUB_SYNC_INTERVAL_MINUTES`（15–10080 分钟）。如需控制 API 限速，可为本次进程添加 `TOOLSTACK_GITHUB_TOKEN`。已设置好这些变量时，也可运行 `pwsh -NoProfile -File start.ps1 -StarsOnly` 检查当前是否到同步时间。

项目首次领取时绑定该 GitHub 用户名。其他设备应使用同一用户名。只同步指定数量的最近公开星标。取消星标会保留已经入库的资源。排序采用最近同步时的星数，未同步到的资源按 0 处理。

- `-StarsOnly` 只检查一次，不领取采集任务，不调用模型。退出后需手动重跑。
- `-Process` 在运行期间自动复查，同时处理其他待采集任务。
- 匿名 API 主额度用尽时，采集器可从同一账号的公开 Stars 页面读取仓库和星数，不使用浏览器登录态。页数、仓库路径与总数必须匹配，否则放弃本批。收到重试时间或其他限流提示时按共享库时间等待，不重复请求 API。
- 看到“扫描 3 条，新增待采集 0 条”表示完成了同步，最近 3 项没有新任务。看到“暂未到同步时间”表示本次未执行同步。可在网站的共享队列核对最近成功时间。
