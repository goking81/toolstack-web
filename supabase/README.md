# 共享采集队列

共享模式使网站和 Windows 采集器使用同一个 PostgreSQL 项目。未配置项目时，网站可继续用本机 SQLite 预览。网站和采集器应使用同一个测试项目。正式环境需单独配置。

## GitHub Stars 跨设备补同步

[独立补图](migrations/20261221122051_toolstack_refresh_preview.sql)由管理员对公开资源发起。新版完整模式设备空闲时领取，按版本和设备令牌核对后换图。旧截图在成功前保留，不重新生成简介。

按文件名顺序应用 migrations 下全部迁移，包括 [Stars 补同步](migrations/20261220034020_toolstack_stars_fallback.sql)。新 RPC 仅允许已登记且启用的采集设备读取逾期同步的账号。云端和桌面均须再次取得原有占用锁才能入队。见[站点配置与验收](../DEVELOPMENT.md#云端-stars)。

## 数据库行为

- 设备各用一个 Supabase Auth 账号。数据库只允许已登记、启用的采集设备提交、领取或完成任务。停用登记可以撤销执行权限。
- 归一化 URL 保留路径和查询，去掉锚点、统一域名与默认端口。同一 URL 并发提交由唯一约束合并为一个任务。
- 领取动作使用行锁并跳过正在被其他事务锁住的记录。每次领取产生独立的占用凭证和 5 分钟有效期。只有对应账号持当前未过期凭证才能完成任务。
- 一次占用过期后其他设备可以接手，最多三次占用。第三次仍超时会在下一次领取时记为失败。当前失败记录不自动重新提交。
- 共享 Blocklist 在提交及领取前都检查，命中域名或子域名即拦截。若领取前才加入 Blocklist，未领取任务暂缓，移除后可继续领取。
- 处理器在模型请求前记录一次生成尝试。即使请求超时或设备退出，接手也不会自动再请求模型。审核账号可明确重试一个失败任务，Blocklist 仍适用。
- 保存草稿、JPEG 截图和完成任务使用同一个数据库事务。草稿和队列位于非公开 schema，设备账号通过受限 RPC 写入草稿。
- 网站负责草稿、公开私有、批量操作、回收、分类标签及共享 Blocklist。公开索引和截图读取均受数据库权限限制。Stars 的占用、下次同步时间和最近成功时间由项目维护。

## 接入专用测试项目

1. 先核对项目已有表、函数、数据库版本与 Data API 配置，保留 toolstack_private 为非公开 schema。参见 [Supabase 数据安全](https://supabase.com/docs/guides/database/secure-data) 和 [公开 schema 配置说明](https://supabase.com/docs/guides/api/using-custom-schemas)。
2. 在专用测试项目依文件名顺序应用 [migrations](migrations) 内全部迁移，保留 `public` 作为 Data API 的公开 schema。已有资源的位置要先核对。SQLite 示例数据只用于本机预览。
3. 为每台机器建立独立的已确认 Auth 测试账号。由项目管理员把对应的 Auth 用户 UUID 和设备名称登记进 toolstack_private.collector_devices。可在数据库拥有者的受控会话里用下面的 SQL 模板完成登记：

```sql
insert into toolstack_private.collector_devices (user_id, label)
values ('<Auth 用户 UUID>', '<设备称呼>');
```

4. 为网站创建另一个已确认的 Auth 账号。由数据库拥有者将该用户 UUID 加入审核表。网站只需项目 publishable key 和该账号。

```sql
insert into toolstack_private.collection_reviewers(user_id)
values ('<审核账号的 Auth 用户 UUID>');
```

5. 网站进程配置 `TOOLSTACK_SUPABASE_URL`、`TOOLSTACK_SUPABASE_PUBLISHABLE_KEY`、`TOOLSTACK_REVIEW_EMAIL`、`TOOLSTACK_REVIEW_PASSWORD`、`TOOLSTACK_ADMIN_PASSWORD`，使用 Node.js 24 启动 `node server.cjs`。本机默认访问 `http://127.0.0.1:8030/admin`。托管时由同主机的 HTTPS 代理转发到本机监听端口，保留外部 Host，将 `TOOLSTACK_PUBLIC_ORIGIN` 设为该 HTTPS 站点根地址。资源索引、后台和截图路径遵循源站的 `Cache-Control: no-store`，便于撤回公开立即生效。
6. 按 [Windows 共享模式](../collector/README.md#共享模式联调) 配置两台 Windows 电脑，用同一测试链接验证单任务和占用。再运行[共享处理器](../collector/README.md#处理共享队列)，由管理员核对草稿、截图、错误原因、共享 Blocklist 和 Stars 状态。

采集器只使用 publishable key 和设备 Auth 会话。浏览器扩展只持本机接收器的配对密钥。

## 设备授权服务

正式站的设备管理需要 Worker 和 Supabase，保留上面的本机预览方式。运行最后一项[设备管理迁移](migrations/20261212180000_toolstack_device_setup.sql)前，先核对已有活跃设备没有重名。沿用独立的审核账号，浏览器端只用该站点的登录会话。

1. 在对应项目部署 [issue-device](functions/issue-device/index.ts)。检查服务端自动提供的 `SUPABASE_URL`、`SUPABASE_PUBLISHABLE_KEYS` 与 `SUPABASE_SECRET_KEYS`，后两项使用默认命名键。不要把服务端密钥加进 Worker、安装包、浏览器或 Git。
2. 函数自行调用 Auth 验证 Bearer 会话，并用调用者身份执行受 RLS 限制的设备列表 RPC。确认保留两层检查后，在仓库根目录执行 `supabase functions deploy issue-device --project-ref <项目引用> --no-verify-jwt`。这样可使用项目当前的签名算法。仅审核员能签发新码。
3. 根据 [Worker 部署步骤](../DEVELOPMENT.md#正式部署)发布站点。管理后台的「采集设备」使用 `/api/admin/devices`。安装向导在本机随机生成设备口令，通过 HTTPS 的 `/api/setup/activate` 兑换一次性授权码，验证设备身份并退出兑换会话。授权码遵循项目的 [Auth 邮件一次性令牌有效期](https://supabase.com/docs/guides/auth/auth-email-passwordless)。停用会撤销采集权限并保留历史。
4. 用 `python -B -X utf8 supabase/local_api_smoke.py --review` 在隔离服务中验证。Windows 环境可在该命令前设置 `$env:TOOLSTACK_TEST_INSTALLER='Lite'` 或 `'Full'`，可选设置 `$env:TOOLSTACK_TEST_PACKAGE` 为解压后的 `collector` 目录。需要空闲的 7331 端口。测试使用临时数据库、真实 Auth、PostgREST 和临时证书，站点请求经测试桥接到 Worker，完整模式使用模拟模型列表。结束后清除这两个测试进程变量。

## 本地验收命令

- `node --test supabase/collection.postgres.test.cjs` 在无网络、无宿主机端口映射的临时 postgres:15-alpine 容器中，实际验证并发、接手和权限。Auth 身份用测试 JWT 声明模拟。
- `python -B -X utf8 -m unittest discover -s collector -p test_shared_queue.py` 实际经本机接收器传入收藏，用替身模拟 Supabase HTTP，覆盖授权头、会话过期后重登以及拒绝后保留待传。尚未验证托管 Supabase 的真实 Auth 和 Data API。

2026-11-30 本轮在 PostgreSQL 15.19 验证了实际唯一索引等待、一个任务 ID、一次占用、过期接手、旧凭证拒绝、三次上限、Blocklist 和匿名权限。Windows 临时目录的共享模式安装与更新通过，更新保留原配对文件。本机模式安装仍通过。

## Auth 与 Data API 本机联调

2026-12-01 在 Windows 上通过 `python -B -X utf8 supabase/local_api_smoke.py`。需要 Docker Desktop、Python 3.12 和 OpenSSL（可用 Git for Windows 附带版本）。测试启动临时 PostgreSQL、Supabase Auth v2.199.0 和 PostgREST v14.18，结束后清理容器和专用网络。服务端镜像参考 [Supabase 官方自托管配置](https://github.com/supabase/supabase/blob/master/docker/docker-compose.yml)。

两条独立 Python 采集进程使用不同的 Auth 测试账号，提交相同链接后收到一次 queued 和一次 duplicate，数据库中只有一个任务。两台模拟设备的账号并发领取时只有一台成功。占用过期后可接手，旧凭证和非持有账号都不能完成该任务。子域名拦截、无效 JWT 自动重登、访客、未登记、已停用及私有 schema 访问检查均通过。

采集器走带证书校验的 HTTPS。模拟部分只包括本机网关的 publishable key 检查和路径分流。令牌由真实 Supabase Auth 签发，由真实 PostgREST 验证。测试覆盖同一台 Windows 上的独立采集进程，实体双机联调另行验收。

## 采集与公开联调

共享库的 AI 任务成功后默认公开。命中常见凭据参数或处理中被加入 Blocklist 的链接保留为私有。后台手动录入沿用其单独的默认公开设置。Stars 来源在首次同步入队时记录，不能用网址域名或星数推断。历史仓库补图由原采集设备写入一次，原始截图保留。访客图片和列表遵循相同的公开与回收状态。

增加 Playwright 和 Chromium 后，运行 `python -B -X utf8 supabase/local_api_smoke.py --processor`。测试向真实 Chromium 提供受控 HTML 和 CSS，用模拟 DeepSeek 响应验证草稿写入过程。验证过期设备、未授权生成、无效截图和私有 schema 访问均被拒绝。

`--review` 增加采集自动公开、手机宽度下的访客搜索、手动撤回、分类联动、回收恢复、共享 Blocklist 和重试。`--stars` 再用受控 GitHub 响应验证双设备占用、过期接手、限速退避、项目补图权限、目录隔离与星数排序。`--scale` 继续测量 5000 条共享公开资源的即时搜索。联调数据在临时数据库中，完成后清理。

2026-12-01 实测共享库 5000 条记录和 80 次输入。匹配 P95 为 **0.30 ms**，输入到结果的绘制代理 P95 为 **30.00 ms**。索引首次加载后，搜索阶段产生 0 次资源接口请求。环境为 Windows 11、Intel Core i5-14500（20 逻辑处理器）、Node 24.19.0、Chromium 159.0.8154.6、1280 × 720、DPR 1、无 CPU 降速。绘制代理取输入后连续两次浏览器动画帧。

另用同一采集器实际截取了公网 example.com，生成 17,690 字节 JPEG。DeepSeek 仍使用模拟响应。当时的 GitHub 匿名 API 请求命中限速，共享入队与限速退避通过受控响应验证。

## 托管测试库验收

2026-12-12，Windows A 用 `-StarsOnly` 直接读取 GitHub 最近 3 个公开星标。测试库已有这 3 个仓库。设备登录、领取同步和提交均返回 HTTP 200，3 项星数已更新，新增 0 项，锁已释放。其他待采集任务未被领取。单次模式退出后，需再次运行或保持持续处理器开启才能检查下一轮。

同批 1 个样本此前经 Qwen 生成中文简介和分类，保存为私有草稿。通过网站审核临时发布后，独立访客可以搜索并加载截图。撤回后访客搜索无结果，截图返回 404。同步前后该草稿的文字、截图及私有状态一致。

托管端的 `safeupdate` 拒绝没有行条件的更新。升级旧测试库时须应用 [Stars 与设置修复](migrations/20261212055310_toolstack_scoped_stars_and_settings.sql)。该迁移保留权限，Stars 成功和失败都只更新当前设备及当前占用凭证对应的记录，设置只更新单例行。

同日隔离库 `--scale` 回归通过。Windows、Node 24.19.0、Chromium 159.0.8154.6，1280 × 720，DPR 1，5000 条，80 次输入。匹配 P95 为 0.40 ms，输入到第二次动画帧回调 P95 为 29.40 ms，搜索过程中无新增资源接口请求。
