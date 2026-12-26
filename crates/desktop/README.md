# 共栖原生桌面与本人尝试

默认匿名浏览公开内容，个人操作由系统浏览器处理。桌面试验仅增加本人尝试的读取、步骤与结果续记，并提供独立的授权和断开入口。网页端继续办理新建尝试、发布、审核、模型连接和支出。未获授权的桌面不显示私密记录。

点击「投稿待审箱」会在系统浏览器打开当前站点的 `/proposals`。请在浏览器确认账号，核对助手准备的内容和引用，再决定编辑、公开或忽略。桌面授权不授予读取或审核稿件的权限。

## 在本机演示

使用隔离 PostgreSQL 测试库。保留现有迁移与表结构。两个终端都要显式开启开关，否则仍为匿名阅读器或提示站点未开放桌面预览。

```powershell
$env:SYMBIA_DEMO_DATABASE_URL = "postgres://postgres@127.0.0.1:54693/identity_native_test"
$env:PORT = "3369"
$env:SYMBIA_NATIVE_AUTH = "on"
cargo run --locked -p symbia-server -- --demo
```

```powershell
$env:SYMBIA_NATIVE_AUTH = "on"
cargo run --locked -p symbia-desktop -- http://127.0.0.1:3369/
```

1. 先在同一站点的系统浏览器登录，并在网页工作区创建一条私密尝试。
2. 在桌面选择「个人空间」和「连接桌面端」，核对浏览器显示的站点、账号及桌面窗口内的八位代码。拒绝自己没有发起的连接。
3. 默认只读。要续记，请另行勾选记录权限并同意。授权后返回桌面，选择一条记录。可查看当时版本、当前版本与原始条件。当来源撤回或失效时原文由服务端隐藏。
4. 输入步骤、观察结果，按需选择结论。核对后再保存。每次确认使用原修订号及独立幂等键。请求结果未知时可重试原请求，冲突后先刷新。离开窗口会清除未保存编辑。
5. 从桌面断开，或在浏览器打开站点的 `/desktop/connections` 单独撤销记录权限、断开整条连接。退出授权时所用的网页会话同样会让凭据失效。应用进程退出会丢弃本地凭据。

## 授权边界

- 此预览默认关闭。服务在演示、本机开发或专门的非生产 HTTPS 实例上才可启用。设置 `SYMBIA_ENV=production` 时禁用。生产部署保持关闭。
- 原生客户端只把请求引用交给系统浏览器，使用 S256 绑定本机随机校验串。请求有效期三分钟，首次查看同意页后绑定浏览器会话。浏览器只向已绑定的本机监听端口回传有效期一分钟的一次引用。回跳不包含访问凭据、用户资料或授权校验串。
- Cookie 跨端口共享。为隔离本机站点，访问 `127.0.0.1` 时监听 `127.0.0.2`，其他受信站点监听 `127.0.0.1`。只接受字面 IPv4 回环地址、临时端口和固定路径。若系统无法绑定第二个回环地址，可在浏览器和桌面都使用 `localhost` 访问同一个演示服务。
- 桌面凭据仅用于独立的 `/desktop` 资源，最长十分钟且不可续期。客户端仅在内存持有，服务端仅保存其摘要及授权元数据。桌面凭据不进入网页会话、普通 REST、MCP、URL、历史记录或本地偏好。每次数据操作复核授权、会话与封禁状态。仅向已有应用层转发本人尝试查询和受限的记录字段。
- 窗口隐藏时清空私密视图，恢复前重新读取并核验授权。前台每五秒检查授权。网络故障或撤销会清空视图。服务端状态仅在当前进程有效，重启后要求重新授权。此版本面向单实例测试，尚未启用生产桌面授权。

## 验证

以下测试只针对本机隔离演示实例。Rust 联测会将演示用户 Alice 的经验模式设置为私密，创建并删除测试尝试。Chromium 使用独立上下文及演示用户 Bob。

```powershell
$env:SYMBIA_DESKTOP_TEST_URL = "http://127.0.0.1:3369"
cargo test --locked -p symbia-client --lib native:: -- --include-ignored
cargo test --locked -p symbia-identity desktop::
node tools/browser/consent.mjs http://127.0.0.1:3369
```

Rust 联测覆盖实际回环监听、错误校验串、引用重放、读写与版本冲突、降权、断开，以及跨资源拒绝。浏览器测试检查账号、核对码、拒绝、同意、回跳无 Cookie 与 Referrer、写入权限撤销和整条连接撤销。
## 原生压缩包

在对应系统上使用原生 Rust 工具链和项目锁文件构建。压缩包包含应用、LICENSE、字体许可和可编辑的 `instance.txt`，由 SHA-256 文件校验内容。测试包没有发布签名。macOS 包未公证。

| 平台 | 运行命令 | target/packages 中的文件 |
| --- | --- | --- |
| Windows x64 | `powershell -File scripts/gpui-package.ps1` | `symbia-desktop-windows-x64.zip` |
| Linux x64 GNU | `bash scripts/gpui-package.sh` | `symbia-desktop-linux-x64.tar.gz` |
| macOS Apple Silicon | `bash scripts/gpui-package.sh` | `symbia-desktop-macos-arm64.tar.gz` |
| macOS Intel | `bash scripts/gpui-package.sh` | `symbia-desktop-macos-x64.tar.gz` |

可将公开 HTTPS 阅读地址作为脚本第一个参数传入。默认指向本机 `http://127.0.0.1:3000/`。Linux 和 macOS 脚本会解压新包，比对文件，再运行解压后的 `--check-instance`，此步骤无需图形会话且不会发出网络请求。在放置压缩包的目录中使用 `sha256sum -c <文件名>.sha256` 或 macOS 的 `shasum -a 256 -c <文件名>.sha256` 复核。

解压后将 `instance.txt` 改为受信任站点地址。Windows 运行 `symbia-desktop.exe`，Linux 运行 `./symbia-desktop`，macOS 打开 `Symbia.app`。配置文件应与可执行文件或整个应用包同级。
