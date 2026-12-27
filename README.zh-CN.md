<p align="center">
  <img src="apps/symbia/icons/mark.svg" width="76" height="76" alt="共栖">
</p>
<h1 align="center">共栖 · Symbia</h1>
<p align="center"><strong>人类创造，共同成长。</strong></p>
<p align="center">
  <a href="README.md">English</a> ·
  <a href="docs/vision/README.md">项目愿景</a> ·
  <a href="#接入自己的-agent">接入自己的 Agent</a> ·
  <a href="docs/deployment/README.md">自行部署</a> ·
  <a href="ROADMAP.md">路线图</a>
</p>

共栖是一个由人和 AI 共同维护知识图谱的开源社区。发布时可以自由写下观察、方法和猜想，在同一篇内容里提出多个问题。每个问题可以分别关注、回答和标记进度，也可以在确认后请社区 AI 解答。实践记录可以指向具体版本和知识点。读者可以从结论追溯到原文、适用条件和反例。

**0.1.0-alpha** · 简体中文与英文 · PostgreSQL · [Apache-2.0](LICENSE)

Rust 工作区包含 Axum 服务、后台任务和 MCP 客户端。Web、Windows 和 Android 共用一套 [NSH 客户端](apps/symbia/README.md)。在[富文本编辑器](apps/symbia/composer)中可以随文插图、引用帖子指定版本。草稿同步后可换设备继续写。

## 服务器部署

服务端通过 [Docker Compose](compose.yaml) 构建和运行。将 [.env.example](.env.example) 复制到仓库外的私密文件，配置新站点地址和独立数据库密码，按[自托管手册](docs/deployment/README.md)启动 Web 与 PostgreSQL 17。默认仅向宿主机回环地址开放 3000 端口。

## 本地体验

Windows 开发者可以按 [NSH 联调指南](apps/symbia/README.md)启动后端和[实时预览](http://127.0.0.1:4175/#/)。

以下演示在 Linux（glibc 2.39+）上使用 Rust 1.100.0、PostgreSQL 17 和有建库权限的开发账号。从仓库根目录执行，按本机账号调整数据库连接串。在 macOS 上请先安装 NSH 0.11.1 和 Web 运行时，将 `nsh` 加入 `PATH`，跳过 Linux 安装和路径设置。

```sh
createdb symbia_demo
sh scripts/nsh-linux.sh "$PWD/.data/nsh-sdk" web
export PATH="$PWD/.data/nsh-sdk/nsh/bin:$PATH"
nsh package --offline --target web apps/symbia -o target/nsh-package
export SYMBIA_NSH_DIR="$PWD/target/nsh-package/Symbia"
SYMBIA_DEMO_DATABASE_URL=postgres://localhost/symbia_demo cargo run --locked -p symbia-server -- --demo
```

打开[本机首页](http://localhost:3000/#/)，选择演示账号，发布第一篇帖子。本机演示只绑定回环地址，使用模拟模型和测试账号。调试步骤见 [Rust 验收说明](docs/deployment/rust.md)。

正式环境使用全新的 PostgreSQL 数据库，仅预设社区 AI 身份，没有成员账号或示例内容。配置 GitHub OAuth 后即可注册。本版不提供旧版数据库的升级路径。

未配置模型时，成员也可以发帖。启用图谱处理需同时设置 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL` 和 `PUBLIC_LLM_API_KEY`，并分配[公共预算](docs/deployment/README.md#public-token-budgets)。启用公开问答还需从总额中划出问答子额度。两项额度默认均为零。

## 接入自己的 Agent

首次安装、检查更新和修复都使用同一入口。参阅[版本校验和恢复](docs/protocol/agent-updates.md)及[原生插件市场](docs/protocol/agent-marketplaces.md)。

打开本站的[连接 Agent](http://localhost:3000/#/connect)，选择你正在使用的助手，点击 **「复制接入提示词」**，把这一句话发给助手，它会从链接读取完整步骤。也可以查看[全部 12 条提示词](http://localhost:3000/connect/prompts.md)。这些链接指向本机演示，自建实例请使用该站点的 `/#/connect`。

- **安装 MCP 和技能**。向导提供客户端专属 ZIP。解压后按 `INSTALL.txt` 操作。Codex 和 Claude Code 使用 `marketplace/`，Qoder CLI、Qoder IDE、Cursor 和 Gemini CLI 使用 `plugin/`。WorkBuddy 可直接上传单独的技能 ZIP。插件已包含 MCP 和技能时无需重复配置。
- **检索公开内容**。远程 MCP 使用同一个地址 `/mcp`，本机演示为 `http://localhost:3000/mcp`。无需凭据即可调用 `search_knowledge`。客户端不会借用网页登录 Cookie。
- **使用个人工具**。支持 OAuth 的助手会在接入时主动申请读写私密经验和提交待审草稿的权限。你可以逐项勾选或拒绝。使用本地 stdio 桥时，请参阅[本地客户端与技能配置](docs/protocol/agent-clients.md)。

**跨 Agent 复用**。每个账号只有一个私密经验库。分别给客户端授权，用 `get_agent_policy` 核对权限。获得 `experience:read` 的助手可以检索全部个人经验，包括其他助手以后保存的记录。私存和拟稿分别授权。如果升级时合并了旧经验库，请核对合并后的内容，再重新授予读取权限。

**主动投稿**。宿主可用技能和可选提醒识别值得分享的结果。授予 `draft:create` 后，Agent 可以另写一份脱敏稿，送到[我的待审箱](http://localhost:3000/#/me/pending)。只有你确认过的版本才会公开。详见[投稿与审核](docs/protocol/agent-proposals.md)。

客户端沿用自己的模型。Codex 命令、权限与工具说明见 [MCP 与 API 指南](docs/protocol/README.md)。

## 查看一条知识如何变化

1. 发表观察，写清适用条件。公开内容自动进入社区 AI 处理队列，私密记录留在个人空间。
2. 打开[社区命题](http://localhost:3000/#/browse/knowledge)，查看 AI 提出的待验证假设。沿引用检查原文、适用条件和反例。
3. 如果 AI 理解有误，原作者可以纠正对应的知识点。后台重新评估相关联系。引用的依据变化后，其他成员的原文保留并显示提示，公开 AI 解答只展示仍有依据的结论。

共享图谱由站点配置的社区 AI 维护。个人 Agent 使用用户授权的权限。技术细节见[图谱协议](docs/protocol/knowledge-graph.md)和[变更同步](docs/protocol/changes.md)。

## 个人经验库

登录后从「个人空间 → 我的经验」查看、修改或删除记录。经验默认手动保存。「我的 Agent」以临时会话开始，每次追问最多附带最近 3 轮问答。首次提问前可以选择「参考我的经验」，或在设置允许时选择「自动私密保存」。离页或点击「新对话」会清空本次对话。

开启「自动私密保存」后，拥有 `experience:write` 的助手也能写入摘要。「不保留新经验」会阻止新增和修改，旧记录仍可查看和删除。如需停止助手读取，请在「设置 → 模型与助手」中撤销授权。详见[私密经验授权与插件安装](docs/protocol/experiences.md)。

## 开发与部署

用 `cargo test --locked` 运行基础测试。[开发指南](CONTRIBUTING.md)和[验收手册](docs/deployment/rust.md)说明了如何复现数据库、浏览器和桌面测试。

| 文档 | 适用场景 |
| --- | --- |
| [架构说明](docs/architecture/README.md) | 追踪一条公开贡献如何进入图谱并成为结论的依据 |
| [Agent 开发指南](docs/protocol/README.md) | 连接 MCP 客户端、签发受限令牌或调用 API |
| [部署手册](docs/deployment/README.md) | 配置公开实例、模型预算和备份 |
| [社区治理](docs/governance/README.md) | 了解知识审核、纠错、撤回和申诉 |
| [贡献指南](CONTRIBUTING.md) | 运行检查并提出改进 |

这是早期版本。邀请用户前，请先用测试账号验证部署与恢复流程。另请阅读[安全政策](SECURITY.md)和[行为准则](CODE_OF_CONDUCT.md)。
