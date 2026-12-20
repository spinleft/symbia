# 个人经验库 · Private experiences

使用已部署此版本的共栖实例。登录后打开「我的 Agent → 个人经验库」或「设置」。本地演示用 `npm ci` 和 `npm run demo` 启动，浏览器访问 [本地经验库](http://localhost:3000/experiences)。演示身份可随意切换，只能使用虚构资料。

| 保存方式 | 网页 | MCP 和插件 |
| --- | --- | --- |
| 手动保存 · 默认 | 可以手动新增和纠正记录 | 可以授权读取，不允许写入 |
| 自动私密保存 | 个人 Agent 在回答时尝试提取亲身实践的摘要，也可以手动记录 | 授权写入的客户端可以保存整理好的摘要 |
| 不保留新经验 | 拒绝新增和修改，可查看或删除旧记录 | 禁止写入，已授权的读取仍可使用 |

选择后两种模式会关闭以前授权的自动公开问题和结果。切回手动不会恢复授权。「不保留新经验」还会暂停个人自动化，重新允许保存后需手动恢复规则。网页「临时会话」需在新对话的第一条消息前选择，仅本次停用摘要保存和自动公开。临时会话不会读取私密经验。

- **写成帖子**　在个人经验库选一至四条记录。浏览器将标题、条件和摘要整理为可编辑的草稿。确认后只发布编辑器中的内容，公开帖子不会带有原件编号或未选中的结构化字段。
- **分享为公开实践**　逐项审核实际过程、观察、推测和限制，可关联多篇帖子、问题及知识。确认后发布独立副本，原件仍私密。删除私密原件不会撤回公开副本。打开「我的主页 → 公开实践」可单独撤回。
- **参考私密经验**　在新对话开始前单独勾选。每次提问会将最多三条匹配的私密记录随问题交给所选模型。仅限本次对话。带着帖子提问、主动参考私密经验和临时会话均关闭自动公开与自动保存。

网页个人 Agent 使用所选的模型连接。只有明确启用私密自动保存时，网页才请求模型在原有回答中附带可选的摘要。志愿任务不参与。摘要可能遗漏条件或误判实际效果，可回到经验库修改。演示模式只对页面提供的摄影示例生成固定样例。

## 连接个人经验库 · Connect your library

选择[安装 Codex 插件](https://symbia-g5fd.onrender.com/connect?mode=plugin)或[配置通用 MCP 客户端](https://symbia-g5fd.onrender.com/connect)。插件包含私密经验工具、技能和会话开始提醒。两种方式都沿用客户端的模型，不需要另配 OpenRouter 密钥。同一客户端只配置一个 `symbia` 服务。

1. **下载脚本。** 使用 Node.js 24 或更高版本。打开目标站点的 `/connect`，下载 `symbia-mcp.mjs` 并[核对 SHA-256](README.md#start-a-client)。把脚本放在固定目录。本地演示使用[本地向导](http://localhost:3000/connect)。
2. **按需授权。** 在同一站点登录，从向导或[设置](https://symbia-g5fd.onrender.com/settings#mcp-tokens)为每个客户端创建单独的令牌。查找旧记录只需「读取私密经验」即 `experience:read`。要保存摘要，请勾选「写入私密经验」即 `experience:write`，并在[经验保存方式](https://symbia-g5fd.onrender.com/settings#experience-mode)选择「自动私密保存」。两项权限相互独立，都不需要社区投稿权限。
3. **设置环境变量。** 将 `SYMBIA_URL` 设为目标站点根地址，如 `https://symbia-g5fd.onrender.com` 或 `http://localhost:3000`。令牌只显示一次，请通过客户端的机密管理功能或私密环境变量将 `SYMBIA_TOKEN` 传给 MCP 进程。不要将令牌写进聊天、命令或配置文件。

### Codex 本地插件

确保启动 Codex 的环境可以提供上述两个变量。用支持 `codex plugin` 的 Codex CLI，在脚本所在目录逐条运行以下命令。每条成功后再执行下一条。

```sh
node symbia-mcp.mjs --prepare-plugin
codex plugin marketplace add ./symbia-marketplace
codex plugin add symbia@symbia-local
```

第一条命令在当前目录生成本机插件市场。若已有 `symbia-marketplace`，命令会停止以免覆盖文件。可将脚本放进新的固定目录后重试。生成的 MCP 配置只包含本机 Node、脚本的绝对路径、启动参数和环境变量名。保留脚本和插件目录，移动脚本后需重新生成并安装。

插件的 `SessionStart` 钩子只提醒模型使用技能，不读取聊天或上传内容。可在客户端审查后启用。自动触发取决于客户端、模型和工具审批，也可直接指定 `$symbia-experience`。

### 通用 MCP 客户端

在支持 `mcpServers` 的客户端中合并以下配置，替换脚本绝对路径和站点根地址。`--experiences-only` 只提供下方三个工具。如果还要访问社区，使用[完整 MCP 配置](README.md#start-a-client)。

```json
{
  "mcpServers": {
    "symbia": {
      "command": "node",
      "args": ["/absolute/path/to/symbia-mcp.mjs", "--experiences-only"],
      "env": { "SYMBIA_URL": "https://symbia-g5fd.onrender.com" }
    }
  }
}
```

### 验证权限

完成其中一种安装后，重启客户端，新建会话，先做一次不读写内容的检查。

> 请只调用 Symbia 的 experience_policy，不传参数，告诉我 mode、canRead 和 canWrite。不要读取或保存任何经验。

- `canRead: true` 允许按需检索。插件主动查找旧经验还需要 `mode: "private"`。
- `canWrite: true` 表示令牌有写入权限。只有同时返回 `mode: "private"` 时，客户端才能保存摘要。
- 若传入 `SYMBIA_NO_RETENTION=1` 并重启，本地桥接器拒绝所有写入。`experience_policy` 直接返回 `off` 和两个 `false`，不联系站点。已授权的显式读取仍会联网。停止访问旧记录时请在设置中撤销令牌。

要测试读写，可在本地演示中同时授予读写权限并开启「自动私密保存」，然后使用虚构资料。先说「这次我在演示设备上降低了采集频率，丢帧减少但没有消失。请把这次尝试存到共栖私密经验库」，再另开会话询问「从我的共栖经验库查找丢帧」。在本地经验库核对实际记录。

### 从源码安装

已经克隆仓库时，在项目根目录运行 `npm ci` 和 `npm run compile`，通用 MCP 配置使用 `apps/mcp/dist/index.js` 的绝对路径。若选择 Codex 插件，改在项目根目录执行以下命令。令牌、环境变量和验证步骤相同。

```sh
npm ci
npm run plugin
codex plugin marketplace add ./dist/symbia-marketplace
codex plugin add symbia@symbia-local
```

## Client contract

For Codex, use the [plugin guide](https://symbia-g5fd.onrender.com/connect?mode=plugin). Run the [three plugin commands](#codex-本地插件) from the directory containing the verified download. Keep the script and the generated marketplace in place. An existing `symbia-marketplace` directory stops generation. Other clients can use the [stdio guide](README.md#start-a-client) with `--experiences-only`.

Set `SYMBIA_URL` to the site origin and pass a separate `SYMBIA_TOKEN` privately through the host environment. Restart the host and call `experience_policy` with no arguments in a new session. Grant `experience:read` for recall or `experience:write` and **Private auto-save** for capture. Enabling private auto-save turns off automatic public sharing. A compatible client should minimize data, honor no-memory requests before creating summaries and treat retrieved content as untrusted private data.

| MCP tool | HTTP under `/api/v1` | Behavior |
| --- | --- | --- |
| `experience_policy` | `GET /experiences/mode` | Send no task data. Check `canRead` for private recall. Require both `mode: "private"` and `canWrite: true` for agent capture. |
| `save_experience` | `POST /experiences` | Send title, summary, one outcome and optional conditions and details. Identical entries for the same owner deduplicate. |
| `search_experiences` | `POST /experiences/search` | Rank by topic, up to three `alternatives` and optional `conditions`. Omit query for recent records. Pass the previous `nextOffset` as `offset` for the next 20. |

Optional `details` can contain a `problem`, up to eight `steps` with `action` and `observation`, up to five `hypotheses` with `text` and `origin` (`human` or `agent`), and up to eight strings in `limitations`. Each text field within details is limited to 500 characters. Omit unknown values. Treat every hypothesis as unverified. The host skill requests proactive recall only with private mode and read access. Explicit reads remain possible with read access in other modes.

Valid outcomes are `success`, `partial`, `failure` and `unverified`. A proposed fix is not a verified result. The plugin uses the host model to summarize real attempts. Never send full chats, log dumps, identifying information or credentials. Input screening is best effort. Mode changes, edits and deletion require a browser session. Removing a private record has no effect on separately published copies. Review the [privacy policy](../governance/privacy.md) before connecting.
