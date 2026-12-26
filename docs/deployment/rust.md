# Rust 构建与验收

新服务器部署与备份见[部署手册](README.md)。本页使用本机隔离的 PostgreSQL 17。服务不自动加载项目根目录的 `.env`。

## 从源码启动本地演示

推荐 Rust 1.100.0、PostgreSQL 17 和与 [Cargo.lock](../../Cargo.lock) 一致的 wasm-bindgen CLI。以下 PowerShell 示例从仓库根目录执行，替换成本机有权限的账号。演示库首次使用时应为空。

```powershell
createdb symbia_demo
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
cargo run --locked --release -p xtask -- web
cargo build --locked --release -p symbia-server -p symbia-worker -p symbia-mcp
$env:SYMBIA_DEMO_DATABASE_URL = "postgres://localhost/symbia_demo"
./target/release/symbia-server --demo
```

打开[首页](http://localhost:3000/)，选择演示身份并发表一条虚构记录。空库中不会预置帖子。通过[图谱验收](../protocol/knowledge-graph.md)核对来源和版本。演示服务只监听回环地址，使用模拟模型和可切换身份。若只开发 API，可以跳过 WASM 构建。Windows 开发机使用 x64 MSVC。Linux 桌面依赖见 [CI](../../.github/workflows/rust.yml)。

- `xtask web` 校验 CLI 版本，编译浏览器模块，发布带指纹的 JS、WASM、字体许可证及压缩副本。默认根目录为 `target/gpui-web`。用 `WASM_BINDGEN` 指向非默认可执行文件，用 `SYMBIA_GPUI_DIR` 指定资源根目录。只需部署 `current.txt` 和它指向的完整目录。服务启动时校验目录中的 `client-api.txt`，仅提供本次构建。`SYMBIA_GPUI=off` 可关闭交互加载。
- `cargo run --locked -p symbia-desktop -- http://127.0.0.1:3000/` 启动桌面客户端。公开阅读无需凭据。本人尝试的预览权限和撤销流程见[桌面说明](../../crates/desktop/README.md)。
- `symbia-mcp` 提供 stdio 连接。配置与授权见 [MCP 指南](../protocol/README.md)。

## 本机测试

指定本机独立的 `*_test` 数据库，角色需能创建临时数据库和 schema。HTTP 测试会生成随机数据库，测试结束后清理。GitHub 本地检查需要端口 3391 空闲。

```powershell
createdb symbia_test
$env:TEST_DATABASE_URL = "postgres://localhost/symbia_test"
cargo test --locked
cargo test --locked -- --include-ignored --skip github_live --skip image_compatibility --skip desktop_authorization_and_attempt_round_trip
cargo test --locked -p symbia-client -p symbia-ui -p symbia-desktop
cargo run --locked -p xtask -- wiki
```

- [HTTP 与任务测试](../../crates/server/tests/http.rs)启动真实服务，检查公开讨论和来源变更、权限和本地登录跳转。测试数据使用模拟模型。需要检查浏览器交互、窄屏、无脚本 HTML 和实际写入时，另见[浏览器验收](../../tools/browser/README.md)。
- 若只检查[首次启动和重启](../../crates/server/tests/startup/mod.rs)，运行 `cargo test --locked -p symbia-server --test http -- --ignored startup::`。正式模式用两个进程并发启动同一个空库，再次启动时检查实例标识和空内容。演示模式用普通成员发首帖，重启后检查原文、搜索、变化流和待处理任务。
- [数据库回归测试](../../crates/postgres/tests/postgres.rs)可单独运行 `cargo test --locked -p symbia-postgres -- --include-ignored`。新增反例后应只显示还有独立依据的回答段落。失去最后一组依据时，回答应从问题详情和搜索中移除，变化流应通知客户端该回答已失效。
- 图片兼容性测试使用 17 组固定样本和一张超限图片，核对 WebP 结果和请求签名。设置 `SYMBIA_VIPS_LIBRARY` 为可信 libvips 8.18.8 动态库绝对路径，再运行 `cargo test --locked -p symbia-images --test compatibility -- --ignored`。Linux 可用 `sh scripts/libvips-linux.sh /absolute/path/codec` 提取经 SHA-512 校验的共享库。
- 桌面联测另需在演示服务设置 `SYMBIA_NATIVE_AUTH=on`，测试进程设置 `SYMBIA_DESKTOP_TEST_URL=http://127.0.0.1:3000`，运行 `cargo test --locked -p symbia-client --lib desktop_authorization_and_attempt_round_trip -- --ignored`。

## 登录和模型验收

默认仅运行本机测试。单独执行 `cargo test --locked -p symbia-server --test http -- --ignored --exact github_launch --nocapture` 可核对跳转地址、PKCE 和待完成授权，检查不会向 GitHub 发送请求。身份模块另有本地回调与会话验证。

真实登录使用独立 GitHub 测试应用，回调为 `http://127.0.0.1:3391/api/v1/auth/github/callback`。将 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 各写一行放在根目录忽略文件 `.env.oauth.local`。仅在有测试应用时，在独立终端设置 `SYMBIA_GITHUB_LIVE=1` 并执行以下命令。在独立浏览器配置中打开打印的地址并手工授权，最多等待五分钟。

```sh
cargo test --locked -p symbia-server --test http -- --ignored --exact github_live --nocapture
```

真实模型检查可能产生实际费用，独立运行且不写入社区账本。仅在进程环境中提供专用的 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL` 和 `PUBLIC_LLM_API_KEY`，设置足够完成一次预留的预算（默认令牌配置可用 `PUBLIC_BUDGET_TOKENS=16384`）。执行 `cargo run --locked --release -p symbia-inference --example provider-check -- --live`。它向服务发送虚构测试样本，不连接社区数据库。

## Docker 交付验收

服务端使用仓库根目录的 [Dockerfile](../../Dockerfile) 和 [compose.yaml](../../compose.yaml)。构建、初始化和数据保护见[自托管手册](README.md)。[Linux CI](../../.github/workflows/rust.yml) 在独立 Compose 项目中检查服务健康、公开阅读、工作台、压缩资源、独立任务和 PostgreSQL 恢复。使用本机合成测试数据，验证过程无需 GitHub 凭据或真实模型。

[桌面客户端](../../crates/desktop/README.md)单独构建。Windows 用户可以运行 `./scripts/gpui-package.ps1` 并在客户端的 `instance.txt` 配置自建实例的 HTTPS 公开阅读地址。
