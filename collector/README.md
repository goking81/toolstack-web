# ToolStack 土司 · Windows 首段采集联调

收藏入口沿用小耳 Save 的 Chromium 收藏事件到本机 HTTP 接收器。适配固定的 ToolStack 土司书签夹、Windows 快捷键和私有入库。原项目 [Jane-xiaoer/wtf-was-that-site@4c95777](https://github.com/Jane-xiaoer/wtf-was-that-site/tree/4c95777ebf85d89c287c2f8d9c4a37cacbdef226)。保留 [作者 MIT 许可](LICENSE.xiaoer)。参考文件为 chrome-extension/background.js 和 watcher.py 中的本机接收器。

## Windows 本机试用

1. 启动 ToolStack 网站开发版一次，生成 catalog.sqlite。电脑需要 Python 3.12、PowerShell 7 和较新的 Chrome 或 Edge。
2. 在项目下运行 `pwsh -NoProfile -File collector/install.ps1`。默认安装到当前用户的 `%LOCALAPPDATA%\ToolStack\Collector`，也可指定 -InstallRoot 和 -Database。安装只准备文件与配对配置。如果明确要在 Windows 登录后启动，再带 -AutoStart 运行。
3. 双击安装目录的 start.cmd。打开 Chrome 的 chrome://extensions/ 或 Edge 的 edge://extensions/。在你选择的浏览器配置中启用开发者模式，加载安装目录中的 extension 文件夹。
4. 打开扩展设置，选择同一安装目录中的 collector.json 配对。配对文件只留在本机。采集器暂停时，已经配对的扩展保留待发送收藏，在再次连接后重试。
5. 打开一个允许收录的网页，按 Shift+Alt+Z 或点扩展图标。也可把书签手动移入书签栏内的「ToolStack 土司」。后台刷新后，可在采集记录看到结果，在资源管理找到相应的私有草稿。普通书签夹无采集行为。

更新时，先停止采集器，再运行 `pwsh -NoProfile -File collector/update.ps1`，重新加载扩展并启动采集器。诊断命令为 `python -X utf8 receiver.py check --config collector.json`，在安装目录运行。可从扩展设置查看待发送数量。

## 首段范围

- 网站与采集器读取同一个本地测试库。重复链接在写入前通过本机 SQLite 事务判断。一条链接只保留一条资源。后台采集日志展示收录、重复和 Blocklist 拦截。重复或被拦截都不会写入新资源。
- URL 保留查询参数与路径，去掉页内锚点。对带有临时凭据、登录授权或私人内容的 URL，请勿公开草稿。未分析的收藏总是先作为私有草稿保存。
- 本版只处理配对后的新增和移入收藏，当前没有浏览器历史导入。收录后立即断线，重发时会去重。
- 本机模式入库时保留原页面标题。共享模式另有独立的截图和简介生成处理器，见下方说明。

## 本轮验收

2026-11-30 在 Windows 上实际执行 install.ps1 和 update.ps1，临时安装内容可用，原配对文件在更新前后逐字节一致。

node --test collector/collection.test.cjs 实际启动本机 Python 监听器和网站服务，用模拟浏览器事件运行扩展交付代码。测试通过配对、普通书签不发送、私有入库、锚点归并、两个同时请求只存一条、断线补送、子域名拦截与匿名数据边界。该测试使用模拟的扩展 API，未验证真实 Chrome / Edge 快捷键触发。

另在 Chromium 158 中以 Python 实际录入的测试数据核对后台采集记录和私有草稿。公开资源库查不到草稿。见 [网站浏览器记录](../evidence/collector-browser.json)。隔离浏览器装载扩展的自动启动命令被执行环境拒绝，真实安装、快捷键、自启动和多电脑同步待实机验证。

## 共享模式联调

共享队列的 SQL 和项目准备见 [共享采集队列](../supabase/README.md)。专用测试项目就绪后执行 `pwsh -NoProfile -File collector/install.ps1 -Shared`。默认安装在 `%LOCALAPPDATA%\ToolStack\SharedCollector`。配对和浏览器加载沿用本机模式的步骤。本机 SQLite 模式与共享模式都使用 7331 端口，一次启动其中一个。

用安装目录的 start.cmd 手动启动。输入项目 HTTPS 地址、publishable key、这台电脑的采集账号和口令，口令只在本次进程使用。启动时也接受相应的进程变量 TOOLSTACK_SUPABASE_URL、TOOLSTACK_SUPABASE_PUBLISHABLE_KEY、TOOLSTACK_COLLECTOR_EMAIL、TOOLSTACK_COLLECTOR_PASSWORD。配对文件只包含本机密钥和模式，留在本机。不要传入 Supabase secret key 或 service_role key。

收藏成功时扩展显示“已加入共享采集队列”。要更新共享安装，传入 `-InstallRoot` 指向原 SharedCollector 目录。

## 处理共享队列

项目管理员确认专用测试项目已按顺序应用 `supabase/migrations` 下的迁移后，可以在安装目录用同一个 Python 安装依赖和浏览器。

~~~powershell
python -m pip install -r requirements-capture.txt
python -m playwright install chromium --only-shell
~~~

在安装目录另开一个 PowerShell 窗口，运行 `pwsh -NoProfile -File start.ps1 -Process`。按提示填写设备账号和模型凭据。处理器持续领取任务，书签接收仍在原窗口运行。单条验收可在队列中看到目标任务后运行 `pwsh -NoProfile -File start.ps1 -Once`，处理器最多领取一条，完成后退出。实际请求的费用取决于模型服务。

使用 Qwen 等兼容 Chat Completions 的服务时，可以在当前进程设置 `TOOLSTACK_MODEL_BASE_URL`、`TOOLSTACK_MODEL_NAME` 和 `TOOLSTACK_MODEL_API_KEY`。启动脚本也可读取安装目录里的 `model-config.dpapi`。这个文件由当前 Windows 用户加密保存接口地址、模型名和密钥。未配置新接口时，原 DeepSeek 配置仍然可用。

- Playwright 生成 1280 × 720 的 JPEG。首版采集无需登录的公网静态 HTML，加载受限的样式、图片和字体。依赖 JavaScript 渲染的页面可能缺少内容，IPv6-only 网站暂不支持。
- 模型服务收到截取的网页标题和正文，用于生成中文简介和分类。采集器从共享库读取用途和形态，生成的截图与草稿可在网站后台审核。
- 截图失败、模型输出无效和任务接手后禁止重复生成，都会留下原因。管理员在采集记录中确认重试后，后台允许一次新的生成尝试。

## GitHub Stars

在持续运行的处理器开始前，设定 `TOOLSTACK_GITHUB_LOGIN`、`TOOLSTACK_GITHUB_STARS_LIMIT`（1–500 条）和 `TOOLSTACK_GITHUB_SYNC_INTERVAL_MINUTES`（15–10080 分钟）。如需控制 API 限速，可为本次进程添加 `TOOLSTACK_GITHUB_TOKEN`。已设置好这些变量时，也可运行 `pwsh -NoProfile -File start.ps1 -StarsOnly` 检查当前是否到同步时间。

项目首次领取时绑定该 GitHub 用户名。其他设备应使用同一用户名。只同步指定数量的最近公开星标。取消星标会保留已经入库的资源。排序采用最近同步时的星数，未同步到的资源按 0 处理。

- `-StarsOnly` 只检查一次，不领取采集任务，不调用模型。退出后需手动重跑。
- `-Process` 在运行期间自动复查，同时处理其他待采集任务。
- GitHub 限速时，采集器显示预计最早重试时间。共享库将等待时间限制在 15 分钟到 7 天之间。下一次允许检查的时间由所有设备共享。
- 看到“扫描 3 条，新增待采集 0 条”表示完成了同步，最近 3 项没有新任务。看到“暂未到同步时间”表示本次未执行同步。可在网站的共享队列核对最近成功时间。
