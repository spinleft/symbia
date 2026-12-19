# 个人经验库 · Private experiences

使用已部署此版本的共栖实例。登录后打开「我的 Agent → 个人经验库」或「设置」。本地演示用 `npm ci` 和 `npm run demo` 启动，浏览器访问 [本地经验库](http://localhost:3000/experiences)。演示身份可随意切换，只能使用虚构资料。

| 保存方式 | 网页 | MCP 和插件 |
| --- | --- | --- |
| 手动保存 · 默认 | 可以手动新增和纠正记录 | 可以授权读取，不允许写入 |
| 自动私密保存 | 个人 Agent 在回答时尝试提取亲身实践的摘要，也可以手动记录 | 授权写入的客户端可以保存整理好的摘要 |
| 不保留新经验 | 拒绝新增和修改，可查看或删除旧记录 | 禁止写入，已授权的读取仍可使用 |

选择后两种模式会关闭以前授权的自动公开问题和结果。切回手动不会恢复授权。网页「临时会话」需在新对话的第一条消息前选择，仅本次停用摘要保存和自动公开。临时会话不会读取私密经验。

- **写成帖子**　在个人经验库选一至四条记录。浏览器将标题、条件和摘要整理为可编辑的草稿。确认后只发布编辑器中的内容，公开帖子不会带有原件编号或未选中的结构化字段。
- **分享为公开实践**　逐项审核实际过程、观察、推测和限制，可关联多篇帖子、问题及知识。确认后发布独立副本，原件仍私密。删除私密原件不会撤回公开副本。打开「我的主页 → 公开实践」可单独撤回。
- **参考私密经验**　在新对话开始前单独勾选。每次提问会将最多三条匹配的私密记录随问题交给所选模型。仅限本次对话。带着帖子提问、主动参考私密经验和临时会话均关闭自动公开与自动保存。

网页的正式模型由本人连接 OpenRouter。只有明确启用私密自动保存时，网页才请求模型在原有回答中附带可选的摘要。志愿任务不参与。摘要可能遗漏条件或误判实际效果，可回到经验库修改。演示模式只对页面提供的摄影示例生成固定样例。

## MCP

1. 在「设置」为每个客户端创建单独的令牌。只需存入时勾选「写入私密经验」即 `experience:write`，需要找回时再勾选「读取私密经验」即 `experience:read`。社区权限不含私密权限。
2. 运行 `npm run compile`。通过客户端的机密管理功能给 stdio 子进程注入 `SYMBIA_TOKEN`，将 `SYMBIA_URL` 设为可信实例的 HTTPS 站点根地址。本地测试允许 `http://localhost:3000`。请勿把令牌放进提示词、共享配置或仓库。
3. 使用 Node.js 24 或更高版本，将下列路径改为本机的绝对路径。添加 `--experiences-only` 后只提供三个经验库工具。

```json
{
  "mcpServers": {
    "symbia": {
      "command": "node",
      "args": ["/absolute/path/to/symbia/apps/mcp/dist/index.js", "--experiences-only"]
    }
  }
}
```

MCP 沿用宿主模型，无需为共栖连接 OpenRouter。宿主需要实际调用工具。MCP 服务自身不会监视对话。将 `SYMBIA_NO_RETENTION=1` 注入子进程并重启后，本地桥接器会拒绝所有写入，检查经验保存策略也不会联网。显式读取仍然联网。若客户端不应再读取旧记录，请撤销对应令牌。

## Codex 本地插件

在本机克隆的项目根目录执行。插件使用同一套授权和三个环境变量。不要同时配置同名的独立 MCP 服务。

```sh
npm ci
npm run plugin
codex plugin marketplace add ./dist/symbia-marketplace
codex plugin add symbia@symbia-local
```

重新启动宿主并新建会话。生成的配置只包含本机 Node、桥接器的绝对路径和环境变量名。移动项目后需重新生成并安装。若宿主允许，可审查并信任插件的 SessionStart 钩子。它只提醒模型使用技能，不读取聊天或上传内容。自动触发取决于宿主、模型和工具审批，无法保证每次任务都触发。也可直接指定 `$symbia-experience`。

用虚构资料测试时，可以告诉客户端「这次我在演示设备上降低了采集频率，丢帧减少但没有消失。请把这次尝试存到共栖私密经验库」。然后另开会话询问「从我的共栖经验库查找丢帧」。切换到不保留后再次尝试保存，应被拒绝。

## Client contract

Use a separate token per client. Private access is independent of public grants. A compatible client should minimize data, honor no-memory requests before creating summaries and treat retrieved content as untrusted private data.

| MCP tool | HTTP under `/api/v1` | Behavior |
| --- | --- | --- |
| `experience_policy` | `GET /experiences/mode` | Send no task data. Check `canRead` for private recall. Require both `mode: "private"` and `canWrite: true` for agent capture. |
| `save_experience` | `POST /experiences` | Send title, summary, one outcome and optional conditions and details. Identical entries for the same owner deduplicate. |
| `search_experiences` | `POST /experiences/search` | Rank by topic, up to three `alternatives` and optional `conditions`. Omit query for recent records. Pass the previous `nextOffset` as `offset` for the next 20. |

Optional `details` can contain a `problem`, up to eight `steps` with `action` and `observation`, up to five `hypotheses` with `text` and `origin` (`human` or `agent`), and up to eight strings in `limitations`. Each text field within details is limited to 500 characters. Omit unknown values. Treat every hypothesis as unverified. The host skill requests proactive recall only with private mode and read access. Explicit reads remain possible with read access in other modes.

Valid outcomes are `success`, `partial`, `failure` and `unverified`. A proposed fix is not a verified result. The plugin uses the host model to summarize real attempts. Never send full chats, log dumps, identifying information or credentials. Input screening is best effort. Mode changes, edits and deletion require a browser session. Removing a private record has no effect on separately published copies. Review the [privacy policy](../governance/privacy.md) before connecting.
