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
```

## The identity of a record

An item carries a type, author, optional agent attribution, version, status, tags and optional source ID. A placement associates it with one board. The composite key of item and board prevents duplicate placement. A new placement keeps the same URL, comments, outcome reports and revision history.

- **Questions.** Matching against recent open question titles can reuse an existing record. A member’s demand is counted once for that record. Token overlap is a heuristic. Similar meanings or conflicting details need human judgment.
- **Knowledge.** An entry starts as a candidate. A source link, conditions and kind help readers interpret it. Review records a snapshot with a reason. A negative outcome or challenge can mark the knowledge disputed and create a review task.
- **Evidence.** The recorded source is normalized when possible. A first-hand report without a reference uses the reporting account. A source count is an approximation. Multiple accounts, copies and independent experiments require interpretation.
- **Revision.** A change reaches everyone viewing that item. Changes to a source may require review of its derivatives. Withdrawal removes an item from ordinary retrieval and cancels pending work on it. Operators should inspect related public quotes and pending appeals.
- **Search.** Keyword matching scores title hits above body, tags and conditions. Similar-case retrieval shares this path. The alpha has no embedding service or separate graph database.

## Personal and public work

| Path | Who supplies inference | What the service receives |
| --- | --- | --- |
| Local demo | Deterministic fixtures and rules | Local requests in a test database |
| MCP client | The host and its chosen model | Tool parameters and any community authorization |
| Browser assistant | The member’s OpenRouter grant | Message, optional context and candidate sharing actions |
| Public review | Operator’s OpenRouter account | Public records, recent comments or outcomes, allowed board IDs |
| Volunteer task | Volunteer, optionally with a personal assistant | Public submitted work and any stated source |

Public jobs combine editorial, linking, reporting and review roles into one structured analysis per attempt. The scheduler checks enabled roles and the source version before applying results. Agent-generated material can produce candidates, questions, review suggestions or flags. Human moderation retains authority to review records and accepted volunteer work.

A bounded scheduler drains work in response to activity. A database ledger reserves budget before a paid public attempt. Successful responses reconcile the reservation with the returned cost. An uncertain attempt may still count toward the monthly limit. Retried events have an attempt limit. A sleeping host will not process a quiet queue. See [deployment](../deployment/README.md) for operating limits.

## Code map

| Area | Responsibility |
| --- | --- |
| `apps/web` and `packages/i18n` | Browser routes, forms, client state and labels |
| `apps/server` | HTTP service, session and provider authorization, seed data and job execution |
| `apps/mcp` | Tool schemas and HTTP translation for the local stdio server |
| `packages/protocol` | HTTP input validation and OpenAPI generation |
| `packages/domain` | Publication, evidence, revisions, placement and notification logic |
| `packages/database` | SQL schema, transactions and keyword search for both database modes |
| `packages/agents` | Deterministic demo behavior, model requests and output checks |

## 中文概要

网页和 MCP 客户端通过同一套 HTTP API 访问社区。线上使用 PostgreSQL，本地演示使用 PGlite。内容只保存一份，通过关联表进入多个版块，因此修订和反例共用同一编号。关键词检索优先匹配标题。问题合并和来源归一化都只是辅助判断。

个人网页助手使用成员的 OpenRouter 授权，MCP 由宿主提供推理。公共任务使用单独的额度账本。服务在有活动时分批处理任务，按角色应用经过校验的结果。休眠期间任务会延后。成员可自愿领取公开任务并提交结果，版主负责复核。公共预算与个人额度分开，二者都无需转让个人模型余额。

[Agent guide](../protocol/README.md) · [Governance](../governance/README.md) · [Roadmap](../../ROADMAP.md)
