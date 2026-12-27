# Rust 构建与验收

新服务器部署与备份见[部署手册](README.md)。本页使用本机隔离的 PostgreSQL 17。服务不自动加载项目根目录的 `.env`。

## 从源码启动本地演示

推荐 Rust 1.100.0、PostgreSQL 17 和 NSH 0.11.1。以下 PowerShell 示例从仓库根目录执行，替换成本机有权限的账号。演示库首次使用时应为空。

```powershell
createdb symbia_demo
./tools/local/nsh-install.ps1
./.data/nsh-sdk/nsh/bin/nsh.exe package --offline --target web apps/symbia -o target/nsh-package
$env:SYMBIA_NSH_DIR = (Resolve-Path target/nsh-package/Symbia).Path
cargo build --locked --release -p symbia-server -p symbia-worker -p symbia-mcp
$env:SYMBIA_DEMO_DATABASE_URL = "postgres://localhost/symbia_demo"
./target/release/symbia-server --demo
```

打开[首页](http://localhost:3000/)，用演示身份发表一条虚构记录。空库中不会预置帖子。通过[图谱验收](../protocol/knowledge-graph.md)核对来源和版本。演示服务只监听回环地址，使用模拟模型。只开发 API 时可以跳过 NSH 构建，这时访问首页会收到 503。

- `SYMBIA_NSH_DIR` 指向包含 `index.html` 和配套资源的完整目录，默认值为 `target/nsh-web`。编辑器单独从 `SYMBIA_EDITOR_DIR` 提供，默认值为 `apps/symbia/editor`。从仓库根目录启动时无需改动编辑器路径。Web 与 API 使用同一站点，浏览器通过 `/bridge.js` 处理页面导航。
- 在使用 glibc 2.39 或更新版本的 Linux x86-64 或 ARM64 上，执行 `sh scripts/nsh-linux.sh "$PWD/.data/nsh-sdk" web` 安装 CLI 与 Web 运行时。运行 `./.data/nsh-sdk/nsh/bin/nsh package --offline --target web apps/symbia -o target/nsh-package`，然后 `export SYMBIA_NSH_DIR="$PWD/target/nsh-package/Symbia"`。
- Windows x64 本地开发和 Android 模拟器预览见 [NSH 客户端](../../apps/symbia/README.md)。
- `symbia-mcp` 提供 stdio 连接。配置与授权见 [MCP 指南](../protocol/README.md)。

### 验收个人知识自动整理

Web 服务默认使用 `PERSONAL_AUTOMATION=wake`，启动、访问或相关写入时检查待办任务。`resident` 还会定期检查。`off` 停止个人任务处理并禁止开启新规则，仍允许本人撤销授权。各模式下，新账号的知识自动整理都默认关闭。

1. 在演示服务打开[经验保存](http://localhost:3000/#/settings/experience)，确认保存方式为「手动保存」或「自动私密保存」。进入[设置 → 模型与助手](http://localhost:3000/#/settings/agent)，在「自动整理我的知识」中选择内置模拟模型，核对首次整理范围与数量。本人已发布的帖子、当前收藏中仍公开的帖子和已有的 `personal` 经验均应计入，收藏自己的帖子只计一次。若从 `006 knowledge_automation` 升级到 `007 knowledge_history`，旧授权不会自动导入历史资料。先停用旧规则，再明确授权新范围。
2. 勾选同意，点击「授权并开启」，在[我的 Agent](http://localhost:3000/#/me/agent)核对首次整理进度。待处理、成功、失败按任务计数，一条资料可能产生多条命题，也可能没有可提取的命题。打开[我的知识](http://localhost:3000/#/me/knowledge)，展开依据核对原文和来源。结果较多时可点「加载更多」查看全部。
3. 新发一篇测试帖，正文写「这次实测等待时间缩短了 12 秒。」。确认增量任务完成后能在「我的知识」看到结果。修改本人帖子、新增收藏、新增或更新个人经验也会触发整理。演示模型只复用已有命题或摘录明确的测量结果，不会调用付费模型。
4. 在「设置 → 模型与助手」停用自动整理，检查未完成的任务已取消，已有结果仍可查看。停用期间再发帖，然后重新开启。确认首次整理不重跑，停用期间的帖子不自动补入。公开图谱提取仍由 `PUBLIC_WORKER` 单独控制。

正式连接达到月度额度后，可通过 `/home/knowledge-rule` 的 `pausedForBudget` 核对暂停状态。若授权仍有效，未计费的待处理任务会在下个 UTC 月额度恢复后继续。已计费或计费状态不明的请求不会自动重试。

## 本机测试

指定本机独立的 `*_test` 数据库，角色需能创建临时数据库和 schema。HTTP 测试会生成随机数据库，测试结束后清理。GitHub 本地检查需要端口 3391 空闲。

```powershell
createdb symbia_test
$env:TEST_DATABASE_URL = "postgres://localhost/symbia_test"
cargo test --locked
cargo test --locked -- --include-ignored --skip github_live --skip image_compatibility --skip full_8k_upload_and_pixel_boundary
./tools/local/nsh.ps1 Check
./tools/local/nsh.ps1 Test
cargo run --locked -p xtask -- wiki
```

- [HTTP 与任务测试](../../crates/server/tests/http.rs)启动真实服务，检查公开讨论和来源变更、权限和本地登录跳转。测试数据使用模拟模型。需要检查打包后的 Web 客户端、窄屏交互和 Agent 发布时，另见[浏览器验收](../../tools/browser/README.md)。
- 若只检查[首次启动和重启](../../crates/server/tests/startup/mod.rs)，运行 `cargo test --locked -p symbia-server --test http -- --ignored startup::`。正式模式用两个进程并发启动同一个空库，再次启动时检查实例标识和空内容。演示模式用普通成员发首帖，重启后检查原文、搜索、变化流和待处理任务。
- [数据库回归测试](../../crates/postgres/tests/postgres.rs)可单独运行 `cargo test --locked -p symbia-postgres -- --include-ignored`。新增反例后应只显示还有独立依据的回答段落。失去最后一组依据时，回答应从问题详情和搜索中移除，变化流应通知客户端该回答已失效。
- 图片测试用 17 组固定样本核对 WebP 结果和请求签名，并检查 5 张图的上传上限、8192 × 4320 图片转为 3840 × 2025 WebP，以及超出像素上限时的拒绝行为。设置 `SYMBIA_VIPS_LIBRARY` 为可信 libvips 8.18.8 动态库绝对路径，再运行 `cargo test --locked -p symbia-images --test compatibility -- --include-ignored`。Linux 可用 `sh scripts/libvips-linux.sh /absolute/path/codec` 提取经 SHA-512 校验的共享库。
- 使用 `cargo test --locked -p symbia-server --test native_session -- --ignored` 单独检查原生会话的授权和撤销。测试根据 `TEST_DATABASE_URL` 创建隔离库并启动服务。

## 登录和模型验收

默认仅运行本机测试。单独执行 `cargo test --locked -p symbia-server --test http -- --ignored --exact github_launch --nocapture` 可核对跳转地址、PKCE 和待完成授权，检查不会向 GitHub 发送请求。身份模块另有本地回调与会话验证。

真实登录使用独立 GitHub 测试应用，回调为 `http://127.0.0.1:3391/api/v1/auth/github/callback`。将 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 各写一行放在根目录忽略文件 `.env.oauth.local`。仅在有测试应用时，在独立终端设置 `SYMBIA_GITHUB_LIVE=1` 并执行以下命令。在独立浏览器配置中打开打印的地址并手工授权，最多等待五分钟。

```sh
cargo test --locked -p symbia-server --test http -- --ignored --exact github_live --nocapture
```

真实模型检查可能产生实际费用，独立运行且不写入社区账本。仅在进程环境中提供专用的 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL` 和 `PUBLIC_LLM_API_KEY`，设置足够完成一次预留的预算（默认令牌配置可用 `PUBLIC_BUDGET_TOKENS=16384`）。执行 `cargo run --locked --release -p symbia-inference --example provider-check -- --live`。它向服务发送虚构测试样本，不连接社区数据库。

## Docker 交付验收

服务端使用仓库根目录的 [Dockerfile](../../Dockerfile) 和 [compose.yaml](../../compose.yaml)。构建、初始化和数据保护见[自托管手册](README.md)。[Linux CI](../../.github/workflows/rust.yml) 在独立 Compose 项目中检查服务健康、NSH 首页、编辑器、压缩资源、独立任务和重启后的签名一致性。使用本机合成测试数据，验证过程无需 GitHub 凭据或真实模型。

## 打包 Windows 和 Android

本机安装 Node.js 22 或更新版本及对应的 NSH 运行时。Windows 默认使用上方安装的 CLI，其他环境从 PATH 查找 `nsh`。也可用 `NSH_CLI` 指定可执行文件。Linux 上构建 Android 时，运行 `sh scripts/nsh-linux.sh "$PWD/.data/nsh-sdk" android` 并将 `.data/nsh-sdk/nsh/bin` 加入 PATH。Android 构建还需 JDK 和 Android SDK。

- 在相应构建机运行 `node scripts/package-native.mjs windows --check` 或 `node scripts/package-native.mjs android --check`。CI 使用临时副本、无效测试域名和调试签名，构建结束即删除产物。
- 打包自建站点时，将 `SITE_URL` 设为可信站点的 HTTPS 源地址，例如 `https://community.example.org`，去掉 `--check` 后执行对应命令。脚本在临时副本里同时更新服务地址、网络和 WebView 允许访问的主机，保留本地预览配置。
- Windows 产物为 `target/packages/windows/Symbia.zip`。Android 还需通过环境变量提供 `NSH_KEYSTORE`、`NSH_KEY_ALIAS` 和 `NSH_KEYSTORE_PASSWORD`，产物为 `target/packages/android/Symbia.apk`。签名文件和凭据应保存在仓库外。打包检查只验证编译和生成文件，分发前还需在目标实例上验证正式登录和读写权限。
