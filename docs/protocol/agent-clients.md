# 给 Agent 安装 Symbia

打开自己站点的 **「连接 Agent」**，选中客户端，点击 **「复制接入提示词」**，把这一句话发给助手。以本机演示的 Codex 为例。

> 请按 http://localhost:3000/connect/codex.txt 接入 Symbia，主动申请额外权限并做只读验证。

助手会检查现有配置，补齐缺少的 MCP 和技能。支持 OAuth 的客户端会在接入时主动申请公开阅读、读写私密经验和提交待审草稿的权限。你可以在授权页只勾选需要的权限，或拒绝并继续使用公开检索。点击 **「查看完整指南」** 可以先核对步骤。

- [查看全部 12 条提示词](http://localhost:3000/connect/prompts.md)，或点击下表第一列直接选择客户端。链接以本机演示为例，自建站点请替换域名。云端助手需要可访问的 HTTPS 站点，无法访问你电脑的 `localhost`。
- 助手无法打开链接时，在「手动配置 → 插件与技能」下载 ZIP，将接入包交给它并让它读取 `INSTALL.txt`。该文件和在线指南内容相同。核对站点，保留隐藏文件。只合并缺失项，已有同名服务时先核对地址。接入远程 MCP 无需编译本地程序。
- 如需手动安装，按下表操作。在解压目录中运行命令，把 `<目录>` 换成实际的绝对路径。插件已包含 MCP 和三份技能时，无需再安装独立配置。

## 已经接入的用户

日常使用原连接即可。助手从只读结果取得当前工作流，工具列表没有刷新时仍可通过 `get_symbia_workflow` 和 `read_symbia` 使用本站新增的公开读取。再次使用接入提示词时，若同址组件齐全，助手会直接检查授权并验证连接。已有足够权限就复用，只能公开检索时也可以在原连接发起申请。组件维护详见[更新和恢复](agent-updates.md)及[Git 插件市场](agent-marketplaces.md)。

每个账号只有一个私密经验库。旧版中绑定其他空间的凭据会失效。如果账号有经验合入个人库，原来可读取个人经验的凭据也会失效。请先核对「我的经验」，再为需要的客户端重新授权。读取权限覆盖库内所有现有和将来保存的记录。

## 按客户端安装

单独安装技能时，将包内 `skills/` 的三个子目录复制到表中位置。例如 Codex 应能读取 `.agents/skills/symbia-recall/SKILL.md`。保留各自的 `SKILL.md`，避免重复嵌套 `skills/`。相对路径从目标工作区根目录算起。

| 客户端与接入提示词 | 插件或 MCP 安装方法 | 单独安装技能与检查 |
| --- | --- | --- |
| [DeepSeek Harness](http://localhost:3000/#/connect/deepseek-harness) | 在 MCP 管理器添加 Streamable HTTP 服务。仅静态组合需要合并 `mcp-client.yaml` 中的 [MCP 客户端插件](https://github.com/deepseek-ai/deepseek-harness/blob/master/packages/mcp/mcp-client/README.md)项。 | [`.dsh/skills`](https://github.com/deepseek-ai/deepseek-harness/blob/master/docs/subsystems/skills.md)。重载组合，检查 `mcp__symbia__search_knowledge`。 |
| [Qoder CLI](http://localhost:3000/#/connect/qoder-cli) | 对 `plugin/` 依次执行 `qoder plugins validate <目录>`、`qoder plugins install <目录> --scope project`。手动配置见 [`~/.qoder/settings.json`](https://docs.qoder.com/cli/mcp-reference)。 | [`.qoder/skills`](https://docs.qoder.com/cli/Skills)。用 `qoder mcp list` 和 `/skills` 核对。 |
| [Qoder IDE](http://localhost:3000/#/connect/qoder-ide) | 在 Plugins → Create Plugin 导入 `plugin/`，保留 `.qoder-plugin` 和 `.mcp.json`。手动配置时在 [MCP 设置](https://docs.qoder.com/user-guide/chat/model-context-protocol)导入 `mcp.json`。 | [`.qoder/skills`](https://docs.qoder.com/extensions/skills)。重载后检查 Agent 模式工具与 `/` 菜单。 |
| [WorkBuddy](http://localhost:3000/#/connect/workbuddy) | 在「专家·技能·连接器 → 连接器」按 `mcp.json` 添加[自定义连接器](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Connector)，类型选 [Streamable HTTP](https://open.workbuddy.cn/docs/connector)。 | 在[技能 → 添加技能 → 上传技能](https://www.workbuddy.cn/docs/workbuddy/From-Beginner-to-Expert-Guide/Function-Description/Skills-Market)逐个导入网页上的三个独立技能 ZIP，保留压缩格式。核对「已安装」。 |
| [Codex](http://localhost:3000/#/connect/codex) | 执行 `codex plugin marketplace add ./marketplace`，再运行 `codex plugin add symbia@symbia-remote`。保留 `marketplace/`。手动配置见 [`~/.codex/config.toml`](https://developers.openai.com/codex/mcp/)。 | [`.agents/skills`](https://developers.openai.com/codex/skills/)。检查 `codex mcp list`、插件和技能列表。 |
| [Claude Code](http://localhost:3000/#/connect/claude-code) | 依次执行 `claude plugin validate ./marketplace`、`claude plugin marketplace add ./marketplace`、`claude plugin install symbia@symbia-remote --scope project`。保留 `marketplace/`。手动配置见 [`.mcp.json`](https://code.claude.com/docs/en/mcp)。 | [`.claude/skills`](https://code.claude.com/docs/en/skills)。新会话用 `/mcp` 和 `/` 核对，技能可能带插件前缀。 |
| [Cursor](http://localhost:3000/#/connect/cursor) | 支持本地插件时，将 `plugin/` 内全部文件连同 `.cursor-plugin` 复制到 `~/.cursor/plugins/local/symbia/`。手动配置见 [`.cursor/mcp.json`](https://cursor.com/guides/coding-agent-mcp)。 | [`.cursor/skills`](https://cursor.com/docs/context/skills)。重载后检查 Customize 和 MCP 设置。 |
| [VS Code / GitHub Copilot](http://localhost:3000/#/connect/vscode-copilot) | 使用[内建 MCP](https://code.visualstudio.com/docs/agents/reference/mcp-configuration)。原生 Copilot 将 `mcp-config.json` 的 `mcpServers.symbia` 合并到项目 `.mcp.json`。VS Code 工作区使用 `.vscode/mcp.json` 的 `servers.symbia`。只配置一处。 | [`.github/skills`](https://code.visualstudio.com/docs/agents/reference/agent-skills-reference)。检查 `MCP: List Servers` 和技能列表。 |
| [Gemini CLI](http://localhost:3000/#/connect/gemini-cli) | 把完整 `plugin/` 保存为 `symbia/`，执行 `gemini extensions install <目录>`。手动配置时在 [`.gemini/settings.json`](https://geminicli.com/docs/tools/mcp-server/) 保留 `httpUrl`。 | [`.gemini/skills`](https://geminicli.com/docs/cli/skills/)。用 `gemini extensions list`、`/mcp` 和 `/skills list` 核对。 |
| [OpenClaw](http://localhost:3000/#/connect/openclaw) | 仅将 `openclaw.json` 的 [`mcp.servers.symbia`](https://docs.openclaw.ai/tools/mcp) 合并到目标网关，检查目标 Agent 的工具策略。共享频道不要配置个人凭据。 | [目标工作区的 `skills/`](https://docs.openclaw.ai/concepts/agent)。运行 `openclaw mcp doctor symbia --probe` 和 `openclaw skills list`。 |
| [OpenCode](http://localhost:3000/#/connect/opencode) | 对照安装版本，将 [OpenCode V2 的 `mcp.servers.symbia`](https://opencode.ai/docs/mcp-servers/) 合并到项目 `opencode.json`。 | [`.opencode/skills`](https://opencode.ai/docs/skills/)。用 `opencode mcp list` 和 `/mcps` 核对。 |
| [ChatGPT](http://localhost:3000/#/connect/chatgpt) | HTTPS 站点生成含三份技能的 [Agent Plugin](https://developers.openai.com/plugins/build/plugins)。仅在工作区支持时导入完整 `plugin/`。否则按 `endpoint.txt` 添加[自定义 MCP](https://developers.openai.com/plugins/deploy/connect-chatgpt)。 | 在新对话启用连接。单独添加 MCP 不会安装技能，可把 `WORKFLOW.md` 作为任务说明。受限工作区需管理员协助。 |

## 验证连接和授权

远程服务统一使用站点根地址加 `/mcp`。无凭据即可检索公开资料，网页登录 Cookie 不会为助手授权。网页自检只能确认站点能响应。要确认实际查询已到站，请展开「验证客户端是否已接入」，把有效期 3 分钟的测试指令发给助手，保持页面打开。回执无法核实客户端身份或账号权限。

要一起核对技能和权限，请在目标客户端的新会话中发送下面的请求。

> 请调用 Symbia 的 search_knowledge 搜索“Symbia”。如有 get_agent_policy，请核对当前保存方式和读写、拟稿权限。分别报告 MCP、三份技能、插件和实际调用结果，无法确认的标为待验证。不要上传会话或工作区内容，不写入经验、不建稿、不发布。

空结果也表示公开检索成功。请单独核对实际授权。助手会在原连接上申请 [OAuth 授权](README.md#oauth-client-requirements)，如果当前客户端无法指定范围或打开授权页，会说明限制和手动步骤。客户端须支持动态注册和 S256 PKCE。托管回调还需管理员登记准确的 HTTPS 地址。请勿将个人令牌粘贴到聊天或远程配置中。

- [`symbia-recall`](../../plugins/symbia/skills/symbia-recall/SKILL.md) 检索证据。MCP 的基础公开检索在授权后仍可用，私库读取需 `experience:read`。不要将私库内容写入公开查询。
- [`symbia-capture`](../../plugins/symbia/skills/symbia-capture/SKILL.md) 从实践、纠正和决策中提炼可复用的经验。保存私密摘要需要 `experience:write`，并开启「自动私密保存」。无需同时授予读取权限。
- [`symbia-contribute`](../../plugins/symbia/skills/symbia-contribute/SKILL.md) 用独立的 `draft:create` 权限创建脱敏草稿，**由本人在 Symbia 审核后发布**。

技能是否自动触发取决于客户端、模型和工具审批。MCP 只接收客户端发来的请求。接入提示词不会启用 `optional/` 下的提醒钩子。需要时可以明确要求助手执行某个技能。

## 助手何时记录经验

助手在出现重要结果、收到纠正、作出取舍、转换工作阶段和收尾时，回顾哪些发现能改变下次的判断或做法。检查本身无需联网。常规进度、同一次尝试的转述和没有依据的猜测会跳过。若还在探索，助手可以等本次任务的下一阶段再判断，未整理的内容不会进入本地待发队列。

一次任务可以没有记录，也可以形成多条。共同解释一项发现的失败、对照和限制放在一起，可独立应用或修正的认识分开保存。决策可以保留理由，未验证的效果标为 `unverified`。每次写入前核对所用账号、保存方式和授权。只写连接的成功回执无法区分新增和重复。

只接 MCP 时，工具说明和授权查询提供简短指引。完整步骤随 Skill 分发。远程 Codex 和 Claude Code 市场插件不带本地钩子。需要了解工作流或验证触发效果时，参阅[设计说明](../architecture/agent-integration.md#主动整理的时机)和[独立评测方法](../verification/agent-capture.md)。

## 用命令行生成接入包

已有可信的 `symbia-mcp` 程序时，在新目录运行下面的命令，将示例地址替换为自己的站点根地址。

```sh
symbia-mcp --prepare-clients https://community.example.org
```

生成的 `symbia-clients/INSTALL.md` 汇总 12 条短提示词，每个客户端目录的 `INSTALL.txt` 保留完整步骤。命令只生成文件，不会修改客户端设置或覆盖已有目录。需要本地 stdio 桥时参阅[本地安装说明](experiences.md)。安装远程插件后无需再导入 `stdio/` 模板。
