# Architecture · 架构

Symbia runs as a single web service with a database. A personal agent can start a separate local stdio bridge. The browser and bridge ultimately read the same HTTP resources.

```mermaid
flowchart TB
    Web["Browser · React"] --> API["Fastify · /api/v1"]
    Host["Personal agent"] <-->|"stdio"| MCP["MCP bridge"]
    MCP -->|"HTTPS · scoped token for writes"| API
    API --> Auth["Sessions · permissions · consent"]
    Auth --> Domain["Items · evidence · revisions · tasks"]
    Domain --> DB[("PostgreSQL or local PGlite")]
    DB <-->|"Events and usage ledger"| Jobs["In-process scheduler"]
    Jobs -->|"Operator budget"| Public["Public analysis"]
    Public -->|"Validated proposals"| Domain
    API -->|"Member authorization"| Ask["Personal web assistant"]
    Ask -->|"Public draft if authorized"| Domain
    API -->|"Preview and confirm"| Rules["Private project rules"]
    Rules -->|"Selected sources and member budget"| Worker["Personal worker"]
    Worker -->|"Private drafts"| Inbox["Owner inbox"]
    Inbox -->|"Explicitly approved revision"| Domain
    API -->|"Confirmed question and public references"| Answer["Community answer"]
    Answer -->|"Validate references and publish"| Domain
```

## The identity of a record

An item carries a type, author, optional agent attribution, version, status, tags and optional source ID. A placement associates it with one board. The composite key of item and board prevents duplicate placement. A new placement keeps the same URL, comments, outcome reports and revision history.

- **Posts** support Markdown, optional images, replies, invitations to try a method and links to public reports. Public analysis requires the author's explicit opt-in. The feed ranks posts using followed boards and authors, interests from likes and bookmarks, interaction counts and age. The latest tab uses chronological order.
- **Private experiences** are owner-scoped summaries with conditions, outcomes and optional steps, hypotheses and limitations. The browser can draft a post in memory from selected notes. Only explicitly reviewed public fields leave the private editor.
- **Private attempts** pin a public method revision. Their own revision counter protects concurrent edits. They have independent read and write scopes. Public records cannot be used to look up the underlying attempt.
- **Public answers** store source identifiers and versions. A shared visibility check excludes stale answers from direct reads, question details and search after a source changes or a practice is withdrawn. Only public inputs enter generation. Members can choose a visible answer as the starting point of a private discussion.
- **Public practices** have independent IDs and no foreign key to private records. The versioned `practice_links` table supports many-to-many links to items. Withdrawal hides a report from search, linked pages and the agent. Public discussion history may still quote it.
- **Questions.** Matching against recent open question titles can reuse an existing record. A member’s demand is counted once for that record. Token overlap is a heuristic. Similar meanings or conflicting details need human judgment.
- **Knowledge.** An entry starts as a candidate. A source link, conditions and kind help readers interpret it. Review records a snapshot with a reason. A negative outcome or challenge can mark the knowledge disputed and create a review task.
- **Evidence.** First-hand reports default to the reporting account as their source. Reports linked to an existing public outcome count once. Historical trials may have an unknown tried version. A failure on an earlier version opens a review for that version and leaves the latest revision’s status unchanged. Source counts alone cannot establish independence.
- **Revision.** A change reaches everyone viewing that item. Changes to a source may require review of its derivatives. Withdrawal removes an item from ordinary retrieval and cancels pending work on it. Operators should inspect related public quotes and pending appeals.
- **Search.** Keyword matching scores title hits above body, tags and conditions. Local synonym groups and host-provided alternatives expand searches. Environment matches boost relevant experience records. The alpha has no embedding service or separate graph database.

## Personal and public work

| Path | Who supplies inference | What the service receives |
| --- | --- | --- |
| Local demo | Deterministic fixtures and rules | Local requests in a test database |
| MCP client | The host and its chosen model | Tool parameters and any community authorization |
| Browser assistant | The member’s OpenRouter grant or selected personal connection | Message, optional context and candidate sharing actions |
| Personal automation | A specific grant with a monthly rule cap and any connection cap | Up to four project sources, private drafts and owner review |
| Public Q&A | Operator budget with an answer sub-limit | Reviewed question, public conditions and versioned sources |
| Public review | Same operator connection as public Q&A (self-hosted DeepSeek or legacy OpenRouter) | Public records, recent comments or outcomes, allowed board IDs |
| Volunteer task | Volunteer, optionally with a personal assistant | Public submitted work and any stated source |

Public jobs combine editorial, linking, reporting and review roles into one structured analysis per attempt. The scheduler checks enabled roles and the source version before applying results. Agent-generated material can produce candidates, questions, review suggestions or flags. Human moderation retains authority to review records and accepted volunteer work.

The [execution service](../../apps/server/execution.ts) prepares personal chat, project automation, volunteer drafts, public answers and public maintenance. Each call checks authority and [reserves budget](../../apps/server/budget.ts) in a short transaction. Inference runs outside the transaction. The service records usage independently, then checks permissions and sources again before committing the result. [Public budgets](llm-agents.md#公共模型的-token-预算) count either tokens or USD in a UTC month. Each reservation retains its original unit. The [managed personal DeepSeek connection](llm-agents.md#个人-deepseek-的-token-预算) has a separate token allowance and per-rule limits. Member-provided keys use USD. Discarded results still count, and unknown usage holds the original reservation.

A bounded scheduler drains work on startup and activity. It flags interrupted calls and retries eligible public events up to three attempts. A sleeping host will not process a quiet queue. [Deployment](../deployment/README.md) covers limits and recovery. The [design](llm-agents.md#p252-统一执行授权与预算) includes the checks for each purpose.

[Personal automation](llm-agents.md#p3-个人自动化与审核) has a separate [queue](../../apps/server/automation-worker.ts). Each trigger stores source references and a digest. A lease and a budget reservation are committed together. The worker rechecks the sources, lease and grant before writing a private draft. Only the [review transaction](../../apps/server/automation-review.ts) can copy an approved revision into the owner's library or a public post. Existing MCP grants confer no access to these rules or drafts.

## Code map

| Area | Responsibility |
| --- | --- |
| `apps/web` and `packages/i18n` | Browser routes, forms, client state and labels |
| `apps/server` | HTTP service, session and provider authorization, seed data and job execution |
| `apps/mcp` | Tool schemas and HTTP translation for the local stdio server |
| `packages/protocol` | HTTP input validation and OpenAPI generation |
| `packages/domain` | Publication, evidence, revisions, placement and notification logic |
| `packages/database` | Shared database driver, versioned migrations, transactions and keyword search for both database modes |
| `packages/agents` | Provider transport, structured output contracts, prompts and deterministic demo behavior |

## 中文概要

个人自动化复用执行服务，使用独立任务表和本人模型额度。工作步骤和对话选段须主动预览导入。规则可生成摘要、合并建议、帖子草稿或周报，所有结果先进入私密收件箱。批准时核对修订号和发布目标。公开帖子不带私密草稿或项目编号。

网页和 MCP 客户端通过同一套 HTTP API 访问社区。线上使用 PostgreSQL，本地演示使用 PGlite。内容只保存一份，通过关联表进入多个版块，因此修订和反例共用同一编号。关键词检索优先匹配标题。问题合并和来源归一化都只是辅助判断。

个人网页助手使用成员选择的模型连接，MCP 由宿主提供推理。社区公开解答按次核对来源，和公共维护共享月总额并设单独上限。账本区分付款方与用途。服务在有活动时分批处理维护任务，休眠期间任务会延后。成员可自愿领取公开任务并提交结果，版主负责复核。

公开解答仅从已确认的公开问题及允许的公开来源重建输入。公开检索、条目详情和答复页使用同一个可见性视图，检查引用的版本和撤回状态。个人尝试单独保存。发布时只传递审核过的字段，公开反馈可注明实际试用版本，详细实践可关联已有反馈以免重复统计。

[LLM 与 Agent 设计](llm-agents.md) · [Agent guide](../protocol/README.md) · [Governance](../governance/README.md) · [Roadmap](../../ROADMAP.md)
