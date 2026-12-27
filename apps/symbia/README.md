# Symbia 的 NSH 客户端

这是 Web、Windows 和 Android 共用的本机联调入口。三端用同一份 TSX，沿用社区原有的配色、排版、图标与插图。首页、搜索、资料浏览、发问、阅读、个人空间、他人主页、关注、通知、设置、引导、连接 Agent、任务、管理、关于和隐私由 NSH 绘制。已登录账号和角色决定可见内容。

## 第一次运行

在 Windows x64、PowerShell 7.4+、Node.js 22+ 环境，从仓库根目录运行。先准备[本地后端和测试数据库](../../tools/local/README.md)。Android 需要硬件虚拟化。请先阅读 [Android SDK 许可协议](https://developer.android.com/studio/terms)，同意后才执行带 `-AcceptSdkLicense` 的命令。只开发 Web 和 Windows 可以跳过 Android 安装。

```powershell
./tools/local/nsh-install.ps1
./tools/local/android-install.ps1 -AcceptSdkLicense
./tools/local/dev.ps1 Start
./tools/local/nsh.ps1 Start
```

安装脚本校验 [NSH 0.11.1](https://github.com/longbridge/nsh/releases/tag/v0.11.1) 的 Windows、Web、Android 包。运行环境、工具缓存、数据库和模拟器写入工作树下的 `.data`。NSH 首次检查时会下载 TypeScript 编译器。已启动 4174 时可直接运行最后一行。

需要复用本机已经配置的自部署模型时，启动后端的命令改为 `./tools/local/dev.ps1 Start -LiveModel -PostAnalysis`。此模式会将新发布或更新的公开帖子送去分析。搜索、测试账号 alice 的个人提问和写作也可以触发模型请求。带帖子上下文的“问问 AI”、公开问题解答和个人自动化沿用联调站的演示规则。更改配置前先用 `./tools/local/dev.ps1 Status` 确认现状。

## 平时预览

打开 [NSH 首页](http://127.0.0.1:4175/#/)、[帖子详情](http://127.0.0.1:4175/#/read/garden)、[我的知识](http://127.0.0.1:4175/#/me/knowledge) 或 [模型与助手](http://127.0.0.1:4175/#/settings/agent)。使用 `127.0.0.1`。[4174](http://127.0.0.1:4174/#/) 由 Rust 直接提供打包后的同一套 NSH 页面。运行 `./tools/local/nsh.ps1 PackageWeb` 后刷新此页即可检查新包。两个端口的同一浏览器共享站点 Cookie，切换账号后请刷新另一页。原生客户端的联调会话只在运行期间保留。

| PowerShell 命令 | 用途 |
| --- | --- |
| `./tools/local/nsh.ps1 Start` | 同时启动或复用 Web 服务、Windows 原生窗口与 Android 模拟器 |
| `./tools/local/nsh.ps1 Web` | 只启动网页开发服务和本地网关 |
| `./tools/local/nsh.ps1 Windows` | 启动网页开发服务、网关和 Windows 窗口 |
| `./tools/local/nsh.ps1 Android` | 启动网页开发服务、网关和专用模拟器，真机见 [Android 联调](../../tools/local/android.md) |
| `./tools/local/nsh.ps1 Status` | 检查后端、网关和三端共五个本机端口的连通性 |
| `./tools/local/nsh.ps1 PackageWeb` | 重新打包供本地 Rust 服务使用的 Web 应用 |
| `./tools/local/nsh.ps1 Check` | 运行 NSH 类型检查 |
| `./tools/local/nsh.ps1 Test` | 运行编辑器、授权表单、网关及 NSH 隔离网络测试 |
| `./tools/local/nsh.ps1 Smoke` | 用无界面运行时在三种视口验证只读流程，依赖已启动的 4175 和测试库里的 alice、bob、garden 及已生成的分析 |

保存 TSX 会触发三端自动重载。修改独立编辑器模块后重新打开发布页，修改网页桥接脚本后刷新浏览器。首页空闲时每 30 秒刷新一次数据，进入其他页面会按需请求数据。需要排查时查看 `.data/nsh-preview/` 下的各端日志。

## 代码和运行边界

- [App.tsx](App.tsx) 分派页面，[core.ts](core.ts) 管理路由、账号和网络。接口和图片都通过 [本地网关](../../tools/local/nsh-preview.mjs) 访问现有 Rust 服务 4174。数据库连接信息只在后端。网页热更新使用 8811，Windows 使用 8812，Android 使用 8813。模拟器通过 ADB 反向转发访问电脑的 4175 和 8813。
- [发布、重新编辑与待确认草稿](editor/editor.js) 共用现有 ProseMirror 编辑组件，用 WebView 保留富文本选择、输入法、图片和撤销行为。Web 端在同源 iframe 加载 `/editor/index.html`，Windows 和 Android 使用 WebView。导航由 NSH 处理。头像裁剪的最后一步使用本地离线 WebView 编码 JPEG。
- 联调使用现有测试账号。外部客户端的 OAuth 授权页仍在服务端浏览器流程中，客户端没有代替用户授权的入口。
- 图标在 [icons](icons) 中统一维护。共享编辑器回归测试用 `node --test "tools/browser/community-*.test.mjs"`。
- 网关只供本机开发。对外分发前还需要生产 HTTPS 地址、正式登录回调、会话持久化及各平台签名配置。
