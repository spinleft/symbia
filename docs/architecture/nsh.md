# NSH 界面架构

Web、Windows 和 Android 共用 [apps/symbia](../../apps/symbia/README.md) 下的 TSX 页面。[App.tsx](../../apps/symbia/App.tsx) 分派路由，[core.ts](../../apps/symbia/core.ts) 管理账号、导航状态和网络请求。网页使用哈希路由，例如 `/#/me/knowledge`。客户端通过 HTTP 访问 Rust 服务，数据库、模型密钥和权限检查留在后端。

## 富文本编辑

发布、重新编辑和待确认草稿复用 [ProseMirror 编辑器](../../apps/symbia/editor)。NSH 管理页面导航。Web 通过同源 iframe 打开编辑器，Windows 和 Android 使用 WebView。选区、输入法、撤销和正文图片操作在编辑器内完成。修改编辑器后重新打开发布页。

## 本机联调

[Windows 开发指南](../../apps/symbia/README.md)列出了 SDK 安装、预览和检查命令。Rust 服务监听本机 4174，开发网关在 [4175](http://127.0.0.1:4175/#/) 提供预览并转发接口请求。三端使用同一后端和测试数据库。修改 TSX 可触发自动重载。

- 运行 `./tools/local/nsh.ps1 Check` 检查类型。
- 运行 `./tools/local/nsh.ps1 Test` 检查网关和客户端。
- 启动开发服务、准备测试数据后，运行 `./tools/local/nsh.ps1 Smoke` 检查多个视口的只读流程。

## 部署

按[构建说明](../../README.zh-CN.md#本地体验)使用 NSH 打包 Web 应用。[Rust 静态资源服务](../../crates/server/src/assets.rs)默认从 `target/nsh-web` 读取打包结果，也可用 `SYMBIA_NSH_DIR` 指向包含 `index.html` 的目录。编辑器从 `apps/symbia/editor` 独立加载，部署到其他位置时设置 `SYMBIA_EDITOR_DIR`。生产环境无需运行开发网关。容器部署和数据库配置见[部署手册](../deployment/README.md)。
