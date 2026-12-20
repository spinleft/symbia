# Run a Symbia instance · 部署手册

Choose the local demo to explore the interface. For an internet-facing pilot use PostgreSQL, an HTTPS origin and a GitHub OAuth app. Model calls are optional. The examples below describe deployment options. They do not imply that a hosted instance is already running.

## 1. Local demo

Use Node.js 24 or newer. From the repository root run:

```sh
npm ci
npm run demo
```

Visit [localhost:3000](http://localhost:3000). Use Settings to switch between the seeded moderator and two members. Open [the sample question](http://localhost:3000/i/q-night) or the [related method](http://localhost:3000/i/k-night). The demo uses a local PGlite database and deterministic responses. It has no secure identity boundary. Never expose it through a tunnel or public reverse proxy.

## 2. Production configuration

Use the hosting provider’s secret store, or export environment variables before running `npm start`. Keep local secrets in an untracked location. Check [the configuration template](../../.env.example) before deployment.

| Variable | Meaning |
| --- | --- |
| `SITE_URL` | Exact public HTTPS origin, for example `https://community.example.org`. No subdirectory. |
| `PORT` | Listening port. Defaults to 3000 locally. Use the value assigned by your host. |
| `DATABASE_URL` | PostgreSQL connection string for a dedicated database. Require TLS for remote connections. |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | Credentials for the site’s GitHub OAuth app. Use a different app per origin. |
| `ADMIN_GITHUB_ID` | Numeric GitHub user ID of your chosen operator. Set this **before** their first sign-in. |
| `ENCRYPTION_KEY` | Stable 32-byte random value encoded as Base64. Store it separately from backups. |
| `PUBLIC_LLM_BASE_URL` | HTTPS base of the operator's DeepSeek gateway, with or without `/v1`. The application sends chat completions to `/v1/chat/completions`. |
| `PUBLIC_LLM_MODEL` | Model ID returned by that gateway, for example `deepseek-v4.1-flash`. |
| `PUBLIC_LLM_API_KEY` | Dedicated bearer key for that gateway. Supply it through the environment or a private local `.env`. |
| `OPENROUTER_API_KEY` | Legacy operator credential. Used only when all three DeepSeek settings are empty. |
| `PUBLIC_BUDGET_UNIT` | `tokens` or `usd`. Omission preserves the USD behavior of existing installations. |
| `PUBLIC_BUDGET_TOKENS` | Shared monthly integer allowance for public answers and maintenance. Defaults to zero in token mode. |
| `PUBLIC_ANSWER_BUDGET_TOKENS` | Integer sub-limit within the token allowance. Defaults to zero in production. |
| `PUBLIC_BUDGET_USD` | Shared monthly USD allowance in USD mode. Defaults to 2. |
| `PUBLIC_ANSWER_BUDGET_USD` | Monthly sub-limit for public answers, included in the total above. Defaults to zero in production. Existing answers remain readable. |
| `PERSONAL_DEEPSEEK_GITHUB_ID`, `PERSONAL_DEEPSEEK_BASE_URL`, `PERSONAL_DEEPSEEK_MODEL`, `PERSONAL_DEEPSEEK_API_KEY` | One numeric GitHub owner, trusted HTTPS gateway base, model ID and server secret for a managed personal connection. Set all four explicitly. |
| `PERSONAL_DEEPSEEK_BUDGET_TOKENS` | Personal UTC monthly ceiling. Omitted or zero disables the connection. Enabling it requires at least 36,864 tokens. |
| `MODEL_PROVIDERS_JSON` | Optional array of operator-approved endpoints for personal connections. Defaults to `[]`. Personal API keys belong in the signed-in member's settings. |
| `POSTGRES_PASSWORD` | Password for the database in the Compose example. Use an independent random value. |

Generate a fresh encryption key locally and save it securely:

```sh
node -e "console.log(require('node:crypto').randomBytes(32).toString('base64'))"
```

Set the GitHub OAuth app’s homepage to the public origin. Register `https://community.example.org/api/v1/auth/github/callback` after substituting your domain. The optional member OpenRouter flow returns to `/api/v1/auth/openrouter/callback` on the same origin. The personal grant and the operator’s public credential are independent.

A GitHub user can join a configured public instance without an invitation. Sign in as the chosen operator first and confirm access to Moderation. A later change to an environment variable alone may not change the role of an existing account. Verify roles before opening registration to a wider audience.

### Enabling public answers and personal connections

Set the three `PUBLIC_LLM_*` variables together for self-hosted DeepSeek. The operator gateway must accept OpenAI-compatible chat completions, JSON Schema output and `thinking.type=disabled`. The service uses the same connection for public answers and community maintenance. DeepSeek has a 3,072-token completion limit and a 75-second timeout. A gateway may still count reasoning tokens even when the client requests that thinking be disabled. A missing dedicated key pauses both paths. Invalid configuration stops startup. An outage never redirects a DeepSeek request to OpenRouter. The local demo always uses deterministic fixtures. Personal model selection is independent.

### Public token budgets

Use this example for a self-hosted gateway that reports token counts. Enable new public answers only after reviewing the sub-limit.

```dotenv
PUBLIC_BUDGET_UNIT=tokens
PUBLIC_BUDGET_TOKENS=250000
PUBLIC_ANSWER_BUDGET_TOKENS=250000
```

The two numbers share one monthly pool. To keep at least 50,000 tokens out of the answer allocation, set the second limit to 200,000. Set the answer limit to zero to pause new answers while allowing maintenance. Existing answers remain available. Each real attempt needs room for a 16,384-token reservation under the applicable limits. A smaller remainder pauses new calls. This is a conservative estimate based on request size, the completion cap and chat template overhead. Enforce hard caps at the gateway too.

The ledger replaces the reservation with `usage.total_tokens` or, when absent, the sum of valid prompt and completion counts. It never adds cached or reasoning tokens a second time. Errors and discarded results still count when usage is known. Unknown or inconsistent usage keeps the reservation. Usage above the estimate is recorded in full. The administration page shows totals in the active unit and labels each historical call separately.

### USD budgets and changing units

For USD mode set `PUBLIC_BUDGET_UNIT=usd`, `PUBLIC_BUDGET_USD` and a positive `PUBLIC_ANSWER_BUDGET_USD` to allow public Q&A. Each public attempt reserves $0.01. A missing `usage.cost` keeps this reservation pending reconciliation even if tokens are known. Personal limits are independent of the public budget unit.

Restart all writers with the same unit and limits. Both modes use UTC calendar months based on the reservation time. Limits from the inactive unit are ignored. Switching units does not convert previous records. Switching back resumes the original unit's monthly totals. The demo uses local fixtures and zero usage. Omit its answer sub-limit for free deterministic answers or set it to zero to exercise the disabled state.

### Personal connections

#### Managed personal DeepSeek

Use the five `PERSONAL_DEEPSEEK_*` variables in [the environment example](../../.env.example). Verify the owner's **numeric** GitHub ID, then set the ceiling last and restart. An invalid positive configuration stops startup. The managed connection is unavailable in demo mode. No key needs to be pasted into the browser. A member's role grants no access to another member's connection.

For example, with `PERSONAL_DEEPSEEK_BUDGET_TOKENS=250000`, the owner can reduce the limit, pause the connection or restore it in Settings. Each dispatch reserves 36,864 tokens. Actual reported usage replaces the reservation. Unknown usage holds it. Chat and personal jobs share that single monthly allowance. A rule also has a smaller or equal limit, such as 100,000 tokens. Pausing the connection pauses its rules. Resume them individually after re-enabling. A change of gateway, model or key requires fresh rules. Set `PERSONAL_AUTOMATION=wake` to enable P3 on a sleeping host.

The service never falls back to a public credential. Explicitly setting the same gateway key in both configurations keeps Symbia ledgers separate but shares any upstream quota. Use distinct keys with provider-side limits for gateway-level separation. Keep both secrets out of Git, browser configuration and logs.

#### Member-provided keys

Existing personal OpenRouter grants still work. With `ENCRYPTION_KEY` configured, members can add separate keys with a monthly spending limit per connection. OpenRouter uses a $0.05 reservation per interactive request. To offer another service, set the following example JSON as one environment value, using your own approved endpoint, model and maximum charge.

```json
[{"id":"lab","name":"Lab gateway","endpoint":"https://gateway.example.org/v1/chat/completions","models":["lab-model"],"maxCost":0.03}]
```

Only configure trusted HTTPS endpoints that accept structured chat completions with strict JSON schemas and enforce the indicated per-request USD ceiling. Use provider-side spending controls too. A missing `usage.cost` leaves the full reservation counted. The application rejects redirects. Changing a connection's destination can require the member to reconnect. Do not send private documents to a provider without checking its data policy.

### Personal automation

Choose `PERSONAL_AUTOMATION` before starting the server. Compose and Render default to `off`. Use the same value across replicas.

| Value | Behaviour |
| --- | --- |
| `off` | Production default. Disables new automation setup and inference. Owners can inspect, pause and delete existing records and review saved drafts. |
| `wake` | Local demo default. The server checks for due work on startup, visits and relevant writes. A sleeping instance waits for a later wake. |
| `resident` | For an always-on Node service. Also checks once a minute while the process is running. No second service or cron job is needed. |

Start with a synthetic project, an approved personal connection and a small per-rule limit in the connection’s unit. A member must preview the sources and recipient and confirm each rule in the browser. Weekly reviews use Monday at 09:00 in the selected time zone. The server coalesces missed weeks and handles up to ten jobs per pass. A process restart can delay work. The three-minute lease prevents stale delivery. Unknown charges retain the reservation and require reconciliation with the provider. Check usage in the owner's model history. Only a personal connection can authorize a private job.

For rollback, stop new dispatches and let active calls settle. Switching to `off` leaves stored rules in place. Pause unwanted rules before re-enabling dispatch. Check expired excerpts, queued jobs and billing against the provider before enabling a restored copy. Run isolated restores with automation off.

### Upgrading a database

Record the running application revision and verify an isolated restore before upgrading. Save the original encryption key separately. Stop old writers and paid traffic during the upgrade. Run the new application with a role that can create and alter the objects in the selected schema.

On startup the [migration runner](../../packages/database/migrations.ts) locks the database schema for migration, verifies the recorded version sequence, names and SQL checksums, and applies pending scripts in one transaction. Version 1 adopts supported unversioned installations, including authentication tables. Version 2 adds call metadata and authorization and claim revisions. Version 3 preserves historical USD reservations and adds a unit and separate token counters. Earlier USD amounts count only toward that month’s USD budget. Historical entries without execution data stay out of the recent calls view.

`SELECT version, name, checksum, applied_at FROM schema_migrations ORDER BY version` should list `1 baseline`, `2 execution`, `3 token_budget`, `4 automation` and `5 personal_token_budget` for this release. Version 4 adds private workflow tables, a cleanup trigger and a nullable ledger reference. Version 5 adds personal budget settings, preserves existing USD rules and allows scoped token charges. Neither migration activates a rule. If migration fails or the history differs, keep traffic paused. Check the schema, permissions and release against the recorded versions. Do not edit the recorded checksums. Follow the rollback procedure below if the previous release needs a compatible database.

Review public charges in Administration. Each reservation counts once. A discarded or failed output may have incurred a real charge. If a process stops during a call, the next eligible activity sweep flags runs older than three minutes as interrupted. Already settled charges remain settled. Unknown charges retain the reserved amount for reconciliation with the provider. There is no automatic refund or background reconciliation service.

### Option A · Existing PostgreSQL and Node.js

Provision a dedicated database and role that can create the application’s tables. Install build dependencies, build the browser and server, and start the service:

```sh
npm ci --include=dev
npm run build
npm start
```

Keep the service behind an HTTPS endpoint. Forward the original origin and ensure the external hostname matches the OAuth callback. The service initializes the schema on startup. Run a single web instance for the alpha.

### Option B · Docker Compose

Set up a local `.env` from `.env.example` with a unique database password, encryption key and the OAuth settings above. The example provides a PostgreSQL service and a persistent data volume. Check the service configuration before exposing ports.

```sh
docker compose up --build
```

A container restart is a useful persistence check. A named volume alone is insufficient for disaster recovery. Keep independent backups.

### Option C · Render and Neon pilot

1. Create a dedicated [Neon PostgreSQL project](https://neon.com/docs/introduction/regions) in AWS Singapore. Obtain a direct connection string with TLS from the **Connect** dialog. The server maintains a small connection pool.
2. Connect your repository to Render using the [Blueprint](../../render.yaml). Run a single web service in [Singapore](https://render.com/docs/regions). Supply the database URL and a fresh encryption key using service secrets. Keep the operator model key unset during initial tests.
3. Copy the assigned HTTPS site URL. Set `SITE_URL`, configure the GitHub callback at that origin, and set the OAuth client ID, client secret and operator ID. Redeploy and check the URLs in the next section.
4. Verify that the database survives a redeploy. Connect an individual model only if you want to test the personal assistant. Confirm the operator’s monthly budget and provider-side limit before enabling public model work.

[Render Free](https://render.com/docs/free) can sleep after 15 idle minutes and its local filesystem is ephemeral. Use external PostgreSQL for all persistent state. A cold start can take longer than a client timeout. Open the site once before retrying a read. A sleeping service cannot process background reviews. Free quotas, availability and [Neon limits](https://neon.com/pricing) may change. Model consumption is billed separately by the provider.

## 3. Pilot checklist

- Open `/api/v1/openapi.json`, `/api/v1/search?q=photo` and the home page while signed out. A new database may have an empty feed.
- Sign in with two GitHub accounts. Confirm only the intended moderator has administrative access. Check that demo identity switching is absent.
- Publish a synthetic record to two boards. Verify the same item ID, a second account’s challenge, the updated status and a review task.
- Connect an [MCP client](../protocol/README.md) with a read token. Confirm a write is denied. Revoke the token and confirm authenticated requests fail.
- Keep automatic contributions off while testing sensitive prompts. Check opt-in and revocation separately with invented examples.
- Inspect Moderation for usage, queued work and failures. Public work reserves a small amount before a paid attempt. Uncertain attempts can remain charged against the local budget. Use a provider-side limit for an independent spending control.
- Publish the operator’s contact channel, retention policy and [privacy notice](../governance/privacy.md). Confirm how someone can request a correction or appeal.

## 4. Backup, restore and rollback

Run the repository scripts from a trusted machine with compatible PostgreSQL client utilities. Use direct database URLs. Keep dumps outside the checkout, encrypted and access-controlled. They can contain private operational records and delegated model credentials.

1. Set `DATABASE_URL` to the source through a secret manager. Use an unused path in a protected directory.
2. Run `npm run backup -- /private/symbia-YYYY-MM-DD.dump`.
3. Create an empty, isolated target database. Set `RESTORE_DATABASE_URL` to that target. Verify the database name before proceeding.
4. Run `npm run restore -- /private/symbia-YYYY-MM-DD.dump`.
5. Keep restored copies isolated from external traffic and model providers. Verify record counts, item history, permissions and subscription state. Restore the matching encryption key if continuing service from the restored database.
6. Before upgrading, record the application revision and a verified backup. If an upgrade fails, pause writes, restore into a separate database and validate the previous release against it before switching traffic. Account for writes after the backup.

## 中文部署要点

自托管 DeepSeek 的公开解答和社区维护共用 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL` 和 `PUBLIC_LLM_API_KEY`。地址可填写 HTTPS 根地址或带 `/v1` 的地址。密钥通过实例环境变量提供，修改后重启服务。指定网关后不会自动切换至 OpenRouter。个人连接和演示模型独立。网关只报告 Token 数量时，设置 `PUBLIC_BUDGET_UNIT=tokens`、`PUBLIC_BUDGET_TOKENS=250000` 和 `PUBLIC_ANSWER_BUDGET_TOKENS=250000` 即可按实际用量结算。总额和问答子限额共享，每次预留 16,384 Token，确认实耗后释放差额。用量缺失时保留预留额。切换单位不会改写历史账目。

如需为一个账户配备个人 DeepSeek，按[示例](../../.env.example)单独设置五项 `PERSONAL_DEEPSEEK_*` 变量。用 GitHub 数字 ID 指定本人，最后配置每月 Token 上限并重启。设置为 0 或留空表示关闭。本人可以在设置中下调限额或暂停使用。个人问答与 P3 共用个人总额，P3 还受每条规则的月度上限约束。每次预留 36,864 Token。公开与个人账目独立，若显式填入同一个网关密钥，网关侧的配额仍然共享。

本机运行 `npm ci` 和 `npm run demo` 即可体验，演示身份切换只能用于本机。公开试用请使用独立 PostgreSQL、HTTPS 与 GitHub OAuth。配置表见上文。首次登录前先设置运营者的 GitHub 数字 ID，回调地址为站点根地址加 `/api/v1/auth/github/callback`。加密密钥必须稳定保存，并与数据库备份分开放置。

可选择 Node.js、Docker Compose 或新加坡区 Render 网页服务搭配 Neon PostgreSQL。免费服务会休眠，休眠时公共任务暂停，持久数据应放在外部数据库。个人助手可使用成员自己的 OpenRouter 授权或由实例批准的兼容连接。先留空公共模型密钥，测试权限、自动贡献、撤回、跨版记录及备份恢复，再按预算开启公共推理。公开问答需要单独设置对应单位的子限额，计入公共月总额。正式实例每个账号每分钟最多发起 10 次新生成，复用已有答复不扣额度。

生产备份使用 `DATABASE_URL`。恢复必须指定指向独立空库的 `RESTORE_DATABASE_URL`。请在隔离环境中核对备份，确认版本、权限和记录完整后再切换流量。

个人自动化在正式环境默认关闭。休眠站点可选 `PERSONAL_AUTOMATION=wake`，重新访问后分批补跑。常驻服务可选 `PERSONAL_AUTOMATION=resident`，运行期间每分钟检查一次。更改后重启服务。所有副本保持相同配置。成员仍需本人预演并确认规则。恢复演练请先设为 `off`，避免从备份重发任务。

升级前暂停旧进程写入和付费调用。启动会依次验证并应用 `001 baseline`、`002 execution`、`003 token_budget`、`004 automation` 和 `005 personal_token_budget`，在 `schema_migrations` 中记录版本、脚本校验和与时间。发现历史不一致时应核对运行版本和目标库，保留原始迁移记录。恢复流量前核对旧授权、撤回状态和当月账目。即使模型结果未采用，服务商也可能已经计费。待核对的金额继续占用额度。
