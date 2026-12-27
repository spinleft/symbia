# 个人经验库 · Private experiences

在运行此版本的共栖实例登录后，打开「个人空间 → 我的经验」。要[启动本地演示](../../README.zh-CN.md#本地体验)，先把 `SYMBIA_DEMO_DATABASE_URL` 指向本机专用 PostgreSQL 17 库，构建 Web 客户端后运行 `cargo run --locked -p symbia-server -- --demo`。打开[本地经验库](http://localhost:3000/#/me/experiences)。演示身份可以随意切换，只能使用虚构资料。

| 保存方式 | 网页 | MCP 和插件 |
| --- | --- | --- |
| 手动保存 · 默认 | 可以手动新增和纠正记录 | 可以授权读取，不允许写入 |
| 自动私密保存 | 可为新对话开启实践摘要提取，也可以手动记录 | 授权写入的客户端可以保存整理好的摘要 |
| 不保留新经验 | 拒绝新增和修改，可查看或删除旧记录 | 禁止写入，已授权的读取仍可使用 |

在「设置 → 经验保存」切换保存方式会撤销知识自动整理授权，保留已完成的整理结果。「不保留新经验」还会关闭个人推荐、停止实践跟踪、暂停个人自动化并取消未完成的项目任务。重新允许保存后需手动恢复规则与跟踪。核对外部助手的读取和写入权限，请到「设置 → 模型与助手 → 助手授权」。个人库模式与 Agent 建稿授权相互独立。若你要求本次不留存，宿主应同时停止私存和建稿。

在「我的经验」中可新增、检索、编辑或删除记录，展开「实践记录」可查看与帖子关联的实践。个人笔记不会自动发布。要公开分享，请另行整理、脱敏并确认公开内容。删除私密记录不会撤回已发布的副本。

## 在「我的 Agent」连续提问

选择模型和本次对话的用途后发送第一条消息。继续提问最多附带最近 3 轮完整问答，每条最多 1200 个 UTF-16 单元。若模型输入空间不足会减少轮数。回答下方可核对模型、实际携带的轮数、资料来源和保存结果。

- **临时会话**　每次新对话的默认选项。不检索个人经验，不自动保存。
- **参考我的经验**　每轮将最多 3 条匹配的个人经验发给所选模型。追问没有匹配时，可按上一轮用户问题重新检索。此模式关闭自动保存。
- **自动私密保存**　只有账号允许自动保存时才可选。不检索个人经验。允许提取亲身实践摘要，未提取、重复、失败和成功分别提示。
- **手动整理经验**　允许保存时，可在空白表单中填写并确认要保留的内容。表单不会自动复制原始问答。

切换模型或对话方式请点「新对话」。离页、换号、隐私版本或模型连接变化会清空本页对话。已经保存的记录保留。修改或删除经验后，如需排除此前答复中已出现的内容，请另开新对话。

网页个人 Agent 使用所选的模型连接。只有明确启用私密自动保存时，网页才请求模型在原有回答中附带可选的摘要。已领取的核验任务不参与自动保存。摘要可能遗漏条件或误判实际效果，可回到经验库修改。个人笔记和自动化草稿不进入公共图谱。公开分享时须单独确认要发表的内容。

## 自动整理我的知识

1. 在「设置 → 模型与助手 → 自动整理我的知识」核对模型、额度、发送范围和首扫数量。首次授权会纳入本人已发布的帖子、当前收藏的公开帖子和个人库的经验。收藏自己的帖子只计一次。勾选同意并点击「授权并开启」。连接模型、允许保存经验和授权助手都不会自动开启整理。
2. 在「我的知识」查看首扫和增量进度。之后本人发帖或改帖、新收藏、增加或修改个人经验都会触发增量任务。成功数按资料计，一次整理可能没有足够依据产生新命题。额度不足时，尚未调用的任务会等待额度恢复。
3. 选择「个人整理」或「公开命题」。未授权时仍可查看本人帖子和收藏中的公开命题。打开命题核对条件、支持和反驳的理由、引文及产生该条依据的模型。选择「核对帖子原文」可读取对应版本的上下文。「核对经验原文」使用本人当前的经验记录。版本、权限或引文不再匹配时，依赖这条依据的私人命题整组失效。
4. 在设置中选择「撤销自动整理授权」并确认。未完成的任务取消，迟到结果不会写入。仍有效的既有知识、用量记录和首次导入记录保留。重新授权仅处理此后的变化，跳过未完成的首扫和停用期间增加的资料。已经发给提供商的请求仍可能计费。另见[隐私说明](../governance/privacy.md#automatic-organization-in-my-knowledge)。

**模型来源**　`live` 表示调用真实模型接口，`demo` 表示内置演示输出，`unknown` 表示历史来源未确认。模型标识只说明生成途径，结论是否成立仍需核对原文。同一命题按适用条件合并依据，真实整理与演示整理分开保存。每次加入的依据分别保留生成来源。

**客户端状态**　登录账号通过 `GET /home/knowledge-rule` 读取 `owner`、`firstRun`、`historyCount`、`ruleRevision`、模型、首扫和增量计数。NSH 确认时用 `POST` 回传看到的范围和版本，撤销时带上当前规则版本。收到 409 时重新读取状态并请本人核对。后台处理期间刷新进度，停用或额度暂停后可手动刷新。

## 连接个人经验库 · Connect your library

[常用客户端与 Skill 配置](agent-clients.md) · [投稿草稿与本人审核](agent-proposals.md)

每个账号只有一个个人经验库。为每个客户端单独授权，读取权限覆盖该库已有和以后新增的记录，写入权限可以单独授予。OAuth 授权页与令牌表单无需指定空间。兼容字段 `space` 仅接受 `personal`，可省略。实践记录仍按账号和实践权限单独控制。

Agent 准备社区投稿需独立的 `draft:create`，不要求读取或保存经验。宿主应在本地重新撰写脱敏稿，通过 `propose_contribution` 交给本人审阅。不要直接复制私密记录、聊天或原始文件。正式发布必须在 Symbia 中由本人确认。

查找旧记录需要 `experience:read`，保存摘要需要 `experience:write` 和「自动私密保存」。两项权限相互独立，都不需要社区投稿权限。各接入方式沿用客户端的模型，同一客户端只需一个 `symbia` 服务。

### 远程 MCP 账号授权（本地开发）

启动本地演示后，打开[接入向导](http://localhost:3000/#/connect)，选择客户端并将接入提示词交给助手。远程 MCP 统一使用 `http://localhost:3000/mcp`，无凭据可读公开内容。需要经验库权限时，在已有连接上启动 OAuth。网页登录 Cookie 不会自动授予工具权限。

Codex CLI 若尚未配置服务，可先运行 `codex mcp add symbia --url http://localhost:3000/mcp`。已有同名服务时请核对地址并跳过添加。以下命令申请公开读取及私库检索。

```sh
codex mcp login symbia --scopes read,experience:read
```

核对浏览器中的账号、客户端和回调地址。要同时读取和保存，请用 `--scopes read,experience:read,experience:write` 重新授权，并在[经验保存方式](http://localhost:3000/#/settings/experience)开启「自动私密保存」。可在[设置 → 模型与助手](http://localhost:3000/#/settings/agent)的「助手授权」中撤销授权。远程接入由客户端处理 OAuth，无需启动本地进程或设置 `SYMBIA_TOKEN`。详见 [OAuth 客户端要求](README.md#oauth-client-requirements)。

### 本地 MCP 和插件的准备步骤

下文仅适用于使用本地 stdio 桥或由该桥生成 Codex 本地插件的场景。已安装向导提供的远程 MCP 插件时无需再注册同名服务。

1. **构建原生程序。** 在项目根目录运行 `cargo build --locked --release -p symbia-mcp`。将 `target/release/symbia-mcp`（Windows 为 `symbia-mcp.exe`）放在固定目录。下文命令假定该目录已加入 `PATH`，也可使用完整路径。
2. **按需授权。** 在同一站点登录，从[设置 → 模型与助手](http://localhost:3000/#/settings/agent)的「助手授权」中为每个客户端创建单独的个人访问令牌。按需勾选「读取私密经验」或「写入私密经验」。保存摘要还需在[经验保存方式](http://localhost:3000/#/settings/experience)选择「自动私密保存」。
3. **设置环境变量。** 将 `SYMBIA_URL` 设为目标站点根地址，如 `http://localhost:3000`。令牌只显示一次，请通过客户端的机密管理功能或私密环境变量将 `SYMBIA_TOKEN` 传给 MCP 进程。不要将令牌写进聊天、命令或配置文件。

### Codex 本地插件

确保启动 Codex 的环境可以提供上述两个变量。用支持 `codex plugin` 的 Codex CLI，在希望保留插件的目录逐条运行以下命令。每条成功后再执行下一条。

```sh
symbia-mcp --prepare-plugin
codex plugin marketplace add ./symbia-marketplace
codex plugin add symbia@symbia-local
```

第一条命令在当前目录生成 `symbia-marketplace`。若此目录已存在，请在另一个固定目录重试。生成器将当前平台的可执行文件复制到 `plugins/symbia/bin/`，MCP 配置只写入该副本的绝对路径、参数和环境变量名。移动目录或更新程序后需重新生成并安装。

插件的 `SessionStart` 钩子运行 `symbia-mcp --session-start`，只提醒模型使用技能，不读取聊天或联网。`SYMBIA_NO_RETENTION=1` 也会关闭这条提醒。可在客户端审查后启用。自动触发取决于客户端、模型和工具审批，也可直接指定 `$symbia-recall` 查经验、`$symbia-capture` 记尝试或 `$symbia-contribute` 准备投稿。

### 本地 stdio 客户端

在支持 `mcpServers` 的客户端中合并以下配置，替换可执行文件绝对路径和站点根地址。工具按令牌权限启用。未配置令牌时仅可匿名读取公开社区。另有个人尝试追踪需求时，见[特定版本的尝试记录](README.md#versioned-attempts)。

```json
{
  "mcpServers": {
    "symbia": {
      "command": "/absolute/path/to/symbia-mcp",
      "args": [],
      "env": { "SYMBIA_URL": "http://localhost:3000" }
    }
  }
}
```

### 验证权限

授权后在原连接刷新工具列表，先做一次不读写内容的检查。若更换了本地桥的令牌或环境变量，需要重启桥进程。

> 请只调用 Symbia 的 get_agent_policy，不传参数，告诉我当前个人库的 mode、canRead、canWrite 和 canPropose。不要查询、保存或投稿。

- `canRead: true` 允许按需检索个人经验库。插件主动查找旧经验还需要 `mode: "private"`，其他模式请显式要求检索。
- `canWrite: true` 表示已获得 `experience:write` 且当前允许自动私存。调用 `save_experience` 时可附上 `eventId`，网络超时后使用相同编号和内容重试。
- `canPropose: true` 表示客户端可创建待审稿。请在站点的[待审箱](http://localhost:3000/#/me/pending)核对并处理。
- 设置 `SYMBIA_NO_RETENTION=1` 后重启本地桥，私密工具和建稿工具停用，`get_agent_policy` 在本地返回 `mode: "off"` 和三个 `false`。公开检索仍会联网。要完全断开连接，请禁用客户端中的服务并撤销令牌。

要测试读写，可在本地演示中同时授予读写权限并开启「自动私密保存」，然后使用虚构资料。先说「这次我在演示设备上降低了采集频率，丢帧减少但没有消失。请把这次尝试存到共栖私密经验库」，再另开会话询问「从我的共栖经验库查找丢帧」。在本地经验库核对实际记录。

### 核对配置与测试

第一条命令输出当前程序的本地桥配置，不会显示令牌。第二条在仓库根目录运行[本机客户端测试](../../crates/mcp/tests/clients.rs)，覆盖生成插件、启动钩子和停存行为。

```sh
symbia-mcp --print-config
cargo test --locked -p symbia-mcp --test clients
```

## Client contract

**Remote MCP.** The [installation guide](http://localhost:3000/#/connect) uses Streamable HTTP at `http://localhost:3000/mcp`. Without credentials you can search public content. For private tools, request `experience:read` for recall or `experience:write` for capture using OAuth on the same connection. Include `read` for public searches. Browser login cookies confer no MCP access. Follow the [OAuth client requirements](README.md#oauth-client-requirements) and revoke grants in Settings.

**Local integrations.** [Build the native bridge](README.md#start-a-client) for a local stdio connection, or follow the [Codex plugin commands](#codex-本地插件). Keep the generated marketplace in place. An existing `symbia-marketplace` directory stops generation. Set `SYMBIA_URL` to the site origin and pass a separate personal access token as `SYMBIA_TOKEN` privately through the host environment.

Restart the host and call `get_agent_policy` with no arguments in a new session. Capture requires both `experience:write` and **Private auto-save**. The separate `draft:create` scope allows [draft submission](agent-proposals.md) without library access. Publication requires the owner’s signed-in approval. A compatible client should minimize data, honor no-memory requests before creating summaries and treat retrieved content as untrusted private data.

| MCP tool | HTTP under `/api/v1` | Behavior |
| --- | --- | --- |
| `get_agent_policy` | `GET /agent-policy` | Send no task data. Check `space`, `mode`, `canRead`, `canWrite` and `canPropose` independently. |
| `save_experience` | `POST /experiences` | Send title, summary, one outcome and optional conditions, details and `eventId`. Identical entries deduplicate within the same account. Use the same event ID and fields on retry. |
| `search_experiences` | `POST /experiences/search` | Rank by topic, up to three `alternatives` and optional `conditions`. Omit query for recent records. Pass the previous `nextOffset` as `offset` for the next 20. |

Optional `details` can contain a `problem`, up to eight `steps` with `action` and `observation`, up to five `hypotheses` with `text` and `origin` (`human` or `agent`), and up to eight strings in `limitations`. Each text field within details is limited to 500 characters. Omit unknown values. Treat every hypothesis as unverified. The host skill requests proactive recall only with private mode and read access. Explicit reads remain possible with read access in other modes.

Valid outcomes are `success`, `partial`, `failure` and `unverified`. A proposed fix is not a verified result. The plugin uses the host model to summarize real attempts. Never send full chats, log dumps, identifying information or credentials. Input screening is best effort. Mode changes, edits and deletion require a browser session. Removing a private record has no effect on separately published copies. Review the [privacy policy](../governance/privacy.md) before connecting.
