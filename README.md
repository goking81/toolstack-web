[![ToolStack 土司 · 把收藏的网页，变成可搜索的工具库](docs/images/hero.png)](https://toolstack.learnbox.cc/)

<p align="center">
  <a href="https://toolstack.learnbox.cc/"><b>浏览资源库</b></a>
  &nbsp; · &nbsp;
  <a href="https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip"><b>下载 Windows 安装包</b></a>
  &nbsp; · &nbsp;
  <a href="collector/README.md">换机图解</a>
  &nbsp; · &nbsp;
  <a href="DEVELOPMENT.md">自己部署</a>
</p>

想找上次收藏的手绘白板，却忘了名字？在 **ToolStack 土司** 里搜「白板」，就能凭网页截图和一句话简介认出 Excalidraw。点击卡片，新标签页直接打开原站。

![桌面资源库，按用途和形态筛选 Notion、Visual Studio Code 和 Excalidraw](docs/images/library.png)

<sub>界面截图取自本地演示和独立浏览器测试。截图中的工具、设备名都用于演示，线上只展示管理员已公开的资源。</sub>

## 从收藏到找回

| | 怎么用 |
| --- | --- |
| **收藏** | 在 Chrome 或 Edge 点吐司图标，或按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd>。还可以同步指定账号最近的公开 GitHub Stars。 |
| **整理** | 完整模式采集器为网页截图，调用你配置的 Qwen 服务撰写中文简介、推荐分类，先保存为私有草稿。 |
| **审核** | 管理员检查截图和文字，决定哪些资源公开。重复链接自动合并，失败任务可以单独重试。 |
| **找回** | 在电脑或手机上搜索名称、简介、分类和标签。一次查全部公开资源，可组合筛选用途与形态，按最近收录、名称或 Stars 排序。 |

<p align="center">
  <img src="docs/images/extension.png" width="62%" alt="扩展选项显示本机采集器已连接、待发送数量和当前绑定的快捷键">
  &nbsp;
  <img src="docs/images/mobile-find.png" width="32%" alt="手机上输入白板，立即找到 Excalidraw">
</p>

## 换一台 Windows 电脑

**只浏览，打开网站即可。要收藏，安装包已带采集器和浏览器扩展。** 日常使用无需启动 Codex。已有站点的管理员可以给新电脑单独授权，原电脑的密钥和配置留在原机。

1. **下载并全部解压** [ToolStack-Windows.zip](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip)，双击 `Install.cmd`。旧电脑准备停用就选 **1 完整模式**。已有其他电脑持续处理任务，可选 **2 轻量模式**，只提交链接。
2. **连接设备**。向导提示时，请管理员在[采集设备](https://toolstack.learnbox.cc/admin#devices)填写新电脑的名字，生成一次性授权码。把码粘贴到向导。完整模式还需要在本机填写模型接口和密钥。
3. **加载扩展**。在 Chrome 或 Edge 的扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，选中向导打开的安装目录下的 `extension` 文件夹。扩展会自动配对。保持采集器窗口开启，找一个公开网页试试。

[![采集设备页，可生成一次性授权码，也能单独停用旧电脑](docs/images/devices.png)](https://toolstack.learnbox.cc/admin#devices)

扩展路径可直接复制到文件夹选择框。请使用安装后的目录。

```text
%LOCALAPPDATA%\ToolStack\Windows\extension
```

**重新开机后**，双击安装目录的 `start.cmd`，或在安装时选择登录自启。若按键没有反应，先点工具栏的吐司图标，再到扩展选项检查「设置快捷键」。

[查看安装、升级和故障排查](collector/README.md) · [下载校验文件](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip.sha256) · [用可选的 Codex Skill 协助安装](collector/skills/toolstack-setup/SKILL.md)

## 自己管理的资源库

后台按公开和私有状态管理资源，可以批量分类、维护标签、恢复回收站内容，也能用 Blocklist 拦截不想收录的域名。收藏时会提交网址和标题，生成简介时会将部分网页正文交给配置的模型服务。请勿提交含登录令牌或私人内容的链接。

![管理后台与资源编辑抽屉，核对截图、名称、链接、简介和分类](docs/images/admin-edit.png)

仅想试用界面，在本仓库根目录使用 Node.js 24 运行 `node server.cjs`，打开[本机预览](http://127.0.0.1:8030/)。内置 5,000 条示例记录，使用本地 SQLite。自建共享站点可参照 [Cloudflare Workers 部署步骤](DEVELOPMENT.md#正式部署) 和 [Supabase 共享队列](supabase/README.md)。

---

收藏流程参考小耳的 [wtf-was-that-site](https://github.com/Jane-xiaoer/wtf-was-that-site)，保留[原项目 MIT 许可](collector/LICENSE.xiaoer)。界面使用 [Fusion Pixel Font](public/assets/fonts/SOURCE.txt) · [字体许可](public/assets/fonts/OFL.txt) · [示例截图来源](fixtures/screenshot-sources.json)。
