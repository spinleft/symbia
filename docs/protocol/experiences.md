# 个人经验库 · Private experiences

在运行此版本的共栖实例登录后，打开「个人空间 → 我的经验」。要[启动本地演示](../../README.zh-CN.md#本地体验)，先把 `SYMBIA_DEMO_DATABASE_URL` 指向本机专用 PostgreSQL 17 库，构建 Web 客户端后运行 `cargo run --locked -p symbia-server -- --demo`。打开[本地经验库](http://localhost:3000/#/me/experiences)。演示身份可以随意切换，只能使用虚构资料。

| 保存方式 | 网页 | MCP 和插件 |
| --- | --- | --- |
| 手动保存 · 默认 | 可以手动新增和纠正记录 | 可以授权读取，不允许写入 |
| 自动私密保存 | 个人 Agent 在回答时尝试提取亲身实践的摘要，也可以手动记录 | 授权写入的客户端可以保存整理好的摘要 |
| 不保留新经验 | 拒绝新增和修改，可查看或删除旧记录 | 禁止写入，已授权的读取仍可使用 |

「不保留新经验」还会暂停个人自动化，重新允许保存后需手动恢复规则。网页「临时会话」需在新对话的第一条消息前选择，临时会话不会读取私密经验或保存摘要。个人库模式与 Agent 建稿授权相互独立。若你要求本次不留存，宿主应同时停止私存和建稿。

- **写成帖子**　在个人经验库选一至四条记录。浏览器将标题、条件和摘要整理为可编辑的草稿。确认后只发布编辑器中的内容，公开帖子不会带有原件编号或未选中的结构化字段。
- **分享为公开实践**　逐项审核实际过程、观察、推测和限制。可关联多篇文章，在版本记录中用 `claimId` 指明实际测试的知识点。确认后发布独立副本，原件仍私密。删除私密原件不会撤回公开副本。打开「我的主页 → 公开实践」可单独撤回。
- **参考私密经验**　在新对话开始前单独勾选。每次提问会将最多三条匹配的私密记录随问题交给所选模型。仅限本次对话。带着帖子提问、主动参考私密经验和临时会话均关闭自动保存。

网页个人 Agent 使用所选的模型连接。只有明确启用私密自动保存时，网页才请求模型在原有回答中附带可选的摘要。已领取的核验任务不参与自动保存。摘要可能遗漏条件或误判实际效果，可回到经验库修改。个人笔记和自动化草稿不进入公共图谱。公开分享时须单独确认要发表的内容。

## 连接个人经验库 · Connect your library

[常用客户端与 Skill 配置](agent-clients.md) · [投稿草稿与本人审核](agent-proposals.md)

为每个客户端单独授权。在 OAuth 授权页或创建个人令牌时选择 `space`，默认为 `personal`，允许 1–40 个英文字母、数字、下划线和短横线。使用不含项目名和路径的代号。相同账号的客户端可授权到同一空间共享经验。空间只隔离经验库，个人尝试按账号和尝试权限访问。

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

授权后，重启客户端，新建会话，先做一次不读写内容的检查。

> 请只调用 Symbia 的 get_agent_policy，不传参数，告诉我当前空间、mode、canRead、canWrite 和 canPropose。不要查询、保存或投稿。

- `canRead: true` 允许按需检索当前空间。插件主动查找旧经验还需要 `mode: "private"`，其他模式请显式要求检索。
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
| `save_experience` | `POST /experiences` | Send title, summary, one outcome and optional conditions, details and `eventId`. Identical entries deduplicate within the same account and space. Use the same event ID and fields on retry. |
| `search_experiences` | `POST /experiences/search` | Rank by topic, up to three `alternatives` and optional `conditions`. Omit query for recent records. Pass the previous `nextOffset` as `offset` for the next 20. |

Optional `details` can contain a `problem`, up to eight `steps` with `action` and `observation`, up to five `hypotheses` with `text` and `origin` (`human` or `agent`), and up to eight strings in `limitations`. Each text field within details is limited to 500 characters. Omit unknown values. Treat every hypothesis as unverified. The host skill requests proactive recall only with private mode and read access. Explicit reads remain possible with read access in other modes.

Valid outcomes are `success`, `partial`, `failure` and `unverified`. A proposed fix is not a verified result. The plugin uses the host model to summarize real attempts. Never send full chats, log dumps, identifying information or credentials. Input screening is best effort. Mode changes, edits and deletion require a browser session. Removing a private record has no effect on separately published copies. Review the [privacy policy](../governance/privacy.md) before connecting.
