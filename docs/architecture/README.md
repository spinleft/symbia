# Architecture · 架构

A member can publish the first article on an empty instance. Each public contribution retains its author, version and original wording. Community AI extracts claims from public text, compares promising candidates and proposes relationships. A reader can inspect evidence and challenge an interpretation. Private work has its own authorization and storage paths.

## Public write and read paths

1. The browser or MCP host submits an explicit action. The server authenticates the actor, checks scope, validates the request and performs the write in a database transaction.
2. The transaction stores the item and its immutable revision. Human links point to the target revision with a purpose. Public contributions register a source reference and a pending graph job. The user can read the original immediately.
3. A worker selects a due job and reserves its budget. Provider I/O runs outside the database transaction. Publication checks the lease, source generation, versions and role again. Only current results can enter the graph.
4. Item detail reads the original, comments, versions, links, backlinks, live graph and visible answers in one read-only snapshot. A separate public change feed supports clients returning after a disconnect.
5. Correcting an AI interpretation does not rewrite the contribution. A source revision can affect many claims. Evidence checks exclude obsolete inputs before deferred processing produces replacement interpretations.

## What identifies a record

| Entity | Identity and validity |
| --- | --- |
| Article | `items.id` and `revisions(item,version)`. A link pins its target version. |
| Question | `questions.id` identifies one prompt under an article. Its status has an independent revision. |
| Public source | `source_refs(kind,source_id,version)`. A new generation invalidates prior processing of the same version. |
| Claim | An excerpt, interpretation and conditions bound to a source reference and generation. |
| Concept | A stable ID. Mentions retain the wording each source used. Names alone cannot establish equivalence. |
| Relationship | A directed pair of claims, a reason, conditions, uncertainty and dispute state. |
| Answer | A question ID, parent article version, answer revision and ordered blocks. Each block needs at least one complete group of current supporting inputs. |
| Client cache | Site, access scope, `instanceId`, object kind, ID and version. Store the public change cursor after applying a page. |

## Private and public work

Member-owned notes, attempted versions and draft projects stay in the personal workflow. An explicit publication creates separate public material. Private data has no direct foreign key path into the source registry. A scoped read grant cannot approve publication or administer another account. Personal providers and the community model have separate credentials and accounting.

## Code map

| Area | Responsibility |
| --- | --- |
| [Client](../../crates/client) and [UI](../../crates/ui) | Shared routes, view state, source inspection and member actions |
| [Web](../../crates/web) and [desktop](../../crates/desktop) | WASM startup, platform integration and native launch |
| [Server](../../crates/server) and [worker](../../crates/worker) | Axum HTTP, HTML, assets and scheduling |
| [Identity](../../crates/identity) and [MCP](../../crates/mcp) | Session, OAuth, scoped access and local stdio tools |
| [Contracts](../../crates/contracts), [domain](../../crates/domain) and [application](../../crates/app) | OpenAPI, validation and transactional business rules |
| [PostgreSQL](../../crates/postgres) and [images](../../crates/images) | Schema history, projections and controlled image conversion |
| [Inference](../../crates/inference) and [personal](../../crates/personal) | Official inference, personal connections, reservations, settlement and drafts |
| [xtask](../../crates/xtask) | Web bundle and local Wiki validation |

## 中文导读

[跨 Agent 接入](agent-integration.md)说明公开知识和私库检索、主动整理、投稿草稿与本人审核的边界。[客户端配置](../protocol/agent-clients.md)提供各宿主的安装与验证方法。

先读[第一篇文章与知识图谱](../protocol/knowledge-graph.md)，再看[社区 AI 与证据维护](llm-agents.md)。公开文章、实际试验和 AI 的解释有不同的身份。系统沿明确依据处理失效，保留其他作者的文字和独立证据。个人经验库和私密尝试不进入公共处理队列。

[界面架构](rust-gpui.md) · [性能验证](rust-benchmarks.md) · [图形测量](rust-graph.md) · [自托管](../deployment/README.md) · [API](../protocol/README.md)
