---
name: toolstack-setup
description: Install, update, pair, and diagnose the ToolStack Windows bookmark collector for the Chrome or Edge profile the user chooses.
---

# ToolStack Windows 收藏采集安装

定位用户的 ToolStack 代码目录，再用 [采集器说明](../../README.md) 核对当前版本的接入范围。若本 Skill 已单独安装，改读 ToolStack 代码目录中的 collector/README.md。

- **安装**：在用户指定电脑上，从项目的 collector 目录执行 install.ps1。本机模式需要 ToolStack SQLite；已有专用 Supabase 项目时按共享说明加 -Shared，并通过启动提示配置设备账号。配置文件位于本机安装目录，其中的配对密钥只供该浏览器扩展使用。
- **配对**：启动已安装的采集器。在用户选定的 Chrome / Edge 配置中加载 extension 目录。打开扩展设置，手动选择本机 collector.json。出现快捷键冲突时，在扩展快捷键页检查 Shift+Alt+Z。
- **验证**：收藏一个允许收录的测试页面，确认 ToolStack 土司书签夹中出现该页，本机模式检查后台出现“已收录为私有”。共享模式检查扩展显示“已加入共享采集队列”，并由授权项目会话核对任务。同一链接重复收藏只保留一条资源。
- **更新或诊断**：停止现有采集器，再用 update.ps1 更新原安装目录。配置保留，浏览器需重新加载扩展。用 receiver.py check 确认本机模式的数据库或共享模式配置，并检查接收器 7331 端口，再查看扩展待发送数量和后台采集记录。不要向聊天展示配对密钥。
- **处理共享任务**：依据采集说明安装 Playwright 和 Chromium 后，另开 PowerShell 运行 `pwsh -NoProfile -File start.ps1 -Process`。共享网站的采集记录可审核截图和草稿、核对失败原因及重试。Stars 数量与间隔按采集说明单独设置。
- **仅验证 Stars**：在共享安装目录配置好账号、数量与间隔后，运行 `pwsh -NoProfile -File start.ps1 -StarsOnly`。对照共享队列的最近成功时间、扫描数和新增数。单次检查不会领取其他待采集任务，也不会调用模型。
- **自动启动**：仅在用户选用且使用本机模式时给 install.ps1 加 -AutoStart。共享联调保持手动启动。验证实际登录后的启动行为，再称自启动通过。

本 Skill 负责安装和维护。采集由浏览器扩展和 Python 程序独立运行。
