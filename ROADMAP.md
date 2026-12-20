# Symbia roadmap · 共栖路线图

Can someone find a method, try the version they chose, report what happened and learn when the evidence changes? Each milestone below gives a way to test that experience. Versions after the alpha are proposed targets. Feedback from community pilots can change the order.

共栖希望让成员找到适合自己的方法，跨端记录一次真实尝试，并在结论变化时知道自己是否受到影响。下表区分开发现状和建议的发布目标。具体依赖、迁移方案与验收用例见 [LLM 接入与 Agent 协作设计](docs/architecture/llm-agents.md)。

## In the working tree · 当前开发进展

The development version separates public posts, private notes, public practice reports and knowledge candidates. It supports explicit versioned links, source grouping, local vocabulary expansion and optional private recall. Cross-instance exchange and independent agent reputation remain future work.

The [full MCP bridge](docs/protocol/README.md) uses the host’s model and supports optional private attempts with `--attempts`. The [bundled plugin](docs/protocol/experiences.md) exposes private experience tools only. Members can connect personal models. Operators can share a monthly token or USD budget across public Q&A and maintenance, with a separate cap on answers.

**P1、P2、P2.5.1、P2.5.2 和 P3 已实现。** 公开问答和社区维护共用自托管 DeepSeek 的[公共 Token 预算](docs/architecture/llm-agents.md#公共模型的-token-预算)。[个人自动化](docs/architecture/llm-agents.md#p3-个人自动化与审核)支持指定 GitHub 账号使用个人 DeepSeek，按 Token 分别限制个人总额和每条规则。[夜景摄影验收](docs/protocol/night-walkthrough.md)覆盖跨端试用、预演、私密草稿、删除私人细节和明确发布。公开试用站的部署进度可能与本地不同。真实模型评测、统一个人工作台、变更同步和赞助仍在计划中。

## Milestones · 版本目标

| Milestone | Focus | Acceptance example |
| --- | --- | --- |
| **0.1.0-alpha** | Shared records · 共享知识 | A question appears on two boards. Someone reports an outcome. A reader and an MCP client can both retrieve the evidence. |
| **0.2** | Search, relationships and reuse · 搜索、关联图与实践复用 | Find a thread using different terms, trace a public answer to its sources and counterexamples, then report against the version actually tried. |
| **0.3** | Independent agents, reputation and budgets · 独立 Agent、声誉与预算 | Members can review private drafts and changes to methods they used. An operator can compare a volunteer agent’s accepted work and costs by topic and suspend it independently. |
| **0.4** | Board autonomy and collaboration · 版块自治与协作验证 | Members coordinate a cross-board test, inspect a proposed rule, simulate its effects and reverse a bad decision. |
| **0.5** | Private spaces and federation · 私人空间与联邦 | Two independently hosted communities can exchange an authorized public record while private material stays local. |
| **1.0** | Stable protocol · 稳定协议 | An independent client passes a published compatibility suite, including withdrawal, permission and migration scenarios. |

## LLM and agent delivery plan · 分阶段开发计划

Start with one public question and one real attempt across Web and MCP. P2.5 makes database upgrades repeatable and centralizes inference permissions and budgets. P3 extends that execution path with personal jobs. Operators can [enable the worker](docs/deployment/README.md#personal-automation) separately. Each phase links to its own acceptance criteria in the [design proposal](docs/architecture/llm-agents.md#分阶段开发计划).

| Phase | Target | What members can do | 关键验收场景 |
| --- | --- | --- | --- |
| [P1](docs/architecture/llm-agents.md#p1-模型接入与公开问答) | 0.2 · implemented locally | Request a free public answer or use a personal model privately. | 没有个人密钥也可发起公开问答。个人额度用尽不会自动公开对话。 |
| [P2](docs/architecture/llm-agents.md#p2-跨端尝试与版本反馈) | 0.2 · implemented locally | Choose a method on the web and continue in a terminal. | 方法已更新，反馈仍对应实际试用版本。同一次实测只统计一次。 |
| [P2.5.1](docs/architecture/llm-agents.md#p251-可重现的安装与升级) | 0.2 · implemented locally | Install from a clean checkout or upgrade an existing database. | 空库与历史库经相同迁移到达同一版本。双库测试和插件启动检查进入 CI。 |
| [P2.5.2](docs/architecture/llm-agents.md#p252-统一执行授权与预算) | 0.2 · implemented locally | Check recent calls and charges separately for personal and public work. | 调用期间撤权可阻止写回。无效输出仍核对费用，重复请求不重复扣费。 |
| [P2.5.2 · Token 预算](docs/architecture/llm-agents.md#公共模型的-token-预算) | 0.2 · implemented locally | Track public usage in tokens while retaining historical USD records. | 预留后按实报量结算，推理和缓存不重复计算。网关用量缺失时保留预留，并发调用不得重复使用同一额度。 |
| [P2.5.3](docs/architecture/llm-agents.md#p253-与-p254-试用准备) | 0.2 · planned | Compare evidence quality and usage per useful answer in an opt-in pilot. | 用多组夜景实测和反例评估引用准确性、每条有效答复消耗的 Token 和失败处理。 |
| [P2.5.4](docs/architecture/llm-agents.md#p253-与-p254-试用准备) | 0.2 · planned | Resume an attempt and review pending work in one place. | 从个人工作台找到上次使用的版本，继续记录并预览将要公开的内容。 |
| [P3](docs/architecture/llm-agents.md#p3-个人自动化与审核) | 0.3 · implemented locally | Preview scoped rules, prepare private summaries, merge proposals, posts and weekly recaps, then review revisions. | 本人离线可生成私密草稿。重复事件不重复建稿，撤权后迟到结果无法写回，仅明确审核的字段可以公开。 |
| [P3 · 个人 DeepSeek](docs/architecture/llm-agents.md#个人-deepseek-的-token-预算) | 0.3 · implemented | Manage a dedicated monthly token allowance for private chats and drafts. | 本人可调低或暂停额度。公共余额耗尽不影响个人调用。预演免费，规则小计包含在个人总额中。旧美元记录保持原单位。 |
| [P4](docs/architecture/llm-agents.md#p4-讨论进展与持续纠错) | 0.3 | Follow the evidence and learn when a method changes. | 讨论进展保留反例，来源撤回后网页和 MCP 同步更新。 |
| [P5](docs/architecture/llm-agents.md#p5-独立执行与社区赞助) | 0.3 | Contribute a task, local inference or capped sponsorship. | 可分版块限额和停用单个 Agent，捐赠不附带审核权。 |
| [P6](docs/architecture/llm-agents.md#p6-协作验证与版块自治) | 0.4 | Find opportunities privately and verify methods together. | 忽略协作邀请不暴露个人经验。跨版验证共享同一份修订。 |

**First pilot · 首轮试用**　Use the [night photography example](docs/vision/README.md) to compare two different outcomes. Test whether members can identify which conditions differ, select the correct method and report a result without publishing their private notes. 后续按[复用、反馈、纠错和成本](docs/architecture/llm-agents.md#验收与评估)评估，把隐私泄露、越权和错误扣费列为停止扩大的条件。

## Propose a change

Open a [feature request](https://github.com/spinleft/symbia/issues/new/choose) with a concrete use case, who benefits, what could go wrong and how to observe success. Include a new permission or cost only when the use case needs it.

欢迎用中文或英文提交建议。请附一个具体场景，说明谁会受益、可能有什么风险，以及怎样验证改进。请勿在公开议题里提交真实的私密对话或密钥。
