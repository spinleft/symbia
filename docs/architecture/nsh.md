# NSH 界面架构

Web、Windows 和 Android 共用 [apps/symbia](../../apps/symbia/README.md) 下的 TSX 页面。[App.tsx](../../apps/symbia/App.tsx) 分派路由，[core.ts](../../apps/symbia/core.ts) 管理账号、导航状态和网络请求。网页使用哈希路由，例如 `/#/me/knowledge`。客户端通过 HTTP 访问 Rust 服务，数据库、模型密钥和权限检查留在后端。

## 富文本编辑

新帖、重编和待确认稿共用 [NSH RichEditor](../../apps/symbia/composer)。编辑器与页面使用同一个账号和 API 会话。[工具栏](../../apps/symbia/composer/toolbar.tsx)、[帖子收集箱](../../apps/symbia/composer/collection.tsx)和[写作 Agent](../../apps/symbia/composer/agent.tsx)在同一份文档上操作，插图和引用随正文一起撤销、重做。

[文档转换](../../apps/symbia/composer/document.ts)在读取和提交时处理两种格式。私有草稿保留结构化文档，发布时生成 Markdown 正文、附件清单和带版本的帖子引用。封面独立于正文图片。已有帖子和服务器草稿可以继续编辑。

[草稿同步](../../apps/symbia/composer/storage.ts)通过 `/home/composer` 按账号和版本读写。[本机恢复](../../apps/symbia/composer/storage-recovery.ts)按站点、账号和编辑目标隔离。[浏览器](../../apps/symbia/composer/storage-web.ts)优先使用 IndexedDB 并用本地存储暂存文字，原生端使用 NSH Storage。已同步图片可按草稿版本恢复。新图片过大或本机存储空间不足时，本地备份可能失败，请等服务器确认保存后再关闭应用。

## 本机联调

[Windows 开发指南](../../apps/symbia/README.md)列出了 SDK 安装、预览和检查命令。Rust 服务监听本机 4174，开发网关在 [4175](http://127.0.0.1:4175/#/) 提供预览并转发接口请求。三端使用同一后端和测试数据库。修改 TSX 可触发自动重载。

- 运行 `./tools/local/nsh.ps1 Check` 检查类型。
- 运行 `./tools/local/nsh.ps1 Test` 检查网关和客户端。
- 启动开发服务、准备测试数据后，运行 `./tools/local/nsh.ps1 Smoke` 检查多个视口的只读流程。

## 部署

按[构建说明](../../README.zh-CN.md#本地体验)使用 NSH 打包 Web 应用。[Rust 静态资源服务](../../crates/server/src/assets.rs)默认从 `target/nsh-web` 读取打包结果，也可用 `SYMBIA_NSH_DIR` 指向包含 `index.html` 的目录。发布页随应用一起打包。原生登录使用的 `/native/ready` 是由 Rust 提供的空白页，供[设备登录组件](../../apps/symbia/device.tsx)加载后发起一次性会话绑定。生产环境无需运行开发网关。容器部署和数据库配置见[部署手册](../deployment/README.md)。
