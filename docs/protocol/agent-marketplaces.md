# 用同一个 Git 仓库分发 Codex 和 Claude Code 插件

适合希望通过客户端原生插件市场安装和更新 Symbia 的团队。成员只需信任团队提供的市场仓库并检查目标站点。没有自建市场时，直接使用[网页接入提示词](agent-clients.md)。

## 维护者生成仓库内容

在 Symbia 源码根目录使用 Python 3.11 或以上版本。将示例域名换成自己信任的 HTTPS 站点根地址，使用小写主机名并省略默认端口。不要附加 `/mcp`、查询串或凭据。

```sh
cargo build --locked --release -p symbia-mcp
python scripts/test_agent_marketplace.py
python scripts/agent_marketplace.py https://community.example.org --output symbia-marketplace
```

[生成器](../../scripts/agent_marketplace.py)默认读取 `target/release` 下的程序，也支持 `CARGO_TARGET_DIR` 或显式指定 `--bridge`。输出目录默认是 `symbia-marketplace`，必须为新路径。程序在临时目录执行 `symbia-mcp --prepare-clients`，再从两套接入包中提取 12 个文件。生成过程不需要登录，不会连接站点、初始化 Git 或推送文件。

| 仓库根目录下的市场索引 | 插件相对路径 | 插件清单 |
| --- | --- | --- |
| `.agents/plugins/marketplace.json` | `./plugins/codex/symbia` | `.codex-plugin/plugin.json` |
| `.claude-plugin/marketplace.json` | `./plugins/claude-code/symbia` | `.claude-plugin/plugin.json` |

两个市场都叫 `symbia-remote`。各插件保留自己清单中的版本，包含清单、指向同一站点 `/mcp` 的 `.mcp.json` 和三份 `skills/<技能名>/SKILL.md`。不包含本地程序、钩子、授权令牌或其他客户端文件。

1. 复核命令输出中的两个版本和两份 MCP 地址。若已安装 Claude Code，可运行 `claude plugin validate ./symbia-marketplace`。本地试装时可用 `./symbia-marketplace` 代替下文的 Git 地址，保留该目录供客户端继续读取。
2. 将输出目录的**内容**放到专用 Git 仓库根目录，包括隐藏的 `.agents` 和 `.claude-plugin`。不要多套一层目录。检查待提交文件与上述清单一致，按团队流程审批发布。仓库读者能看到站点域名。
3. 发布新版本时，先在源项目中提升受影响插件的清单版本，重新构建程序，在另一新目录生成内容。对照上个版本审阅文件变更，再更新原仓库的同一分支。Git 市场由客户端按仓库来源更新，独立于网页接入包的签名更新机制。

## 成员安装与更新

下文用 `https://git.example.org/team/symbia-marketplace.git` 表示团队提供的 Git 地址，请替换后执行。先检查已有的 `symbia-remote` 来源和 `symbia` 服务。来自另一站点或本地接入包时，先决定保留哪一份，避免重复连接。插件已附带 MCP 和三个技能。

### Codex

首次安装需要支持 `codex plugin add` 的 CLI。

```sh
codex plugin marketplace add https://git.example.org/team/symbia-marketplace.git
codex plugin add symbia@symbia-remote
codex plugin list --marketplace symbia-remote --json
```

更新时先刷新[该 Git 市场的快照](https://developers.openai.com/plugins/build/plugins)，再从刷新后的清单安装到本机并核对版本。若市场来自本地路径，先在原位置更新文件，跳过第一条命令。

```sh
codex plugin marketplace upgrade symbia-remote
codex plugin add symbia@symbia-remote
codex plugin list --marketplace symbia-remote --json
```

### Claude Code

以下示例在目标项目中安装。项目作用域会写入 `.claude/settings.json`。若只供自己在本项目使用，请将安装和更新两处的 `project` 都改成 `local`。

```sh
claude plugin marketplace add https://git.example.org/team/symbia-marketplace.git
claude plugin install symbia@symbia-remote --scope project
claude plugin list
```

手动更新时使用[原作用域](https://code.claude.com/docs/en/plugins/cli-reference)。若要让客户端[自动更新](https://code.claude.com/docs/en/plugins/install)，可在 `/plugin` 的 Marketplaces 页打开该市场的自动更新开关。

```sh
claude plugin marketplace update symbia-remote
claude plugin update symbia@symbia-remote --scope project
claude plugin list
```

### 在客户端验证

新开会话，或在 Claude Code 运行 `/reload-plugins`。核对 `symbia-recall`、`symbia-capture`、`symbia-contribute`，允许有插件前缀。请助手实际调用 `search_knowledge` 搜索“Symbia”，空结果也算成功。公开检索无需凭据。需要个人工具时，在同一连接完成 [OAuth 授权](README.md#oauth-client-requirements)，用 `get_agent_policy` 核对授权范围和空间。安装和更新均无需通过写入经验或创建草稿来验证。
