# Run a Symbia instance · 自托管部署

本手册面向一台新服务器。使用新的数据库和密钥，先在回环端口验收，再通过反向代理开放站点。仓库不包含线上站点的发布任务。开发机和本机 OAuth 验收见 [Rust 运行与验收](rust.md)。

设置稳定的 `ENCRYPTION_KEY` 和 `SITE_URL` 后，Web 服务自动为 [Agent 更新清单](../protocol/agent-updates.md)签名。已有独立签名私钥的站点可继续用 `compose.agent-updates.yaml` 挂载原文件。

## 1. Fresh installation

### Docker Compose

Use a Linux x86-64 or ARM64 host with Docker Compose. Run from a clean checkout. The build compiles the Rust binaries and NSH Web bundle. The frontend build verifies the pinned NSH CLI and Web runtime archives with SHA-256. It verifies a pinned native libvips archive with SHA-512 and copies the shared library and notices into the runtime image. A PostgreSQL 17 service keeps its own volume. Only the web port is published, on host loopback.

1. Copy [the template](../../.env.example) into a new private file outside the checkout, e.g. `/etc/symbia/instance.env`. Restrict read access to the operator. Generate a URL-safe `POSTGRES_PASSWORD` with `openssl rand -hex 24`. Set a stable `ENCRYPTION_KEY` and the public HTTPS `SITE_URL`. For a loopback check, use `http://127.0.0.1:3000`.
2. Supply GitHub credentials for sign-in. Leave model keys and budgets empty or at zero until inference is approved. To allow new image uploads, set `SYMBIA_VIPS_LIBRARY=/opt/symbia/codec/lib/libvips-cpp.so.8.18.8`. The server can read existing images with uploads disabled.
3. Use a clean shell and an unused Compose project name or volume. Compose shell variables take precedence over the environment file. The example creates a new project and uses the database in that project. Do not point a demo or test process at this database.

```sh
docker compose -p symbia-graph --env-file /etc/symbia/instance.env config --quiet
docker compose -p symbia-graph --env-file /etc/symbia/instance.env up -d --build --wait
curl -fsS http://127.0.0.1:3000/healthz
curl -fsS http://127.0.0.1:3000/api/v1/state
curl -fsS http://127.0.0.1:3000/api/v1/graph
```

Check `/`, `/#/new`, `/#/connect` and a public post before routing traffic. Serve `/bridge.js`, `/native/`, the NSH resources and the API at the same origin. Terminate TLS on a trusted proxy. Set `TRUST_PROXY=on` only when it overwrites incoming forwarded addresses and the server cannot be reached directly. Keep the PostgreSQL volume and private environment file across restarts. Use the same `--env-file` for every command.

For [posts with images](../protocol/README.md#post-images), allow request bodies up to 41 MiB on `POST /api/v1/items` through each reverse proxy or gateway. Five 6 MiB files occupy 40 MiB after base64 encoding. The server allows 120 seconds to read a large request body and handles two such requests at a time per process. A further concurrent upload receives HTTP 429.

### What runs in the container

The image starts `symbia-server` as a non-root user. The built-in public worker runs in wake mode by default. Set `PUBLIC_WORKER=resident` for an always-on queue on a single server. If using a separate worker, set the web service to `PUBLIC_WORKER=off` and run `symbia-worker` with the same image, network and settings. Compose injects the application database URL from the container's PostgreSQL credentials.

The image sets `SYMBIA_ENV=production`, which disables demo accounts and the experimental `/desktop` grants. Windows and Android use `/native/ready` and `/native/bridge` on the API’s HTTPS origin to bind a device session. Configure GitHub OAuth with the existing `/api/v1/auth/github/callback` and forward the original request headers. See [native packaging and sign-in checks](rust.md#打包-windows-和-android). The NSH Web bundle under `/app/target/nsh-web` includes the rich text editor and compressed assets. Before upgrading, ask writers to sync unfinished drafts. The new editor can reopen server drafts. On Windows and Android, changes stored only in the old embedded browser may be unavailable after an upgrade. The runtime needs no host Rust or NSH toolchain.

```sh
docker compose -p symbia-graph --env-file /etc/symbia/instance.env ps
docker compose -p symbia-graph --env-file /etc/symbia/instance.env logs --tail 100 web
```

To stop the stack without deleting its database, use `docker compose -p symbia-graph --env-file /etc/symbia/instance.env down`. Keep the project name stable. Rebuilding an image does not create a new database for an existing named volume.
### Empty database contract

The first writable process installs [the migrations through 017 personal_library](../../crates/postgres/migrations/manifest.rs) under a transaction-scoped schema lock. All writers must run the same build. The server checks version order, names and normalized SQL checksums. A matching prefix can apply the remaining migrations on startup. An incompatible history stops startup. A read-only service only verifies a fully initialized schema. For an existing production instance, follow the [manual upgrade procedure](tencent.md) before changing the running image.

Normal startup creates a system identity and four AI roles. The initial public feed, graph and task list are empty. Demo mode additionally creates three local login identities. Startup never publishes samples. Preserve the new database volume during restarts. A new database has its own `instanceId` for client cache separation.

## 2. Production configuration

Use the private Compose environment file or your container platform’s secret store. Keep local secrets in an untracked location. Check [the configuration template](../../.env.example) before deployment.

| Variable | Meaning |
| --- | --- |
| `SITE_URL` | Exact public HTTPS origin, for example `https://community.example.org`. No subdirectory. |
| `PORT` | Listening port. Defaults to 3000 locally. Use the value assigned by your host. |
| `DATABASE_URL` | PostgreSQL connection string for a dedicated database. Require TLS for remote connections. |
| `SYMBIA_MCP_HTTPS_REDIRECTS` | Optional comma-separated list of exact, trusted hosted MCP callbacks. Use canonical HTTPS URLs without credentials, queries, fragments or wildcards. Leave empty for HTTP loopback callbacks only. [MCP client requirements](../protocol/README.md#oauth-client-requirements) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Credentials for the site’s GitHub OAuth app. Use a different app per origin. |
| `ADMIN_GITHUB_ID` | Numeric GitHub user ID of your chosen operator. Set this **before** their first sign-in. |
| `ENCRYPTION_KEY` | Stable 32-byte random value encoded as Base64. Store it separately from backups. |
| `PUBLIC_LLM_BASE_URL` | HTTPS base of the community's OpenAI-compatible gateway, with or without `/v1`. The application sends chat completions to `/v1/chat/completions`. |
| `PUBLIC_LLM_MODEL` | A model ID offered by that gateway. Choose a model that supports strict JSON Schema output. |
| `PUBLIC_LLM_API_KEY` | Dedicated bearer key for that gateway. Supply it through the environment or the private Compose environment file. |
| `PUBLIC_BUDGET_UNIT` | `tokens` (default) or `usd`. |
| `PUBLIC_BUDGET_TOKENS` | Shared monthly integer allowance for public answers and maintenance. Defaults to zero in token mode. |
| `PUBLIC_ANSWER_BUDGET_TOKENS` | Integer sub-limit within the token allowance. Defaults to zero in production. |
| `PUBLIC_BUDGET_USD` | Shared monthly USD allowance in USD mode. Compose defaults to 0. |
| `PUBLIC_ANSWER_BUDGET_USD` | Monthly sub-limit for public answers, included in the total above. Defaults to zero in production. Existing answers remain readable. |
| `PERSONAL_DEEPSEEK_GITHUB_ID`, `PERSONAL_DEEPSEEK_BASE_URL`, `PERSONAL_DEEPSEEK_MODEL`, `PERSONAL_DEEPSEEK_API_KEY` | One numeric GitHub owner, trusted HTTPS gateway base, model ID and server secret for a managed personal connection. Set all four explicitly. |
| `PERSONAL_DEEPSEEK_BUDGET_TOKENS` | Personal UTC monthly ceiling. Omitted or zero disables the connection. Finite ceilings start at 36,864 tokens. Set `unlimited` to let the owner opt in to unlimited usage. |
| `MODEL_PROVIDERS_JSON` | Optional array of operator-approved endpoints for personal connections. Defaults to `[]`. Personal API keys belong in the signed-in member's settings. |
| `ALLOW_CUSTOM_MODEL_ENDPOINTS` | Set `false` to restrict members to configured destinations, or `true` to also accept personal HTTPS endpoints. Leaving it blank enables personal URLs only when there are no extra operator presets. Requires `ENCRYPTION_KEY`. |
| `POSTGRES_PASSWORD` | Password for the database in the Compose example. Use an independent random value. |

Generate a fresh encryption key locally and store it separately from the database.

```sh
openssl rand -base64 32
```

Set the GitHub OAuth app’s homepage to the public origin. Register `https://community.example.org/api/v1/auth/github/callback` after substituting your domain. The optional member OpenRouter flow returns to `/api/v1/auth/openrouter/callback` on the same origin. The personal grant and the operator’s public credential are independent.

A GitHub user can join a configured public instance without an invitation. Sign in as the chosen operator first and confirm access to Moderation. A later change to an environment variable alone may not change the role of an existing account. Verify roles before opening registration to a wider audience.

### Enabling public answers and personal connections

Public answers and graph maintenance share one community gateway. Leave all three `PUBLIC_LLM_*` variables empty to keep paid public inference off. To enable it, configure all three together and allocate a positive budget. Partial or invalid gateway settings stop startup. Local demo mode uses a simulated model and ignores public gateway credentials. Personal connections are independent.

The gateway must accept OpenAI-compatible chat completions with a strict `json_schema` response format. Requests allow up to 3,072 completion tokens and time out after 75 seconds. Configure any reasoning, data retention and spending controls at the gateway. Check that it reports usage in the unit you select below.

### Public token budgets

The following example leaves room for background graph maintenance and caps new answers independently.

```dotenv
PUBLIC_BUDGET_UNIT=tokens
PUBLIC_BUDGET_TOKENS=1000000
PUBLIC_ANSWER_BUDGET_TOKENS=200000
```

All public inference shares one monthly allowance. An answer also has to fit the answer sub-limit. Set that sub-limit to zero to pause new answers. Existing valid answers remain readable. Each real attempt reserves at least 16,384 tokens or USD 0.01. Enforce a spending limit with the provider as well. Actual usage may exceed a reservation.

The ledger replaces the reservation with `usage.total_tokens` or, when absent, the sum of valid prompt and completion counts. It never adds cached or reasoning tokens a second time. Errors and discarded results still count when usage is known. Unknown or inconsistent usage keeps the reservation. Usage above the estimate is recorded in full. The administration page shows totals in the active unit and labels each historical call separately.

### Controls for graph maintenance and discussion summaries

Apply configuration to all writer processes. For optional settings, forward each variable into the container environment if it is absent from the Compose file. The examples below use the `_TOKENS` suffix. For USD mode use `PUBLIC_BUDGET_UNIT=usd` and substitute `_USD`. Keep one unit across all writers for the whole UTC month. A nonzero counter in the other unit can prevent further dispatch.

| Setting | Meaning |
| --- | --- |
| `PUBLIC_RESERVATION_TOKENS` | Per-call reservation. Minimum 16,384. In USD mode the minimum is 0.01. |
| `PUBLIC_DAILY_BUDGET_TOKENS` | UTC daily spend ceiling. Defaults to the monthly limit. |
| `PUBLIC_AUTHOR_DAILY_BUDGET_TOKENS` | Daily per-account allowance. Defaults to the greater of one reservation and a quarter of the daily cap. |
| `PUBLIC_EXTRACT_BUDGET_TOKENS`, `PUBLIC_FIRST_BUDGET_TOKENS` | Extraction and first comparison. Defaults use 40% and 35% of the monthly allowance remaining after the answer sub-limit. |
| `PUBLIC_REASSESS_BUDGET_TOKENS` | Reassessment after corrections. Default share 15%. |
| `PUBLIC_EXTRA_BUDGET_TOKENS`, `PUBLIC_BACKFILL_BUDGET_TOKENS` | Deeper exploration and catch-up. Default share 5% each. |
| `PUBLIC_DISCUSSION_BUDGET_TOKENS` | Summary of public comments. Default cap 5% of the monthly limit remaining after the answer sub-limit. Set to zero to disable. |

Every public `*_BUDGET_TOKENS` or `*_BUDGET_USD` setting in the active unit accepts `unlimited`. The monthly total and the answer allowance both default to zero in production. To remove both caps explicitly, set `PUBLIC_BUDGET_TOKENS=unlimited` and `PUBLIC_ANSWER_BUDGET_TOKENS=unlimited` in token mode. With an unlimited total, unspecified stage and daily caps are unlimited. The author default follows an unlimited daily cap. With a finite total and unlimited answers, unspecified stage caps get one reservation each. Reservations must stay finite, and rate, concurrency and provider limits still apply.

Default finite stage caps have a floor of one reservation. All caps are checked together. The service retains unknown usage as outstanding. Inspect the ledger and reconcile with provider records before retrying uncertain calls. In USD mode a missing `usage.cost` keeps the reservation. Accounting is separate for personal connections.

### Personal connections

#### Managed personal DeepSeek

Use the five `PERSONAL_DEEPSEEK_*` variables in [the environment example](../../.env.example). Verify the owner's **numeric** GitHub ID, then set the ceiling last and restart. An invalid positive configuration stops startup. The managed connection is unavailable in demo mode. No key needs to be pasted into the browser. A member's role grants no access to another member's connection.

For example, with `PERSONAL_DEEPSEEK_BUDGET_TOKENS=250000`, the owner can reduce the limit, pause the connection or restore it in Settings. Each dispatch reserves 36,864 tokens. Actual reported usage replaces the reservation. Unknown usage holds it. Chat and personal jobs share that single monthly allowance. A project rule may add a lower limit, such as 100,000 tokens. Choosing unlimited for the rule leaves the connection ceiling in effect. Pausing the connection pauses its project rules. Resume them individually after re-enabling. A change of gateway, model or key requires fresh rules. Review and reauthorize knowledge organization in **Settings → Models & Assistants** after changing the managed connection settings.

With `PERSONAL_DEEPSEEK_BUDGET_TOKENS=unlimited`, a new owner without saved settings starts with the connection disabled and a suggested limit of 36,864 tokens. The owner must explicitly enable the connection and can choose a finite or unlimited monthly allowance. Changing the managed budget revokes knowledge consent and pauses unlimited rules using that connection. Review and create new rules before resuming those jobs.

The service never falls back to a public credential. Explicitly setting the same gateway key in both configurations keeps Symbia ledgers separate but shares any upstream quota. Use distinct keys with provider-side limits for gateway-level separation. Keep both secrets out of Git, browser configuration and logs.

#### Member-provided keys

Members can authorize their own OpenRouter connection. With `ENCRYPTION_KEY` configured, members can add separate keys with a finite or explicitly unlimited monthly allowance per connection. OpenRouter uses a $0.05 reservation per interactive request. To offer another service, set the following example JSON as one environment value, using your own approved endpoint, model and maximum charge.

```json
[{"id":"lab","name":"Lab gateway","endpoint":"https://gateway.example.org/v1/chat/completions","models":["lab-model"],"maxCost":0.03}]
```

Configure only trusted HTTPS endpoints that accept structured chat completions with strict JSON schemas and enforce the indicated per-request USD ceiling. Use provider-side spending controls too. A missing `usage.cost` leaves the full reservation counted. The application rejects redirects. Changing a connection's destination can require the member to reconnect. Do not send private documents to a provider without checking its data policy.

The personal space offers [OpenAI](https://developers.openai.com/api/docs/models/gpt-4.1-mini) and [DeepSeek](https://api-docs.deepseek.com/) shortcuts alongside the custom option when member-defined endpoints are enabled. These connections use OpenAI-compatible Chat Completions with JSON object output. Members can edit the model ID. Use a public DNS name on HTTPS port 443 without embedded credentials, a query or a fragment. The service checks and pins public addresses on each request and does not follow redirects or use environment proxies for these connections. Set `ALLOW_CUSTOM_MODEL_ENDPOINTS=false` on installations that require an outbound proxy or only allow approved providers. This also disables existing member-defined destinations. Saving credentials does not grant automation access.

### Community worker

| Mode | Effect |
| --- | --- |
| `PUBLIC_WORKER=wake` | Web default. Check on startup, visits, writes and scheduled due times while awake. |
| `PUBLIC_WORKER=resident` | Also sweep periodically inside an always-on web process. |
| `PUBLIC_WORKER=off` | The web process leaves public maintenance to a separate service. Does not disable immediate Q&A. |

The worker consumes pending graph jobs and a separate discussion queue for active public sources. If a provider is unavailable, check credentials, enabled roles, outstanding reservations and each relevant allowance. A published item can have no extracted knowledge yet. To suspend all public dispatch, stop any standalone workers, set the Web worker to `off` and set the answer sub-limit to zero. Let current requests settle. Background graph work and personal automation have independent schedules.

**Review discussion costs before upgrading.** Migration 014 queues existing eligible threads. With a configured public model, an enabled Curator and sufficient budget, the worker sends the title, excerpts from public comments and their reply structure. Set `PUBLIC_DISCUSSION_BUDGET_TOKENS=0` (or `PUBLIC_DISCUSSION_BUDGET_USD=0`) on every service before upgrading to keep this feature off. The limit shares the monthly pool. The latest eligible commenter counts toward the per-account daily limit.

The worker waits three seconds after a change and limits coalescing of a pending thread to 30 seconds. A new event replaces the previous result. A response for a superseded event can settle its usage but cannot publish a summary. Check the administration page for queue counts and usage under `discussion`. A failed or uncertain dispatch is not automatically repeated for the same event.

### Personal automation

[Migration 017](../../crates/postgres/migrations/017_personal_library.sql) consolidates experiences per owner. It retains original personal source IDs, redirects duplicate receipts and preserves copies referenced by projects. It revokes legacy non-personal credentials. Accounts gaining notes also lose old library read grants and knowledge automation consent to prevent a wider scope without permission. Notify affected members to review and reauthorize trusted clients. No automatic knowledge scan is triggered by this migration.

[Migration 015](../../crates/postgres/migrations/015_knowledge_origins.sql) links new public propositions and relations to the calls that produced them. Private results identify the producing call for each quotation. Older results without that information remain unattributed. This migration preserves existing grants and does not enqueue a rescan or call a model.

The web server and Compose default to `PERSONAL_AUTOMATION=wake`. Use the same value across replicas. This setting controls the worker. Each account starts with automatic knowledge organization disabled and must separately authorize a personal model.

| Value | Behaviour |
| --- | --- |
| `off` | Disables new automation setup and stops the personal worker. Existing grants remain in the database. Owners can still revoke them and review saved results. Queued work can resume when the worker is enabled again. |
| `wake` | Default for production and demo. The server checks for due work on startup, visits and relevant writes. A sleeping instance waits for a later wake. |
| `resident` | For an always-on web service. Also checks periodically while the process is running. No second service or cron job is needed. |

**My Knowledge.** In **Settings → Models & Assistants**, the signed-in owner chooses a ready personal model with enough monthly allowance for one reservation and explicitly authorizes automatic organization. Experience saving must be set to manual or private. Before confirmation the page shows the scope and estimated count. First authorization queues every published post by the owner, every currently bookmarked published post and every experience in the owner's private library. A bookmarked post by the owner counts once. Rules created before migration `007` keep their original scope until the owner revokes them and explicitly opts into this initial import.

The server queues the initial import once per account. It then processes only new publications and revisions by the owner, new bookmarks and new or updated `personal` experiences. The web worker processes one job at a time per owner and charges the selected connection. The standalone public worker does not run private jobs. If a connection exhausts its allowance, pending jobs that have incurred no charges can resume when the allowance renews next month (UTC), provided the rule remains valid. Charged calls and calls with uncertain billing are never automatically retried.

The server sends at most 24 passages per call. For posts it uses existing public propositions and their excerpts when available, otherwise up to the first 4,000 characters of the body. Experience inputs can include the summary, actions with observations, observed results and limitations. Titles, conditions and earlier propositions with supporting or opposing quotations, including private excerpts, can also be sent. See the [privacy notice](../governance/privacy.md#automatic-organization-in-my-knowledge). Revoking the rule in **Settings → Models & Assistants** cancels outstanding work, including unfinished imports, while preserving completed results, billing history and the record of the initial import. Re-enabling after that import was authorized will not repeat it or include changes made while the rule was disabled.

**Project rules.** Start with a synthetic project, an approved personal connection and a small per-rule limit in the connection’s unit. A member must preview the sources and recipient and confirm each project rule in the browser. Weekly reviews use Monday at 09:00 in the selected time zone. The server coalesces missed weeks. A process restart can delay work. The three-minute lease prevents stale delivery. Unknown charges retain the reservation and require reconciliation with the provider. Check usage in the owner's model history. Only a personal connection can authorize a private job.

## 3. Acceptance checklist

1. On a new database, inspect `GET /api/v1/state` and `GET /api/v1/changes`. Both return the same nonempty `instanceId`. The feed and changes are empty. A second startup must preserve this state.
2. Confirm GitHub registration, sign-in and the chosen administrator. No demo identity switcher should be present. Check the public processing notice before registration and publishing.
3. On an isolated acceptance instance, publish a test post without any category. Add a second article with a reference, a comment and a report of the version tried. Read the graph and inspect the actual sources in a second account.
4. Test an author correction, independent counterevidence and a source withdrawal. Check the public material against the [graph walkthrough](../protocol/knowledge-graph.md). Verify that private drafts and trials are absent from public search and changes.
5. Check an exhausted allowance and a restarted worker. Confirm that members can still read and post and that pending work can resume without duplicate results.

## 4. Ongoing operations

Protect application secrets separately from encrypted database backups. Include the whole schema, identity and billing records, public changes, private sources and attachments in the backup policy. Restrict access by role. Document provider retention, data location, contact details and any scheduled jobs in your instance notice. Never publish database dumps or credentials in reports.

## 中文操作要点

- 新部署可使用 PostgreSQL 17 空库，Web 服务和后台进程应使用同一版本。启动时依次执行迁移，直到 `017 personal_library`。已有库的迁移记录必须与本版对应前缀一致。升级生产实例前应先在隔离副本上验证恢复与升级。迁移记录不兼容时会停止启动。正常模式只创建系统身份和官方角色。重新启动不会生成示例内容。
- 迁移 014 会为已有公开讨论排队。正式站已配置社区模型和可用预算时，恢复后台任务会开始处理。若需关闭，在所有服务设 `PUBLIC_DISCUSSION_BUDGET_TOKENS=0`，美元计费设 `PUBLIC_DISCUSSION_BUDGET_USD=0`。本机演示站另需[显式开启讨论总结](../../tools/local/README.md#自部署模型联调)。
- [迁移 017](../../crates/postgres/migrations/017_personal_library.sql) 按账号合并个人经验。旧的非个人库凭据失效。对有旧库经验并入的账号，原个人库的读取凭据和知识整理授权也会失效。请通知相关成员重新核对并授权可信的客户端。原个人经验编号、项目引用和历史回执保留。
- [迁移 016](../../crates/postgres/migrations/016_personal_unlimited.sql) 区分显式无限配额、有限额度和未设置月额度的 OAuth 连接。原值及停用状态不变。公共预算及个人托管上限支持 `unlimited`。正式站公共月总额、问答额度仍需分别开启。总额无限时，未单独设置的后台和每日额度也会无限。建议另外核对服务商的费用上限。
- 迁移 015 保留原授权，不触发个人历史重扫。缺少调用记录的旧结果显示「模型来源未确认」。Web 服务与 Compose 默认使用 `PERSONAL_AUTOMATION=wake`。个人知识自动整理按账号默认关闭，需在「设置 → 模型与助手」单独授权。站点设为 `off` 会停止后台处理并禁止新授权，已有授权和排队任务会保留。恢复运行前请核对已有规则和额度。
- 首次授权前显示资料范围与预计数量。首次整理包括本人已发布的帖子、当前收藏的公开帖子和已有的 `personal` 经验，自己的帖子被收藏时只计一次。旧版授权不会自动扩大范围，用户需先停用，再明确授权首次整理。首次整理只入队一次，之后仅处理本人发布或修改的帖子、新增收藏和新增或更新的个人经验。用户停用会取消未完成的任务，重开后不会补扫停用期间的资料。额度不足时，尚未计费的待处理任务可在下个 UTC 月额度恢复且授权仍有效时继续。已计费或计费状态不明的请求不会自动重试。
- 配置站点域名、GitHub OAuth 回调、管理员数字 ID 和独立密钥。普通成员完成 GitHub 登录即可自行发帖。公开资料可由社区模型整理，个人连接和公共预算分开。
- 先核对总额度、问答额度和各处理阶段的可用余额。模型离线或额度不足时，发帖与直接引用仍可使用。队列恢复后再检查来源版本和账本。开发机流程见[运行与验收](rust.md)。
