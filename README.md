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

<sub>界面截图取自本地演示和独立浏览器测试。线上只展示公开资源，设为私有或移入回收站后，访客也无法再读取配图。</sub>

## 从收藏到找回

| | 怎么用 |
| --- | --- |
| **收藏** | 在 Chrome 或 Edge 点吐司图标，或按 <kbd>Alt</kbd> + <kbd>Shift</kbd> + <kbd>Z</kbd>。还可以同步指定账号最近的公开 GitHub Stars。 |
| **整理** | 采集器获取网页截图或仓库项目图，由配置的模型生成名称、中文简介、分类和标签。成功后自动展示在资源库。 |
| **管理** | 在后台修改文字、调整分类或设为私有。重复收藏不改变可见性，失败任务可以单独重试。 |
| **找回** | [全部资源](https://toolstack.learnbox.cc/)支持全量搜索。[网站收藏](https://toolstack.learnbox.cc/#sites)和 [GitHub Stars](https://toolstack.learnbox.cc/#stars)各自按用途、形态展开二级分类，可结合关键词筛选。通过浏览器收藏的 GitHub 仓库首页也归入 GitHub Stars，后台保留实际采集来源。 |

<p align="center">
  <img src="docs/images/extension.png" width="62%" alt="扩展选项显示本机采集器已连接、待发送数量和当前绑定的快捷键">
  &nbsp;
  <img src="docs/images/mobile-find.png" width="32%" alt="手机上输入白板，立即找到 Excalidraw">
</p>

## 换一台 Windows 电脑

**一套站点，多台电脑。** 站点约每小时检查一次已绑定账号最近的 500 个公开 GitHub Stars。关机期间，新项目可以先进入共享队列。任意一台已授权的完整模式电脑上线后，就能接手配图、AI 分类和自动发布。

**只浏览，打开网站即可。要收藏，安装包已带采集器和浏览器扩展。** 日常使用无需启动 Codex。已有站点的管理员可以给新电脑单独授权，原电脑的密钥和配置留在原机。

1. **下载并全部解压** [ToolStack-Windows.zip](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip)，双击 `Install.cmd`。首次安装按回车选 **1 完整模式**，换掉旧电脑也能独立处理。已有其他电脑持续处理任务，可选 **2 轻量模式**，只提交链接。
2. **连接设备**。向导提示时，请管理员在[采集设备](https://toolstack.learnbox.cc/admin#devices)填写新电脑的名字，生成一次性授权码。把码粘贴到向导。完整模式还需要在本机填写模型接口和密钥。
3. **加载扩展**。在 Chrome 或 Edge 的扩展管理页开启开发者模式，选择「加载已解压的扩展程序」，选中向导打开的安装目录下的 `extension` 文件夹。扩展会自动配对。确认系统托盘出现吐司图标，找一个公开网页试试。

[![采集设备页，可生成一次性授权码，也能单独停用旧电脑](docs/images/devices.png)](https://toolstack.learnbox.cc/admin#devices)

扩展路径可直接复制到文件夹选择框。请使用安装后的目录。

```text
%LOCALAPPDATA%\ToolStack\Windows\extension
```

**重新截图** 在后台「资源管理 → 编辑」中，已公开的收藏可以单独补图。保持一台 v0.4.2 或更新版本的完整模式采集器在线。补图失败保留原图，名称、简介和分类保持不变。

**登录自启** 提示出现时，回车确认或输入 N 跳过。启用后登录 Windows 即在系统托盘运行，右键吐司图标可退出，未启用时双击安装目录的 `start.cmd`。升级会沿用已有采集模式。若按键没有反应，先点工具栏的吐司图标，再到扩展选项检查「设置快捷键」。

[查看安装、升级和故障排查](collector/README.md) · [下载校验文件](https://github.com/goking81/toolstack-web/releases/latest/download/ToolStack-Windows.zip.sha256) · [让 Codex 帮忙安装](collector/README.md#用-codex-帮忙安装可选)

## 自己管理的资源库

后台按公开和私有状态管理资源，可以批量分类、维护标签、恢复回收站内容，也能用 Blocklist 拦截不想收录的域名。收藏时会提交网址和标题，生成简介时会将部分网页正文交给配置的模型服务。请勿提交含登录令牌或私人内容的链接。

![管理后台与资源编辑抽屉，核对截图、名称、链接、简介和分类](docs/images/admin-edit.png)

仅想试用界面，在本仓库根目录使用 Node.js 24 运行 `node server.cjs`，打开[本机预览](http://127.0.0.1:8030/)。内置 5,000 条示例记录，使用本地 SQLite。自建共享站点可参照 [Cloudflare Workers 部署步骤](DEVELOPMENT.md#正式部署) 和 [Supabase 共享队列](supabase/README.md)。

---

收藏流程参考小耳的 [wtf-was-that-site](https://github.com/Jane-xiaoer/wtf-was-that-site)，保留[原项目 MIT 许可](collector/LICENSE.xiaoer)。界面使用 [Fusion Pixel Font](public/assets/fonts/SOURCE.txt) · [字体许可](public/assets/fonts/OFL.txt) · [示例截图来源](fixtures/screenshot-sources.json)。
