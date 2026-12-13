# ToolStack 土司 · 开发、部署与验收

[返回项目首页](README.md) · [正式资源库](https://toolstack.learnbox.cc/) · [管理后台](https://toolstack.learnbox.cc/admin) · [部署说明](#正式部署)

## 本机预览

需要 Node.js 24。在本目录运行 `node server.cjs`，然后打开 [本机资源库](http://127.0.0.1:8030/)。Windows 也可双击 `start.cmd`。Ctrl+C 停止预览。

首次启动创建目录内的 SQLite 测试库。包含 5000 条公开样本以及私有和回收站样本各一条。测试库文件、种子和原始截图位于静态页面范围之外。可用环境变量 TOOLSTACK_PORT 更换本机端口。

页面初始化只拉取一次公开资源数据。服务端每次读取都限制为公开且未删除的资源，并只选定界面需要的字段。截图请求同样检查资源的当前公开状态。索引加载后搜索、筛选和排序在浏览器内完成。第三排序沿用原型的 GitHub Stars。

默认启动为本机测试模式，使用 SQLite 示例数据。配置共享项目后，访客索引和管理后台都读取同一个 Supabase 项目。

运行 `node --test catalog.test.cjs` 可复验匿名数据、截图权限、公开状态切换、全量搜索和排序。打开页面时加 `?measure=1` 可记录搜索测量，普通浏览不写入这些样本。

## 03.1 验收记录

2026-11-30 在 Windows Chromium 158 实测。桌面 1280 × 720、DPR 1、20 个逻辑处理器、可见标签页，未启用 CPU 降速。

- 5000 条公开资源上执行 80 次输入。匹配 P95 为 1.3 ms，输入到第二个动画帧回调的绘制代理 P95 为 31.1 ms。初始化访问公开资源接口一次，之后更改搜索、筛选和排序时没有再访问该接口。截图按需加载独立于搜索。
- 浏览器验证搜索命中第 4999 条、24 → 48 张卡片、排序后重置到 24 张、关键词与双维度筛选、外链新标签属性、卡片悬浮、Tab 焦点、资源加载失败后重试。
- 320px 和 390px 浏览器模拟没有整页横向溢出。390px 分类可折叠，简介可换行。真实手机和系统中文输入法留到联调验收。
- 通过 HTTP 自动测试直接检查到私有和回收站数据不进入匿名响应，截图返回 404。改变测试记录状态后立即重新请求接口和图片，验证公开、私有、删除和恢复。

[原始测量](evidence/acceptance.json) · [桌面截图](evidence/desktop.jpg) · [手机截图](evidence/mobile.jpg)

## 03.2 管理后台

普通预览可在 [本机 8030 端口](http://127.0.0.1:8030/) 打开。要编辑资源，双击 start-admin.cmd，在终端设置本次预览的管理员口令（至少 12 个字符），打开 [本机管理入口](http://127.0.0.1:8031/admin)，用该口令登录。保留终端窗口，关闭时预览停止。两种预览读取同一个本机 SQLite 文件。

管理员口令不写入仓库或数据库。登录会话最多 8 小时，退出或重启后失效。共享模式另由服务端登记的 Supabase 审核账号授权，账号权限与 Windows 采集设备分开。

- 资源支持添加、编辑、公开和私有、批量分类、回收与恢复。默认新资源为私有，可在设置调整。分类与标签的维护同步应用到已有资源。
- Blocklist 可增删。共享模式中的域名拦截、失败重试和私有截图可通过后台验证。手动添加资源缺少截图时明确显示占位。
- 运行 node --test catalog.test.cjs admin.test.cjs 复验匿名授权、跨来源写入拒绝、管理员写入事务、退出和重启后的数据持久化。

2026-11-30 在隔离测试库的 Chromium 158（1280 × 800）实际操作了登录、编辑保存后刷新、私有资源从公开搜索消失、批量回收和恢复、新增分类与 Blocklist、退出。没有观察到页面脚本错误。[浏览器操作记录](evidence/admin-browser.json) · [编辑抽屉截图](evidence/admin-drawer.png)

## 03.3 Windows 采集器的起点

依据小耳自己的作品说明，参考仓库是 [Jane-xiaoer/wtf-was-that-site](https://github.com/Jane-xiaoer/wtf-was-that-site)，仓库标注 [MIT 许可](https://github.com/Jane-xiaoer/wtf-was-that-site/blob/main/LICENSE)。已核对公开 README 中的两条入口：独立 Chromium 扩展监听收藏事件，或者使用 macOS FSEvents 和 launchd。扩展保留了原项目的 MIT 许可证。

Windows 采集经扩展进入本机 Python 接收器，再进入项目的共享去重、截图、简介生成和草稿审核。安装、升级和诊断由 PowerShell 脚本及 toolstack-setup 说明提供。

### Windows 采集与换机

新版向导提供共享设备授权，原本机预览可以继续使用。可从 [Windows 采集说明](collector/README.md) 和 [toolstack-setup Skill](collector/skills/toolstack-setup/SKILL.md) 开始。后台现在能显示 Python 接收器写入的采集记录，已验证私有草稿不会进入访客搜索。

### 共享测试库验收

Windows A 已通过 GitHub Stars 单次同步、Qwen 私有草稿、网站审核和撤回验证。第二台 Windows 实机联调按计划暂缓。详见[共享环境接入与验收](supabase/README.md#托管测试库验收)。

### 共享采集处理器

Windows 可处理单条任务，也可持续处理。截图、简介和分类会一起保存为私有草稿。网站可审核草稿、控制公开权限、重试失败、管理共享分类和 Blocklist。Stars 同步绑定一个 GitHub 账号，和浏览器收藏共用去重规则。见[处理器运行说明](collector/README.md#处理共享队列)和[本机联调方法](supabase/README.md#私有草稿联调)。

## 正式部署

站点使用 Cloudflare Workers 和独立的 Supabase 项目。网页由 [worker.mjs](worker.mjs) 提供，静态目录仅包含 [public](public)。正式站没有本机 SQLite 回退。Windows 采集器离线时，访客和后台仍可访问已入库的内容。

1. 在独立项目按顺序执行[数据库迁移](supabase/migrations)，[登记审核账号](supabase/README.md#接入专用测试项目)并[部署设备授权服务](supabase/README.md#设备授权服务)。审核账号与采集设备保持独立，确认匿名只能读取公开索引和截图。
2. 在 [wrangler.jsonc](wrangler.jsonc) 核对 Worker 名、域名和 `TOOLSTACK_PUBLIC_ORIGIN`。自行部署时改用自己的域名并核对所属 Cloudflare 账号。此配置关闭 workers.dev 和预览网址。
3. 首次发布用 `wrangler deploy --secrets-file <仓库外的私有配置文件>`。JSON 只含 `TOOLSTACK_SUPABASE_URL`、`TOOLSTACK_SUPABASE_PUBLISHABLE_KEY`、`TOOLSTACK_REVIEW_EMAIL` 三项。后续可直接 `wrangler deploy` 使用已有的机密绑定。仅在受信任的发布环境中操作，配置文件不进 Git。
4. 在 HTTPS 后台用审核账号口令登录。登录会话由 Supabase Auth 签发，仅通过 HttpOnly、Secure、SameSite=Strict 的本站 Cookie 传递。审核权限由数据库再次校验。审核口令、设备口令和模型密钥都无需写入 Worker 配置。
5. 发布前执行 `node --test worker.test.mjs catalog.test.cjs admin.test.cjs collector/collection.test.cjs`、`python -B -X utf8 -m unittest discover -s collector -p "test_*.py"` 和 `wrangler deploy --dry-run`。发布后用 `wrangler deployments list` 核实版本和流量，实测域名、登录退出、匿名权限、资源与截图的缓存策略。必要时用 `wrangler rollback <已验收的版本 ID>` 恢复站点版本，单独核对数据库兼容性。

### 2026-12-13 上线验收

- 线上 13 个静态文件逐字节比对通过。真实审核登录、临时标签新增与清理、分类、采集记录、退出和过期会话拒绝通过。首发未复制任何本机样本或测试库草稿。
- Chromium 159.0.8154.6，1366、390、320 像素宽度均无横向溢出。用浏览器拦截资源接口向正式页面提供 5000 条模拟记录，1280 × 720、DPR 1、Windows 和 i5-14500。80 次输入，匹配 P95 为 0.4 ms，输入到第二次动画帧回调 P95 为 29.8 ms。该值是绘制代理，测量不含首屏下载和数据库查询。

## 0.3.0 发行验证

- PowerShell 7 在独立目录执行 `pwsh -NoProfile -File collector/package.ps1 -OutputDirectory <空目录>`。脚本仅复制明确列出的程序、图标、说明和许可文件，生成 `ToolStack-Windows.zip` 和对应的 `.sha256`。切勿分发用户安装后的目录。
- 活跃设备名称在站点内唯一。设备授权、停用和隔离测试见[共享库联调](supabase/README.md#设备授权服务)。本机 SQLite 预览无云端设备授权入口。
- 2026-12-13，隔离库验证了两种模式安装、加密后读取配置、升级时保留配对、授权码拒绝重复兑换和停用后失去共享权限。截图使用 Chromium，模型与 Stars 使用测试响应。独立 Chromium 151 配置验证了扩展首次打开设置、配对、快捷键设置和专用书签夹交付。真实第二台 Windows 电脑、重启后的登录自启、目标电脑上的系统级热键需另行实测。
- 同日运行 `--scale`。Windows、Chromium 159.0.8154.6，5,000 条共享记录、80 次输入，匹配 P95 为 0.40 ms，输入到第二次动画帧回调 P95 为 29.40 ms。搜索期间没有新增资源接口请求。
