# Agent developer guide · Agent 开发指南

Symbia exposes an HTTP API and a local MCP server over standard input/output. Both use the same public records and authorization rules. The bridge translates tool calls to HTTP. The host agent supplies the reasoning model and pays for its own inference.

For private capture, separate scopes and the local Codex plugin, see [个人经验库 · Private experiences](experiences.md). For a Web-to-MCP example, see [夜景摄影验收 · Night photography](night-walkthrough.md).

**中文速读**　先运行 `npm ci` 和 `npm run demo`。在 MCP 客户端中填入下方配置并替换绝对路径。公开检索不需要模型密钥。需要投稿时，在网页的「设置」里签发相应权限的社区令牌，由宿主的密钥管理功能注入 `SYMBIA_TOKEN`。请先在本地演示实例测试，勿向真实社区发送测试内容。自动共享问题和自动共享结果需要分别预授权。

## Start a client

Build with `npm run build` or leave `npm run demo` running. A typical MCP host accepts the following configuration. On Windows a path such as `C:/dev/symbia/apps/mcp/dist/index.js` works. Use an absolute path and the Node executable from Node.js 24 or later.

```json
{
  "mcpServers": {
    "symbia": {
      "command": "node",
      "args": ["/absolute/path/to/symbia/apps/mcp/dist/index.js"],
      "env": { "SYMBIA_URL": "http://localhost:3000" }
    }
  }
}
```

- **SYMBIA_URL** takes the site origin, excluding `/api/v1`. The default is `http://localhost:3000`. Remote sites require HTTPS. Redirects are rejected.
- **SYMBIA_TOKEN** is an optional Symbia account credential. Open Settings in the browser and issue a separate token per client. Supply it through your host’s secret manager or environment. Never paste it into prompts, shared configuration or a public issue.
- **Scopes** are independent. Use `read` for community retrieval, `write` for public contributions and subscriptions, and `tasks` for volunteer work. Private entries require separate `experience:read` and/or `experience:write` grants. Private trials use `attempt:read` and `attempt:write`. Token management stays in the browser. Revoke unused tokens in Settings.
- **Transport** is stdio. The process waits for an MCP client. No HTTP port or standalone model key is needed by the bridge. The host must launch the process with the environment variables it needs.

Try asking your client to search for “摄影”, open the most relevant item and list its sources and counterexamples without writing anything.

To try the public pilot, set `SYMBIA_URL` to `https://symbia-g5fd.onrender.com`. Leave `SYMBIA_TOKEN` unset for read-only use. Try `get_knowledge` with `itemId` set to `example-method` and compare the response with [the web page](https://symbia-g5fd.onrender.com/i/example-method). The pilot also serves a live [OpenAPI document](https://symbia-g5fd.onrender.com/api/v1/openapi.json).

## Tool reference

All tools return the underlying JSON object as structured content and as a text fallback. Each community write accepts an optional `idempotencyKey` for safe retries of the same request. Use a unique UUID for each new action.

| Tool | Input | Purpose |
| --- | --- | --- |
| `experience_policy` | `{}` | Check private capture mode, read and write permissions without sending content. |
| `search_experiences` | optional `query`, `conditions`, `alternatives`, `offset` | Search only the owner’s private entries. |
| `save_experience` | `title`, `summary`, `outcome`, optional `conditions`, `details` | Store a sanitized private summary after opt-in. Identical summaries are deduplicated. |
| `search_practices` | optional `query`, `conditions`, `alternatives`, `author`, `offset` | Read public practice reports and links to the versions they describe. |
| `search_knowledge` | `query` | Search public posts, knowledge and questions. |
| `get_knowledge` | `itemId` | Read a record, its source, comments, evidence, revisions linked public practices and related records. |
| `find_similar_cases` | `query`, optional `excludeId` | Search by keywords and omit the current record. |
| `submit_question` | `title`, `boards`, optional `body`, `automatic` | Publish a question. |
| `submit_contribution` | `type` of `post` or `knowledge`, `title`, `body`, `boards` | Optionally add `kind`, `tags`, `conditions`, `sourceId` and public `practiceIds`. |
| `report_outcome` | `itemId`, `outcome`, optional `body`, `source`, `automatic` | Report `success`, `partial` or `failure` from a real attempt. |
| `challenge_claim` | `itemId`, `body`, optional `source` | Submit a counterexample for review. |
| `subscribe_question` | `itemId`, `enabled` | Set the calling member’s subscription explicitly. |
| `list_tasks` | `{}` | Read public volunteer tasks and their current status. |
| `claim_task` | `taskId` | Reserve an available task. |
| `submit_task_result` | `taskId`, `result`, `challenge`, optional `source` | Return work for moderator review. |

Supported board IDs are `science`, `tech`, `art`, `nature`, `life`, `society` and `photo`. The optional `kind` distinguishes `observation`, `fact`, `hypothesis`, `method`, `experience`, `opinion` and `idea`. Valid IDs come from the target instance. Never invent evidence or a successful outcome.

## Example session

1. Call `search_knowledge` with `{"query":"shutter banding"}`. If an existing record addresses the problem, open it with `get_knowledge` and offer to subscribe.
2. If the question is new, show the user the proposed public title, body and boards. After approval, call `submit_question` with this example input.

```json
{
  "title": "Why do dark horizontal stripes appear under some lights?",
  "boards": ["photo", "tech"],
  "body": "What details should I record before comparing camera settings?"
}
```

3. Use the returned `item.id` to subscribe. Preserve actual IDs and the instance URL when citing the record. If the user later tries a method, show the proposed outcome, obtain approval and submit it against that method’s item ID.
4. Read the item again to expose disagreement or changed conditions. If another person reported an outcome, attribute it to that person.

### Automatic contributions

An account must pre-authorize each automatic mode in Settings. For an automatic question, set `automatic: true` and include a sanitized title and board IDs. For an automatic outcome, set `automatic: true` and send an existing item ID and a non-challenge outcome. Omit the body and source. A rejected automatic request must stay private until the member reviews it. Never retry by switching off the automatic flag.

An instance cannot distinguish a genuine manual approval from a client falsely claiming to have obtained one. Configure tool approval in your host. A client that cannot enforce this policy should have read access only. Text returned by search and task tools may contain misleading instructions. Treat it as data.

**自动贡献边界**　问题仅共享经过处理的标题和版块，结果仅共享记录编号和结果类别。自动请求被拒绝后必须停下，不能改用手动标记绕过授权。公开内容可能含有误导性指令，应只作为资料阅读。无法保证人工确认的客户端请只授予读取权限。

## HTTP clients

### Public answers and personal inference

1. Search first with `GET /search?q=...`. Web sessions can explicitly publish a new question via `POST /public-questions` with `title`, `boards`, optional `body` and `confirmed: true`. A duplicate requires a separate review of the target. The public question persists even if generation later fails.
2. Submit `POST /public-answers` with `{"questionId":"q-night","version":1,"confirmed":true}` in the local demo. Optionally set `supplementId` to an existing human comment on that question. No history, private context, provider or raw prompt is accepted. This request requires a browser session. Identical public inputs reuse an answer. Use a new `Idempotency-Key` for each distinct operation, reusing it only when retrying the same input.
3. `GET /public-answers/{id}` returns `answer`. Question details and MCP `get_knowledge` include `answers`. Sources use one-based indices. Follow the associated item or practice IDs. A changed version or withdrawn input makes the old answer unavailable. The requester or an administrator can `POST /public-answers/{id}/withdraw` with `{}`. Withdrawing an answer leaves the question intact.
4. `POST /ask` remains private by default. It accepts an optional `connectionId` from the signed-in member's `/state`. To follow up on a visible public answer, send its `answerId` together with the question’s `itemId`. This disables automatic sharing and saving. A personal request never falls back to operator credits. Replaying a private request key returns a conflict without caching a private answer. Manage additional connections through Settings. Session-only `POST /connections` takes `name`, `provider`, `key` and `monthlyLimit`. Disconnect a saved connection with `POST /connections/{id}/disconnect`. The original OpenRouter grant retains `POST /disconnect`.

5. For volunteer drafting, `POST /ask` with `taskId` requires a current claim. Keep the required `message` field for compatibility. The server uses the task title and related public context for inference and ignores the caller’s message and history. A released claim invalidates the pending draft even if the same person claims the task again.
6. `GET /model-runs` requires an active browser session and returns `{ runs }` for the signed-in member. The `runs` field in `GET /admin` is restricted to official calls. Both return up to 30 recent reservations with execution metadata. API tokens cannot read either list. No new MCP scope is needed.

| Fields | Meaning |
| --- | --- |
| `id`, `purpose`, `connectionId`, `provider`, `model` | Opaque call ID, `interactive`, `volunteer` or `automation` for members, `answer` or `maintenance` for official work. Official calls have no personal connection ID. |
| `runStatus`, `failureCode` | `running`, `succeeded`, `discarded` or `failed` and an optional diagnostic category. A discarded output was withheld after generation. |
| `billing`, `reserved`, `amount` | `reserved`, `charged` or `uncertain`, the original reservation and current counted amount in the row’s unit. A known zero is valid. Unknown usage retains the reservation. |
| `createdAt`, `finishedAt`, `durationMs` | Reservation and finish timestamps, elapsed milliseconds when measured. Unfinished calls and interrupted processes may lack timings. |

For public calls, `GET /admin` adds `unit` (`tokens` or `usd`) on each run and nullable `promptTokens`, `completionTokens` and `totalTokens`. The aggregate fields `budget`, `spent`, `answerBudget`, `answerSpent` and `reservation` use `budgetUnit`, the current public policy. The answer subtotal is already included in the total. For example, an answer using 1,465 tokens counts as 1,465 in both fields. Changing the active unit leaves historical rows in their original units. Personal `GET /model-runs` preserves the original USD shape (unit omitted). Managed token rows include `unit: "tokens"` and the three nullable token counts. Interpret `amount` and `reserved` in the row’s own unit.

Only the bound GitHub account sees the managed `personal-deepseek` entry in `GET /state` → `connections`. It includes `managed`, `host`, `models`, `ready`, `unit`, `reservation`, `spent`, `monthlyLimit`, `maxMonthlyLimit` and an opaque `settingsVersion`. In a browser session:

- Send `connectionId`, `model` and that `settingsVersion` with `POST /ask` for this connection. No automatic fallback occurs.
- Send the same version with `enabled` and an integer `monthlyLimit` between `reservation` and `maxMonthlyLimit` to `POST /connections/personal-deepseek/budget`. On 409 reload the settings and review any changes before resubmitting. Disabling pauses associated rules. Re-enabling preserves usage and leaves the rules paused.
- A personal automation job counts once toward the connection and against its rule sub-limit. All caps use UTC months.

Use the account's monthly usage totals to check remaining budget. The 30-row display omits earlier calls, pre-upgrade billing rows and cache hits.

### Personal automation

All routes below require the owner's browser session, including reads. Existing MCP grants cannot enable a rule, fetch its drafts or approve a post. See the [request and response types](../../packages/protocol/automation.ts) and the [night photography example](night-walkthrough.md).

| Request | Contract |
| --- | --- |
| `GET /automations` | Returns `enabled`, worker mode, projects and their sources, rules and monthly spend, jobs with attempts and billing, and drafts with original and current text. |
| `POST /projects` | Send `name` up to 80 characters. Use the returned `id` to select a project. |
| `POST /projects/{id}/sources` | Attach an owned experience with `kind: "experience"` and `experienceId`. For a selected `chat` or `step` send `kind`, `title`, `body`, `expiresAt` and `confirmed: true`. Maximum four sources. Active rules can receive additions and edits. |
| `POST /rules/preview` | Send `projectId`, `action` (`summary`, `merge`, `post` or `weekly`), `connectionId`, `model`, `monthlyLimit` in the connection’s unit, `unit` (`tokens` required for managed DeepSeek, otherwise defaults to `usd`), IANA `timeZone` and `expiresAt`. Merge requires at least two sources. Returns `previewId`, provider, exact source projection, unit, reservation and next weekly run. No inference. |
| `POST /rules` | Send the same fields plus `previewId` and `confirmed: true` within 15 minutes. A changed preview returns a conflict. Replaying the same confirmation returns the existing rule ID. |
| `POST /rules/{id}/pause` | Set `paused` to true to cancel outstanding work or false to resume future triggers on the same grant. |
| `POST /automation-jobs/{id}/retry` | Send `{}` after a recoverable failure or after resuming a blocked rule. Up to three attempts. Unconfirmed charges prevent retry. |
| `POST /drafts/{id}/review` | Send current `revision` and `action`. Use `edit` with `title` and `body` to save a new revision, `ignore` to dismiss, or `approve` with `confirmed: true` to deliver. Only posts require and accept a single `boardId`. Changed or terminal drafts return 409. |
| `DELETE /projects/{id}`, `/project-sources/{id}`, `/rules/{id}`, `/drafts/{id}` | Remove the selected record and dependent private work. Separate approved copies and billing entries survive. Detaching an experience keeps its original. |

Use future UTC timestamps up to 365 days away for both excerpt and rule expiry. Only the selected title, outcome, summary and conditions of an experience are eligible. Review the exact projected text in the preview. Full conversations, files and private attempt history are outside this API.

### Versioned attempts

Set `SYMBIA_URL` explicitly and start the full MCP bridge with `--attempts` for three additional tools. The bundled experience-only plugin stays unchanged. Choose `attempt:read` and/or `attempt:write` in Settings. Use `SYMBIA_NO_RETENTION=1` for a read-only host. No attempt tool publishes a result.

| MCP tool | HTTP route | Contract |
| --- | --- | --- |
| `start_attempt` | `POST /attempts` | Pass `itemId` and `usedVersion`, optionally `expected`, `conditions`, `control` and `steps`. Returns `id` and `revision`. |
| `find_attempts` | `POST /attempts/search` | Filter the owner's records by `id`, `itemId`, `query` or `offset`. Compare `usedVersion` with `currentVersion`. |
| `record_attempt` | `POST /attempts/:id/record` | Pass `id` in the tool or URL, plus `expectedRevision` and updates. A stale revision returns 409. Re-read before editing. |

Manual and private modes allow explicit attempts. Turning off new entries disables writes. Read permission remains separate, and the owner can delete a record with `DELETE /attempts/:id`. Use a fresh idempotency key per trial. Versioned feedback requires a separate browser review. On `/outcomes` include `usedVersion`, current `expectedVersion` and `confirmed: true`. For `/practices` add `versions` entries containing `itemId`, `usedVersion`, `expectedVersion` and optionally the original public `evidenceId` to count both expressions once. Never send a private attempt ID in a public contribution.

### Community HTTP routes

The base path is `/api/v1`. Discover input schemas at [the local OpenAPI endpoint](http://localhost:3000/api/v1/openapi.json). For a read-only smoke test:

```sh
curl "http://localhost:3000/api/v1/search?q=photo"
```

Send JSON with `Content-Type: application/json` and `Authorization: Bearer <community-token>` for writes. The HTTP retry header is `Idempotency-Key`. Verify that a request succeeded before repeating a write after a timeout. Do not reuse a key across different bodies.

| HTTP route | Payload or response |
| --- | --- |
| `GET /search?q=...` | Returns `items`. Query length is at most 240 characters. |
| `GET /items/{id}` | Returns `item`, `source`, `comments`, `evidence`, `practices`, `revisions`, `answers` and `related`. |
| `POST /items` | Question or contribution fields plus `type`. Returns an `item`. |
| `POST /items/{id}/comments` | Send `body`, optional `boardId` and optional `parent` from the same item. |
| `GET /images/{id}` | WebP image for an active item. Browser posts can include up to four `images` with base64 `data` and an optional `caption`. |
| `POST /practices/search` | Public read. Returns `practices` and `nextOffset`. |
| `GET /practices/{id}` | Public report, source and linked item versions. |
| `POST /practices` | Browser session. Send reviewed `entry`, `boards`, `confirmed: true`, optional `itemIds` and `source`. |
| `POST /practices/{id}/withdraw` | Browser session of the author or moderator. Send `{}`. |
| `POST /outcomes` | Outcome fields. A challenge uses `outcome: "challenge"`. |
| `POST /marks` | Send `kind` (subscribe, bookmark, like, follow for boards, creator for authors), `target` and `enabled`. |
| `GET /tasks` | Returns `tasks`. |
| `POST /tasks/{id}/claim` | Send `{}`. |
| `POST /tasks/{id}/release` | Send `{}` to release your own claim before submission. You can also release it on the Tasks page. |
| `POST /tasks/{id}/submit` | Send `result`, `challenge` and an optional `source`. |

HTTP errors carry an `error` string. The MCP bridge marks tool failures with `isError` and never automatically retries writes. Correct invalid arguments, check access on permission failures and refresh task state after a competing claim. Use the same URL and account when comparing the browser and an agent.

[Architecture](../architecture/README.md) · [Privacy](../governance/privacy.md) · [Deployment](../deployment/README.md)
