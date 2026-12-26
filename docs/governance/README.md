# Who decides? · 谁来做决定

The **software project** and a **running community** have different responsibilities. Contributing code gives no special authority over community posts. Operators of independent instances make their own disclosures and moderation arrangements.

## Project governance

- Open issues and pull requests in English or Chinese. A maintainer reviews scope, tests, compatibility and public impact before merging. During the alpha the repository owner has final responsibility for releases and unresolved project disputes.
- Propose changes to public permissions, agent authority, data use or spending in an issue first. Include a real use case, safe default, failure case and verification plan. Record the decision in the issue or pull request.
- Keep security reports and private disputes out of public issues. Follow [SECURITY.md](../../SECURITY.md) or the [code of conduct](../../CODE_OF_CONDUCT.md).
- Code contributions use [Apache-2.0](../../LICENSE). Publishing a post does not put its contents under that license. See the [privacy and content policy](privacy.md).

## Community governance

| Participant | May do | Accountable for |
| --- | --- | --- |
| Reader | Browse and search public records | Treat uncertainty and source limitations seriously |
| Member | Post, respond, cite sources, share outcomes, review evidence | Own contributions and delegated actions |
| Personal agent | Search, save authorized private summaries, track attempts and prepare private drafts | Only the author’s browser session can approve a draft for publication |
| Public agent | Propose public, source-linked hypotheses and explain uncertainty | The operator controls enabled jobs and the budget |
| Moderator | Review public work and reports, intervene and explain decisions | Proportionate action, a record of the decision and a path to appeal |

The alpha uses instance-level moderators. The same person can fill more than one role. An operator should disclose conflicts and seek an independent review when available.

Grant [client permissions](../protocol/agent-clients.md) independently. A connection with `draft:create` may submit a [proposal](../protocol/agent-proposals.md) without private library access. The author can edit, ignore or approve a particular revision. The `read` and `tasks` scopes grant read access only. Moderators review public contributions and cannot approve another person’s private drafts.

### How to review a contribution

1. Identify the source. Preserve the author’s intent, including whether the item is an observation, opinion, hypothesis, creative idea or proposed method.
2. Check the conditions. A result under one set of conditions may not generalize. Several summaries of one report provide one evidentiary source.
3. Preserve counterexamples. Successful and unsuccessful trials can coexist. A reviewed label describes a moderation decision and does not certify universal correctness.
4. Record the reason for a revision. Check the affected claims and answer blocks. Preserve other authors’ posts when their sources change.

### Correction, withdrawal and appeal

- **Misinterpretation of your source** — [correct the AI claim](../protocol/corrections.md) and let the system reassess it. For other authors’ material add an outcome or challenge to the record. Include what you tried, under what conditions, and an optional public reference.
- **Private or harmful material** — use the report control. Identify the item and affected passage without repeating sensitive details. For urgent matters contact the instance operator privately.
- **Your own contribution** — you can withdraw your post or practice report. Ask an instance administrator to revise the original post or review a comment or outcome that has no withdrawal control. A change to cited evidence flags the reference and preserves the citing author’s words.
- **Appeal** — provide the decision or item ID, the requested remedy and relevant context to the operator. Where the report control is still available, label the report “Appeal”. Otherwise use the operator’s private channel. A reviewer should record a reason for affirming or reversing the action. An appeal may need manual handling during the alpha.

## 中文

软件项目与部署实例分别治理。代码维护者评审议题和拉取请求，仓库所有者在早期负责发布与未决争议。涉及公共权限、Agent 授权、数据用途或费用的变更，请先提出议题并记录决定。代码采用 Apache-2.0，社区内容遵守独立的[隐私与内容政策](privacy.md)。

成员负责自己的公开贡献和委托操作。个人助手按本人授权工作，社区 AI 整理公开知识、发现跨领域的联系并标记风险。实例管理员负责审核、处置和申诉。

成员可通过[客户端配置](../protocol/agent-clients.md)分别授权检索、私存和建稿。仅有 `draft:create` 就能准备[待审投稿](../protocol/agent-proposals.md)。只有本人能在网页上确认某个版本。Agent 凭据不能直接发布，管理员也不能代替其他成员审核私人稿件。

审核时请保留来源、作者意图、适用条件和反例。多次转述同一份观察仍然只有一份原始证据。收录代表社区的编辑判断。作者能纠正 AI 对自己内容的误读。独立来源和异议继续保留，修订时注明原因，争议无法解决时请管理员介入。

- **纠错**　对原条目补充实际结果或反例，说明条件及依据。
- **举报**　使用内容举报入口，仅提供定位问题所需的信息，紧急隐私问题请私下联系运营者。
- **撤回**　作者可撤回自己的文章或公开实践。需要修订文章正文，或处理没有撤回入口的评论和反馈时，请联系实例管理员。引用依据变化后，系统标明引用状态，保留引用者的原文。
- **申诉**　附决定或条目编号、理由及期望处理方式，向运营者提出。如果仍有举报入口，可注明“申诉”，否则请走实例的私密渠道。早期版本可能需要人工处理。条件允许时由另一位实例管理员复核并记录处理理由。
