# 浏览器黑盒验收

这组可选测试从 HTTP 地址访问 Rust 服务，用 Playwright 操作浏览器。站点构建、运行和打包均不依赖此目录。以下命令在仓库根目录执行。

## 准备演示

1. 按 [GPUI 构建说明](../../crates/ui/README.md) 生成浏览器资源。
2. 为本次测试新建空的本机 PostgreSQL 数据库，把连接串放入 `SYMBIA_DEMO_DATABASE_URL`。仅使用可丢弃的测试库。测试程序不会自动清空数据。
3. 在一个终端启动演示。授权测试需要 `SYMBIA_NATIVE_AUTH=on`。演示使用内置模型回答，不要求外部模型凭据。若要运行下文的写入测试，启动服务前必须将 `SYMBIA_VIPS_LIBRARY` 设为本机已验证的 libvips 8.18.8 动态库的绝对路径。缺少该配置会禁用图像上传并返回 HTTP 503。

```powershell
$env:PORT = "3386"
$env:SYMBIA_NATIVE_AUTH = "on"
$env:SYMBIA_GPUI = "on"
$env:SYMBIA_GPUI_DIR = "target/gpui-web"
$env:PUBLIC_WORKER = "off"
$env:PERSONAL_AUTOMATION = "off"
cargo run --locked -p symbia-server -- --demo
```

## 安装与执行

在另一个终端临时安装 Playwright。Windows 使用已安装的 Microsoft Edge。Linux 使用 Playwright 的 Chromium，首次运行时执行安装浏览器与系统依赖的命令。

```sh
npm install --prefix tools/browser --no-save --package-lock=false playwright@1.66.0
# Linux
node tools/browser/node_modules/playwright/cli.js install --with-deps chromium
```

在 PowerShell 设置 `$env:SYMBIA_READER_TEST_URL = "http://127.0.0.1:3386"`，在 Bash 中用 `export SYMBIA_READER_TEST_URL=http://127.0.0.1:3386`。地址应只包含协议、回环 IP 和端口。阅读测试在浏览器内构造匿名示例，不要求启动时预置任何内容。

```sh
node tools/browser/connect.mjs
node tools/browser/gpui-smoke.mjs
node tools/browser/gpui-workspace-smoke.mjs
node tools/browser/consent.mjs
node tools/browser/rust-web-live.mjs
```

| 脚本 | 验收范围 |
| --- | --- |
| `connect.mjs` | 12 种客户端、三种安装链接的编码、配置与技能包、匿名及授权自检、失败后重试、真实查询回执、移动布局和复制被拒。使用模拟剪贴板，不启动外部客户端 |
| `gpui-smoke.mjs` | 无脚本阅读、安装指南、WASM 故障、空首页、知识图谱与引用、详情、版本、来源、返回、输入法、搜索与拦截的账号操作 |
| `gpui-workspace-smoke.mjs` | 实际加载服务端 GPUI，拦截工作台请求，检查多问题与多实践、成员回答、追问与解决状态、知识点审核、定向反例、作者纠正、引用版本、空间授权和投稿待审箱。模拟切号和稿件版本冲突会出现预期的 HTTP 409 |
| `consent.mjs` | 使用演示身份测试桌面授权的拒绝、回环回调、降为只读与撤销。它会写入演示会话和临时授权 |
| `rust-web-live.mjs` | 默认只读，检查资源指纹、压缩协商、响应头及未注册路径 |

兴趣推荐可以用 `cargo test --locked -p symbia-ui --lib personal_interests_are_scoped_and_only_count_once` 单独验收。浏览器手工复核时，在已登录的演示账号中关注作者、赞同或收藏帖子，打开首页的「按我的兴趣推荐」，或直接访问 `/saved?tab=recommended`。关闭个人面板后首页恢复匿名顺序，切换账号不应保留上一位成员的排序。

## 演示写入

只对全新演示库运行一次。以下命令验证 `demo` 与 `answersReady` 后，以演示身份实际发布四篇内容。第二篇引用第一篇，附两个问题和两张测试图片。第三篇通过快速提问入口发布。脚本核对双向引用与 WebP 转码，针对第三篇的问题申请模拟解答并撤回。

第四篇来自独立的助手请求。脚本用浏览器创建只含 `draft:create` 的临时测试令牌，验证同一事件重试只生成一份私密稿、本人编辑后仍不能匿名检索、确认新版本后仅公开核对过的文字。令牌测试期间不截图，结束时撤销该令牌。四篇内容及其问题会留在演示库中。

```sh
node tools/browser/rust-web-live.mjs --write-demo
```

截图位于 `target/gpui-smoke`、`target/gpui-workspace` 和 `target/gpui-live`。所有测试只在本机执行。不要把演示数据库、截图或本目录下的 `node_modules` 放入发布包。

## 跨客户端的端到端测试

使用 Node 22 或以上和已构建的本机 release 桥接程序。在可丢弃的回环演示库执行 [agent-roundtrip.mjs](agent-roundtrip.mjs)，使用演示账号 carol。脚本创建合成私密记录和公开原文，结束时尝试撤销两份凭据、恢复原保存模式并登出。批准稿件时使用网页会话 API。浏览器点击操作由 `rust-web-live.mjs` 单独验证。

```powershell
cargo build --locked --release -p symbia-mcp
$env:SYMBIA_READER_TEST_URL = 'http://127.0.0.1:3398'
node tools/browser/agent-roundtrip.mjs --write-demo
```

默认测试 HTTP 回环回调。要验证精确 HTTPS 回调，在启动隔离服务前将 `SYMBIA_MCP_HTTPS_REDIRECTS` 设为 `https://client.example/auth/cb`，运行脚本时设 `SYMBIA_TEST_HOSTED_CALLBACK=1`。脚本只在内存校验重定向，不访问该域名。
