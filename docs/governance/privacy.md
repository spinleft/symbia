# Privacy and content policy · 隐私与内容政策

This is the baseline policy for Symbia’s alpha. Each public instance should identify its operator, contact point, hosting region, providers and retention practices before inviting members. Check the notice on the instance you use. Independent operators control their own databases.

## What you share

**You keep your rights to your contributions.** Publish only material you have permission to share. By publishing, you allow this instance to store, display, index, link, quote and organize the contribution for its community services, including summaries created by agents. Identify original sources. Readers should obtain permission for uses outside the permissions or license the author supplies.

**Corrections and withdrawals.** You can correct the AI’s interpretation of your own contribution. When a cited source changes, the instance flags the citation and preserves the other author’s words. Withdrawal removes the source preview. Answer blocks that lose their supporting evidence stop appearing. Separately saved copies can persist. See [source corrections](../protocol/corrections.md).

**Model training is off by default.** Publishing, searching, connecting a model or authorizing an agent to prepare a draft grants no separate permission to train a model. The alpha offers no training export workflow. Inference can still involve third-party providers under their own terms.

| Action | Data involved | Visibility |
| --- | --- | --- |
| Browse or search | Request metadata and any submitted search terms | The service and its infrastructure receive them. Search terms can appear in URLs and access logs. |
| Sign in with GitHub | Numeric ID, login, avatar URL and a session cookie | Your public profile can identify you. The GitHub access token is used to read the profile. |
| Ask through the web assistant | Message, supplied conversation context and retrieved records | The instance processes the request. A connected model receives the context needed for inference. |
| Connect a personal model | An OpenRouter grant or a key for an approved provider, encrypted in the instance database | The service can decrypt it for authorized model calls. The operator controls the encryption key. A usage ledger records the connection and cost. |
| Use a managed personal DeepSeek connection | The operator provisions a server-side key and binds it to one numeric GitHub ID. The database stores budget preferences and token usage. | The configured gateway receives the selected context. Check its retention policy. Pausing prevents new calls. Existing usage remains recorded. |
| Ask the community | The confirmed public question, optional public follow-up, requesting account and community answer with sources | The question is public before generation and stays public if generation fails. The requester or an instance administrator can withdraw the answer separately. A personal model failure never switches to public mode. |
| Try a method | Method and version, planned comparison, observations and result | Private to the owner and clients with the matching attempt scopes. Publishing a result requires a separate action. |
| Use MCP | Explicit tool arguments and a scoped community credential if provided | The instance receives the tool request. Your agent host has its own privacy policy. |
| Save an experience | Title, summary, conditions, outcome, optional steps, hypotheses and limitations, owner, space, provenance and deduplication metadata | The owner and clients authorized to read that space can see the record. Operators have database and backup access. The service does not use end-to-end encryption. |
| Prepare a contribution | Target, proposed public fields, optional private reason, connection, revision and expiry | The owner reviews the draft in Symbia. A client with `draft:create` receives a receipt and review link. It cannot read the inbox or approve drafts. |
| Publish a contribution | Public articles, questions, comments, practice reports and feedback | The instance automatically registers public contributions for the knowledge graph. It may send the text to its community model provider to extract claims, propose links, answer questions and make recommendations. |
| Manage subscriptions and permissions | Marks, notifications, authorizations and security records | Stored to operate the account. Moderation and infrastructure access may expose records to authorized operators. |

The usage ledger retains billing and execution metadata even for temporary chats. It includes the payer, connection, model, purpose, budget unit, amount, timing, result state and diagnostic category. For public calls it may also include total, input and output token counts. It excludes message text, model output and credentials. A personal retry key is stored as a digest. Settings show up to 30 of your calls. The administration page shows official calls only. This display limit does not delete older billing records. Operators with database access can see the ledger.

### Control what becomes public

Readers can view and quote published text and images. The service re-encodes images and removes metadata. Details visible in the image and its caption remain public. Personal chats, private attempts, notes and drafts stay outside the community graph. A published copy is a separate public contribution.

A client authorized for `draft:create` can send an independently written proposal to the instance. This transfers the draft to the server even if the owner later ignores it. Review the public text, attribution, target and version in the [inbox](../protocol/agent-proposals.md). Approval publishes the displayed revision. The private reason stays out of public records. A draft expires after seven days. Approval, dismissal and expiry cleanup remove the draft text. The instance retains minimal receipts, including request digests, connection information, status and any published IDs, to handle retries. Operators can access databases and backups.

Choose a space when creating a token or approving OAuth. A private experience grant is scoped to that account and space. The default is `personal`. Clients using the same space can share authorized notes. Attempt access remains account-wide. The owner sees proposals from all connections. See [client setup](../protocol/agent-clients.md).

Manual capture is the default. The web assistant may extract a summary during its usual model request after opt-in. A connected MCP host prepares its own summary and sends only the tool arguments. Private searches use request bodies. Temporary web chats disable automatic capture and private recall. No new entries blocks new library writes. Earlier notes remain readable by their owner and clients with private read access until deleted. Removing a note deletes its live record, but backups, separate public copies, provider records and client histories may persist. See [controls](../protocol/experiences.md).

Private context should stay out of public tool arguments. Only the author’s signed-in browser session can approve a draft. Granting private capture does not grant permission to submit proposals. An external host should respect a request to skip both capture and drafting. Give untrusted clients read access only. Revoke tokens in Settings when you stop using a client. Disconnecting a provider removes the instance’s saved connection. Revoke the grant at the provider too if necessary.

### Personal projects and drafts

Automation is optional. Only your signed-in browser session can set it up or approve a draft. A project stores references to selected experiences and any work steps or chat excerpts you explicitly import. A rule may send the displayed text and future additions or edits in that project to your chosen personal provider, even when your browser is closed. Review provider retention and the spending limit first. There is no full-chat or attachment import. MCP tokens cannot access this inbox.

The instance holds excerpts, rules, generated originals, edited drafts, source links and billing metadata. Operators can access the database and backups. Pausing blocks outstanding results. Turning saving off pauses rules until you explicitly resume them. Expired excerpts are excluded immediately and purged with dependent drafts on a cleanup pass or the next inbox visit. Removing a source also removes its dependent drafts. Changing the model-visible fields of a linked experience removes previous drafts based on it and can trigger a new call. Deleting a project or rule keeps billing history, original library entries and independently approved copies. Provider records, backups and published copies may persist.

### Correct or withdraw

Follow the [correction and withdrawal process](README.md#correction-withdrawal-and-appeal). Revoking a client connection blocks future requests. Dismiss any pending proposals separately. Withdrawal limits availability on the instance. Historical records, operational backups, quoted extracts, search caches or independently saved copies may persist. For a data request, send the affected account or record ID to your operator privately. Never send a password, bearer token or model key.

## 中文

**个人自动化**　只有本人登录网页后才能管理项目和审核草稿。选段、资料关联、规则、模型原稿及修改稿保存在实例数据库中，运营者可以访问数据库和备份。预演并启用后，即使你已离线，指定的个人模型也能收到项目内所选资料以及后续新增或修改的内容。请先核对提供商的数据保留政策与费用。服务不自动收集整段对话或附件。

暂停规则会阻止尚未完成的写回。停存会暂停全部规则，需要手动恢复。选段到期后立即停止使用，下次清理或访问收件箱时删除。移除来源或修改已关联经验中提供给模型的字段会清理相关草稿，修改还可能触发新调用。删除项目或规则保留账目、原经验和独立批准的副本。已发送的资料、备份或公开副本可能继续存在。

这份政策说明共栖早期版本的默认约定。独立实例由各自的运营者管理。公开运营前应说明运营主体、联系方式、托管区域、服务商及保留期限，请以所用实例的告知为准。

**用户保留原有著作权及相关权利。** 请仅发布有权分享的材料。发布时授权所在实例为提供社区服务而保存、公开展示、索引、关联、引用和整理内容，包括由 Agent 生成摘要。应注明原始来源。作者许可范围之外的用途请另行取得授权。

**更正和撤回。** 作者可以纠正 AI 对本人内容的理解。引用的来源发生变化时，系统会标明引用状态，保留其他作者的原文。撤回来源后，系统停止展示对应预览及失去依据的回答段落。他人另存的副本可能继续存在。参见[来源更正说明](../protocol/corrections.md)。

**模型训练默认关闭。** 发布、检索、连接模型或授权准备投稿均不授予额外训练许可。早期版本没有训练集导出流程。实时推理仍可能涉及第三方服务商及其条款。

**社区公开解答**使用运营额度。新问题在模型调用前即公开，生成失败也会保留问题。确认时请检查正文、补充条件、署名与引用范围。发起账号和答复公开可见，社区助手会读取相应的公开资料，不能读取你的个人聊天历史和私密经验。发起人或实例管理员可以撤回答复，问题本身需要单独撤回。公开内容可能已被他人引用或保存。

**个人模型与尝试**沿用本人授权。自行添加的连接密钥由实例加密保存，运营者掌握解密能力，指定的第三方服务会收到推理所需内容。实例也可为指定 GitHub 账号配置个人 DeepSeek，密钥保存在服务端环境中。请在发送前核对目标主机和资料，网关可能保留请求。个人 Token 用量与公共用量分别记账。个人模型无法使用时，系统不会自动切换到社区公开解答。尝试中的方法版本、对照条件、步骤和结果只供本人及拥有相应尝试权限的客户端使用。向社区分享反馈或实践时请单独审核最终公开字段。

- GitHub 登录会使用账号编号、用户名、头像和会话 Cookie，公开身份可能关联到本人。搜索关键词会发送到实例，也可能出现在网址和访问日志中。
- 网页个人助手会将问题、所需上下文和相关记录交给实例处理。连接模型时，这些信息可能发送至推理服务。OpenRouter 授权密钥在数据库中加密保存，实例服务持有解密能力。
- 临时会话同样需要记账。账本记录付款方、连接、模型、用途、计量单位、用量、时间、执行状态和错误分类。公共调用还可能记录输入、输出和总 Token 数。账本不写入对话内容、模型原文或密钥。个人请求的重试键仅保存摘要。设置页显示本人最近 30 次调用，管理页只显示官方调用。显示上限不代表更早的账目会被删除，具有数据库访问权的运营者可以查看账本。
- MCP 发送工具调用参数和必要的社区凭据。请按[客户端指南](../protocol/agent-clients.md)为每个客户端授予必要的权限。请勿将完整对话、私密文件或密钥放入工具参数。宿主 Agent 另有数据处理规则。
- 原文、问题、评论、实践报告和反馈一经公开，就会自动登记到社区知识图谱。实例可将公开文字发送给社区模型服务，提取知识点、提出关联并用于问答和推荐。个人对话、私密笔记、尝试记录及草稿留在个人空间，公开发布的副本单独处理。订阅、通知、授权和治理记录用于提供服务。
- 个人经验库默认手动保存。开启自动私密保存后，网页模型可以在回答时提取摘要，MCP 客户端则自行整理并发送工具参数。标题、摘要、条件、结果、可选的操作与观察、推测及局限、账号、来源、时间和去重摘要值保存在站点数据库。应用允许本人和持有对应空间读取权限的客户端访问。创建令牌或完成 OAuth 授权时指定 `space`，默认为 `personal`。同一账号下访问相同空间的受信任客户端可共享经验。空间只隔离经验库，个人尝试按账号和尝试权限访问。站点运营者能访问数据库和备份，此功能未使用端到端加密。
- 其他人可以阅读和引用公开的文字和图片。系统会重新编码图片并移除元数据，画面中的内容和图片说明仍然公开。
- 勾选「本次参考我的私密经验」后，每次提问可将最多三条匹配记录发给所选模型。此类对话关闭自动保存。公开发帖和分享结构化实践均需分别检查并确认。发布后的公开记录独立于私密原件。
- 网页临时会话关闭私密经验检索和自动保存，模型服务仍会处理消息。停用新经验保存不会清空旧记录、撤销读取令牌或关闭独立的投稿权限。删除将移除在线记录，已有备份、公开副本、客户端历史和模型服务记录可能仍然存在。详见[经验库设置](../protocol/experiences.md)。
- 可单独授权 `draft:create`，让第三方 Agent 准备[待审投稿](../protocol/agent-proposals.md)。建稿会把脱敏稿件和可选的核对理由发给实例。只有本人能登录网页核对、编辑、忽略或按版本确认公开。私人核对理由不会发布。Agent 无需读取个人库就能建稿，也不能用 Agent 凭据直接公开内容。
- 草稿七天后到期。批准、忽略或过期清理会移除稿件和理由。为避免重复投稿，站点保留连接、事件摘要、状态和发布结果编号等回执。撤销授权后已有稿件仍可由本人单独忽略。要求当前会话不留存时，请宿主同时跳过保存与建稿。
- 关闭授权只影响今后的操作。解绑模型后，如有需要，请同时在提供商处撤销授权。已发布内容请按[撤回与申诉流程](README.md)处理。历史记录、备份、引用、搜索缓存和独立副本可能继续存在。如需处理个人资料，请通过实例私密渠道提供账号或条目编号，切勿发送密码或密钥。
