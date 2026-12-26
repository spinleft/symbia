# Symbia GPUI 阅读器

`symbia-client` 解析站内链接，读取公开接口，处理变化流、版本和迟到响应。`symbia-ui` 负责共享界面。浏览器和 Windows 都通过同一套模型打开知识图谱、知识点、问题、搜索、实践和条目来源。浏览器提供可选的个人面板。原生端默认匿名读取。启用[桌面授权预览](../desktop/README.md)后，由系统浏览器确认读取和续记本人尝试。桌面程序不接收 Cookie、MCP 令牌或数据库地址。

## 构建

在仓库根目录执行。以下版本为本机验证组合。Rust 1.98.1 编译 GPUI 0.3.0 时在 `trim_prefix` 处失败。两个 GPUI crate 同步固定在 0.3.0，浏览器平台禁用默认多线程，并显式开启中文与 emoji 的系统字体回退。

```powershell
rustup toolchain install 1.100.0 --profile minimal --target wasm32-unknown-unknown
$env:RUSTUP_TOOLCHAIN = "1.100.0"
cargo build --locked -p symbia-desktop --release
cargo run --locked -p symbia-desktop -- http://127.0.0.1:3000/
```

在运行上述阅读命令前启动一个独立 Symbia 服务。默认目标为本机 3000 端口，任意可达的 HTTPS 实例也可以作为地址参数。HTTP 仅接受 localhost、127.0.0.1 或 [::1]。桌面初始偏好可用 `SYMBIA_LANG=en`、`SYMBIA_THEME=dark`、`SYMBIA_REDUCED_MOTION=true` 设置。网页沿用 `symbia-lang` 和 `symbia-theme`。

Linux 和 macOS 在对应主机上运行 `bash scripts/gpui-package.sh`。Windows x64 MSVC 便携包由以下脚本生成。

```powershell
./scripts/gpui-package.ps1 -Instance http://127.0.0.1:3000/
Get-FileHash target/packages/symbia-desktop-windows-x64.zip -Algorithm SHA256
Get-Content target/packages/symbia-desktop-windows-x64.zip.sha256
```

脚本执行锁定的 release 构建，在写入 ZIP 前核对每个文件的 SHA-256 和实例地址。包内附带许可、说明和可编辑的 `instance.txt`。解压后双击可执行文件，命令行地址优先。便携包未经签名，未验证安装器、自动更新或其他 Windows 版本。

## 启用网页

构建机需要与 `Cargo.lock` 一致的 `wasm-bindgen-cli` 和 WASM 编译目标。Rust 服务直接提供 HTML、交互客户端和压缩资源。

```powershell
$env:RUSTUP_TOOLCHAIN = "1.100.0"
$version = [regex]::Match((Get-Content Cargo.lock -Raw), 'name = "wasm-bindgen"\s+version = "([^"]+)"').Groups[1].Value
cargo install wasm-bindgen-cli --locked --version $version
cargo run --locked -p xtask -- web
$env:SYMBIA_GPUI = "on"
$env:SYMBIA_GPUI_DIR = "target/gpui-web"
```

为 Rust 服务指定新的独立数据库并启动。在 `/` 选择「打开交互版」。浏览器在点击后下载 WASM 及其加载代码，等待 GPUI 首帧才移除 HTML。点击「阅读版」会重新请求当前 URL。个人工作台链接会自动打开交互版，加上 `?view=reader` 则停在 HTML 导航。关闭 GPUI 或未安装完整资源包时，仍可阅读、搜索、查看接入指南。在线授权需要浏览器脚本，独立于 GPUI。个人工作台的编辑与提交需要 GPUI。

`xtask web` 默认构建 release，可用 `cargo run --locked -p xtask -- web --debug` 调试。设置 `WASM_BINDGEN` 可以指定 CLI 的完整路径。每次构建在 `target/gpui-web` 按内容指纹生成子目录，包含 `reader.js`、`symbia_web.js`、`symbia_web_bg.wasm`、两份字体许可、客户端协议标识 `client-api.txt` 以及 Brotli 和 Gzip 压缩文件。全部写完后才替换 `current.txt`。部署完整目录后重启服务，使新页面使用本次指纹。

## 回归

运行桌面示例前请启动本机隔离演示，允许空首页。桌面测试用隐藏窗口依次生成两个已加载数据的帧。[独立浏览器验收工具](../../tools/browser/README.md)另行安装，只用于测试。

```powershell
cargo test --locked -p symbia-client -p symbia-ui -p symbia-desktop
cargo run --locked -p symbia-desktop --example reader-smoke -- http://127.0.0.1:3320/
cargo tree --locked --target wasm32-unknown-unknown -p symbia-web -e normal
```

场景覆盖无脚本阅读、WASM 请求失败、从首页进入浏览器测试条目、查看修订时间轴与来源、回退、390 像素布局、中文搜索和公开内容预览。浏览器端的示例条目不写入数据库。个人面板用浏览器拦截的会话、模型账本、自动化和治理样例。脚本检查确认前未发帖、确认后字段和幂等标识，以及暂停规则、标记已读和账号切换时的请求。截图保存在 `target/gpui-smoke`。测试不会验证生产账号、支付、外部模型或真实发帖权限。

## 当前交付边界

- 新实例首页为空，GitHub 注册或登录后可撰写第一篇帖子。公开内容自动进入社区 AI 分析流程。作者可在知识点上核对并纠正 AI 的理解，原文保持不变。
- 「图文发布」统一编辑正文、适用条件、图片、讨论邀请与引用。每篇可附最多 8 个问题和 12 份公开实践，至少填写正文或一个问题。引用可指定为依据或延伸阅读，保存所选版本。原文下可查看引用、反向引用与依据变化。
- 在 `/questions` 按待解、部分解决、已解决筛选问题，选择问题回到原文中的相应位置。每个问题可单独关注、回答、申请模型解答。提问者或管理员可以更新解决状态。已有内容可继续补充问题。
- `/i/{内容ID}#q-{问题ID}` 定位原文中的问题和成员回答。浏览器中可从「回答这个问题」或 `/ask?item={内容ID}&question={问题ID}` 打开对应表单。请求社区 AI 解答时可选一条整篇评论或当前问题的成员回答。使用社区额度前会展示所选问题和补充内容，请再次确认。
- `/practices` 支持按关键词搜索、翻页和查看实践所用版本。「引用这份实践」会打开编辑器，预选当前报告。可从更多实践中继续选择，核对标题后再发布。
- `/knowledge` 汇集 AI 提取的知识点和各自的审核状态。反馈可指向具体知识点。管理员可审核该知识点，改变其状态时不改原文。`/explore` 按概念、条目或知识点 ID 浏览关联假设、适用条件与争议。公开解答按结论逐条展示当前依据。
- 变化流使用实例 ID 与游标。更换数据库时清空旧的导航记录、私人面板、图谱与未完成的请求状态，重新读取首页。
- 匿名首页按互动量与新鲜度排序。一篇内容的热度会计入其中每个问题的关注人数。选择「按我的兴趣推荐」或打开 `/saved?tab=recommended` 时，浏览器才读取本人会话。关注作者加 3 分，匹配赞同或收藏条目的标签加 2 分，每种条件最多计算一次。个性化顺序仅存在个人面板内存，关闭面板或切换账号后清除。桌面预览权限限本人尝试，其他个人操作在系统浏览器完成。
- 浏览器个人面板支持撰写、评论、收藏、订阅、关注作者、通知已读和保存私密尝试。读取身份后，面板后续请求带 `X-Symbia-Account`，账号改变时清空面板。所有写入都要预览后明确确认。快速面板的重试会沿用原请求编号。完整表单在结果不明时停止并提示核对记录。
- `/ask` 是快速提问入口，未开启社区 AI 解答时也可发布。问题本身与使用社区额度申请解答各需一次确认。`/agent` 打开私人问答，不会自动复制公开问题。`/connect` 是独立的网页接入向导，可生成配置、下载技能包并自检，无需加载 WebAssembly。`/settings#mcp-tokens` 与 `/settings#experience-mode` 可直达授权和隐私管理。从个人空间各页或 `/settings`、`/ask`、`/agent`、`/new` 进入工作台。GPUI 持有账号、任务和预览状态。Rust 通过 web-sys 调用浏览器对话框、原生输入控件与图片选择器。工作台内的「切换工作区」可在模型授权、令牌、代理隐私、个人问答、图文、自动化、尝试、经验、实践和任务之间切换。管理员另可处理举报、角色和独立审核。图片上传需要实例提供可用的图像转换器。
- 公开预览、权限变更、费用授权分开提示。模型密钥不会出现在核对页。个人问答默认使用临时模式。自动化先在站内预演，查看发送的资料、接收方和预留费用，再决定是否启用。恢复规则可能立即产生费用。已发出的模型请求仍可能计费。工作台遇到未知结果不会自动重发，请核对记录及用量。
- 在「接入助手」创建令牌时，填写私密空间，按需选择读写经验或创建投稿草稿。默认空间为 `personal`，同一账号的不同助手可以共享同一空间。主动检索和私存需要分别授权。本人可在「私密经验」按空间检索或指定新记录的空间，检索时留空可查看所有空间。
- 在个人空间查看待审数量，或打开 `/proposals` 查看助手准备的新内容、回答、知识点反馈和实践报告。助手只能用 `draft:create` 提交稿件，不能用它审核或发布。指定 `/proposals?id=稿件编号` 会展开本人对应的待审稿。核对信息单独显示。编辑后先私密保存，再核对新版本的目标、署名、公开全文和引用。发布或忽略只发送操作与修订号。版本或依据失效后须重新读取，结果不明时不会自动重试。
- 「自动化」中状态为待审的发帖草稿支持修改标题和正文。修改后先确认私密保存，重新读取服务器上的新版本。检查公开预览与社区 AI 分析提示，再确认发布。发布请求只提交草稿版本和确认指令。草稿冲突、来源改变、账号变化、权限失效和结果未知都会使此次预览失效。其他草稿在「项目与规则」核对并私密保存。
- 个人面板仅保存在内存，隐藏页面、实例变化以及可见性重查可能清空尚未提交的编辑。已保存的待审版本可重新读取，未保存的文字无法跨设备恢复。GPUI 编辑器支持多行、字素移动、拖选、跨行导航与撤销重做。使用 Ctrl+K 或 / 搜索，Esc 退出。已用 Chromium 合成输入法组合事件核对候选确认不会触发搜索，仍需真机选字与读屏验收。工作台专项脚本通过浏览器拦截账号、模型、上传和审核请求，不连接真实服务商。
- 公开 Markdown 在 GPUI 中显示净化的可读文本，图片附件链接仍由服务端鉴权。需要打印、跨段选文、完整外链和无障碍文档结构时使用 HTML 阅读版。「版本对照」按时间轴排列可见版本，仅比较连续版本，并给出对应试用版本的证据入口。知识地图支持平移、缩放、筛选、方向、时间回看、键盘定位与等价来源列表。见[图谱和变高列表压力报告](../../docs/architecture/rust-graph.md)。
- [平台验收](../../docs/architecture/rust-benchmarks.md)覆盖 Windows 原生绘制、Chrome、Edge、Firefox、WebKit 和模拟触控。受设备条件限制，Safari 应用、实体手机和辅助技术、macOS 与 Linux 原生运行仍待实测。
