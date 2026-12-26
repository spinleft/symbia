# Run a Symbia instance · 自托管部署

本手册面向一台新服务器。使用新的数据库和密钥，先在回环端口验收，再通过反向代理开放站点。仓库不包含线上站点的发布任务。开发机和本机 OAuth 验收见 [Rust 运行与验收](rust.md)。

设置稳定的 `ENCRYPTION_KEY` 和 `SITE_URL` 后，Web 服务自动为 [Agent 更新清单](../protocol/agent-updates.md)签名。已有独立签名私钥的站点可继续用 `compose.agent-updates.yaml` 挂载原文件。

## 1. Fresh installation

### Docker Compose

Use a Linux x86-64 or ARM64 host with Docker Compose. Run from a clean checkout. The build compiles the Rust binaries and GPUI Web bundle. It verifies a pinned native libvips archive with SHA-512 and copies the shared library and notices into the runtime image. A PostgreSQL 17 service keeps its own volume. Only the web port is published, on host loopback.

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

Check `/new`, `/connect` and the interactive reader before routing traffic. Terminate TLS on a trusted proxy. Set `TRUST_PROXY=on` only when it overwrites incoming forwarded addresses and the server cannot be reached directly. Keep the PostgreSQL volume and private environment file across restarts. Use the same `--env-file` for every command.

### What runs in the container

The image starts `symbia-server` as a non-root user. The built-in public worker runs in wake mode by default. Set `PUBLIC_WORKER=resident` for an always-on queue on a single server. If using a separate worker, set the web service to `PUBLIC_WORKER=off` and run `symbia-worker` with the same image, network and settings. Compose injects the application database URL from the container's PostgreSQL credentials.

The image sets `SYMBIA_ENV=production`, which disables demo accounts and experimental desktop grants. It includes the GPUI bundle and compressed files under `/app/target/gpui-web`. Use the web interface or a separately built desktop client. No host Rust toolchain is required.

```sh
docker compose -p symbia-graph --env-file /etc/symbia/instance.env ps
docker compose -p symbia-graph --env-file /etc/symbia/instance.env logs --tail 100 web
```

To stop the stack without deleting its database, use `docker compose -p symbia-graph --env-file /etc/symbia/instance.env down`. Keep the project name stable. Rebuilding an image does not create a new database for an existing named volume.
### Empty database contract

Choose a new database and schema. The first writable process installs [001 baseline, 002 graph, 003 inference and 004 agent](../../crates/postgres/migrations/manifest.rs) under a transaction-scoped schema lock. All writers must run the same build. The server checks version order, names and normalized SQL checksums. An incompatible history stops startup. This release has no upgrade path from an earlier installation. A read-only service only verifies a fully initialized schema.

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
| `PERSONAL_DEEPSEEK_BUDGET_TOKENS` | Personal UTC monthly ceiling. Omitted or zero disables the connection. Enabling it requires at least 36,864 tokens. |
| `MODEL_PROVIDERS_JSON` | Optional array of operator-approved endpoints for personal connections. Defaults to `[]`. Personal API keys belong in the signed-in member's settings. |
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

### Controls for graph maintenance

Apply configuration to all writer processes. For optional settings, forward each variable into the container environment if it is absent from the Compose file. The examples below use the `_TOKENS` suffix. For USD mode use `PUBLIC_BUDGET_UNIT=usd` and substitute `_USD`. Keep one unit across all writers for the whole UTC month. A nonzero counter in the other unit can prevent further dispatch.

| Setting | Meaning |
| --- | --- |
| `PUBLIC_RESERVATION_TOKENS` | Per-call reservation. Minimum 16,384. In USD mode the minimum is 0.01. |
| `PUBLIC_DAILY_BUDGET_TOKENS` | UTC daily spend ceiling. Defaults to the monthly limit. |
| `PUBLIC_AUTHOR_DAILY_BUDGET_TOKENS` | Daily per-account allowance. Defaults to the greater of one reservation and a quarter of the daily cap. |
| `PUBLIC_EXTRACT_BUDGET_TOKENS`, `PUBLIC_FIRST_BUDGET_TOKENS` | Extraction and first comparison. Defaults use 40% and 35% of the monthly allowance remaining after the answer sub-limit. |
| `PUBLIC_REASSESS_BUDGET_TOKENS` | Reassessment after corrections. Default share 15%. |
| `PUBLIC_EXTRA_BUDGET_TOKENS`, `PUBLIC_BACKFILL_BUDGET_TOKENS` | Deeper exploration and catch-up. Default share 5% each. |

Default stage caps have a floor of one reservation. All caps are checked together. The service retains unknown usage as outstanding. Inspect the ledger and reconcile with provider records before retrying uncertain calls. In USD mode a missing `usage.cost` keeps the reservation. Accounting is separate for personal connections.

### Personal connections

#### Managed personal DeepSeek

Use the five `PERSONAL_DEEPSEEK_*` variables in [the environment example](../../.env.example). Verify the owner's **numeric** GitHub ID, then set the ceiling last and restart. An invalid positive configuration stops startup. The managed connection is unavailable in demo mode. No key needs to be pasted into the browser. A member's role grants no access to another member's connection.

For example, with `PERSONAL_DEEPSEEK_BUDGET_TOKENS=250000`, the owner can reduce the limit, pause the connection or restore it in Settings. Each dispatch reserves 36,864 tokens. Actual reported usage replaces the reservation. Unknown usage holds it. Chat and personal jobs share that single monthly allowance. A rule also has a smaller or equal limit, such as 100,000 tokens. Pausing the connection pauses its rules. Resume them individually after re-enabling. A change of gateway, model or key requires fresh rules. Set `PERSONAL_AUTOMATION=wake` to enable jobs on a sleeping host.

The service never falls back to a public credential. Explicitly setting the same gateway key in both configurations keeps Symbia ledgers separate but shares any upstream quota. Use distinct keys with provider-side limits for gateway-level separation. Keep both secrets out of Git, browser configuration and logs.

#### Member-provided keys

Members can authorize their own OpenRouter connection. With `ENCRYPTION_KEY` configured, members can add separate keys with a monthly spending limit per connection. OpenRouter uses a $0.05 reservation per interactive request. To offer another service, set the following example JSON as one environment value, using your own approved endpoint, model and maximum charge.

```json
[{"id":"lab","name":"Lab gateway","endpoint":"https://gateway.example.org/v1/chat/completions","models":["lab-model"],"maxCost":0.03}]
```

Configure only trusted HTTPS endpoints that accept structured chat completions with strict JSON schemas and enforce the indicated per-request USD ceiling. Use provider-side spending controls too. A missing `usage.cost` leaves the full reservation counted. The application rejects redirects. Changing a connection's destination can require the member to reconnect. Do not send private documents to a provider without checking its data policy.

### Community worker

| Mode | Effect |
| --- | --- |
| `PUBLIC_WORKER=wake` | Web default. Check on startup, visits, writes and scheduled due times while awake. |
| `PUBLIC_WORKER=resident` | Also sweep periodically inside an always-on web process. |
| `PUBLIC_WORKER=off` | The web process leaves public maintenance to a separate service. Does not disable immediate Q&A. |

The worker consumes pending graph jobs for active public sources. If a provider is unavailable, check credentials, enabled roles, outstanding reservations and each relevant allowance. A published item can have no extracted knowledge yet. To suspend all public dispatch, stop any standalone workers, set the Web worker to `off` and set the answer sub-limit to zero. Let current requests settle. Background graph work and personal automation have independent schedules.

### Personal automation

Choose `PERSONAL_AUTOMATION` before starting the server. Compose defaults to `off`. Use the same value across replicas.

| Value | Behaviour |
| --- | --- |
| `off` | Production default. Disables new automation setup and inference. Owners can inspect, pause and delete existing records and review saved drafts. |
| `wake` | Local demo default. The server checks for due work on startup, visits and relevant writes. A sleeping instance waits for a later wake. |
| `resident` | For an always-on web service. Also checks periodically while the process is running. No second service or cron job is needed. |

Start with a synthetic project, an approved personal connection and a small per-rule limit in the connection’s unit. A member must preview the sources and recipient and confirm each rule in the browser. Weekly reviews use Monday at 09:00 in the selected time zone. The server coalesces missed weeks and handles up to ten jobs per pass. A process restart can delay work. The three-minute lease prevents stale delivery. Unknown charges retain the reservation and require reconciliation with the provider. Check usage in the owner's model history. Only a personal connection can authorize a private job.

## 3. Acceptance checklist

1. On a new database, inspect `GET /api/v1/state` and `GET /api/v1/changes`. Both return the same nonempty `instanceId`. The feed and changes are empty. A second startup must preserve this state.
2. Confirm GitHub registration, sign-in and the chosen administrator. No demo identity switcher should be present. Check the public processing notice before registration and publishing.
3. On an isolated acceptance instance, publish a test post without any category. Add a second article with a reference, a comment and a report of the version tried. Read the graph and inspect the actual sources in a second account.
4. Test an author correction, independent counterevidence and a source withdrawal. Check the public material against the [graph walkthrough](../protocol/knowledge-graph.md). Verify that private drafts and trials are absent from public search and changes.
5. Check an exhausted allowance and a restarted worker. Confirm that members can still read and post and that pending work can resume without duplicate results.

## 4. Ongoing operations

Protect application secrets separately from encrypted database backups. Include the whole schema, identity and billing records, public changes, private sources and attachments in the backup policy. Restrict access by role. Document provider retention, data location, contact details and any scheduled jobs in your instance notice. Never publish database dumps or credentials in reports.

## 中文操作要点

- 在全新 PostgreSQL 17 空库上使用同一版本的 Web 服务和后台进程。启动建立 `001 baseline`、`002 graph`、`003 inference`、`004 agent`，正常模式只创建系统身份和官方角色。重新启动不会生成示例内容。已有旧结构与本版不兼容。
- 配置站点域名、GitHub OAuth 回调、管理员数字 ID 和独立密钥。普通成员完成 GitHub 登录即可自行发帖。公开资料可由社区模型整理，个人连接和公共预算分开。
- 先核对总额度、问答额度和各处理阶段的可用余额。模型离线或额度不足时，发帖与直接引用仍可使用。队列恢复后再检查来源版本和账本。开发机流程见[运行与验收](rust.md)。
