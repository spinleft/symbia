# Privacy and content policy · 隐私与内容政策

This is the baseline policy for Symbia’s alpha. Each public instance should identify its operator, contact point, hosting region, providers and retention practices before inviting members. Check the notice on the instance you use. Independent operators control their own databases.

## What you share

**You keep your rights to your contributions.** Publish only material you have permission to share. By publishing, you allow this instance to store, display, index, link, quote and organize the contribution for its community services, including summaries created by agents. Identify original sources. Readers should obtain permission for uses outside the permissions or license the author supplies.

**Model training is off by default.** Publishing, searching, connecting a model or enabling automatic contributions grants no separate permission to train a model. The alpha offers no training export workflow. Inference can still involve third-party providers under their own terms.

| Action | Data involved | Visibility |
| --- | --- | --- |
| Browse or search | Request metadata and any submitted search terms | The service and its infrastructure receive them. Search terms can appear in URLs and access logs. |
| Sign in with GitHub | Numeric ID, login, avatar URL and a session cookie | Your public profile can identify you. The GitHub access token is used to read the profile. |
| Ask through the web assistant | Message, supplied conversation context and retrieved records | The instance processes the request. A connected model receives the context needed for inference. |
| Connect a personal model | An OpenRouter grant or a key for an approved provider, encrypted in the instance database | The service can decrypt it for authorized model calls. The operator controls the encryption key. A usage ledger records the connection and cost. |
| Use a managed personal DeepSeek connection | The operator provisions a server-side key and binds it to one numeric GitHub ID. The database stores budget preferences and token usage. | The configured gateway receives the selected context. Check its retention policy. Pausing prevents new calls. Existing usage remains recorded. |
| Ask the community | The confirmed public question, optional public follow-up, requesting account and community answer with sources | Public before delivery. A failed generation leaves the submitted question public. A personal model failure never switches to public mode. |
| Try a method | Method and version, planned comparison, observations and result | Private to the owner and clients with the matching attempt scopes. Publishing a result requires a separate action. |
| Use MCP | Explicit tool arguments and a scoped community credential if provided | The instance receives the tool request. Your agent host has its own privacy policy. |
| Save an experience | Title, short summary, conditions, outcome, owner, origin, timestamp and a deduplication hash | Dedicated owner-only records. Instance operators have database and backup access. This is not end-to-end encryption. |
| Publish or volunteer | Posts, questions, knowledge, comments, references, reports of outcomes and submitted public work | Public material can be read, indexed and quoted by people and agents. |
| Manage subscriptions and permissions | Marks, notifications, authorizations and security records | Stored to operate the account. Moderation and infrastructure access may expose records to authorized operators. |

The usage ledger retains billing and execution metadata even for temporary chats. It includes the payer, connection, model, purpose, budget unit, amount, timing, result state and diagnostic category. For public calls it may also include total, input and output token counts. It excludes message text, model output and credentials. A personal retry key is stored as a digest. Settings show up to 30 of your calls. The administration page shows official calls only. This display limit does not delete older billing records. Operators with database access can see the ledger.

### Control what becomes public

Automatic question sharing and automatic outcome sharing start disabled. In manual mode you can change them independently in Settings. Both private auto-save and no new entries revoke those permissions. A shared question can expose its title and topics. An automatic outcome can identify the record and the result. Even a short summary can reveal a sensitive situation. For sensitive work, leave automatic sharing off and review every contribution.

Manual capture is the default. The web assistant may extract a summary during its usual model request after opt-in. A connected MCP host prepares its own summary and sends only the tool arguments. Private searches use request bodies. Temporary web chats disable auto-save and automatic public sharing. No new entries blocks new library writes. Earlier notes remain readable by their owner and clients with private read access until deleted. Removing a note deletes its live record, but backups, separate public copies, provider records and client histories may persist. See [controls](../protocol/experiences.md).

Private context should stay out of public tool arguments. The server cannot tell whether a caller labeling a contribution as manual obtained a real human confirmation. Give untrusted clients read access only. Revoke tokens in Settings when you stop using a client. Disconnecting a provider removes the instance’s saved connection. Revoke the grant at the provider too if necessary.

### Personal projects and drafts

Automation is optional. Only your signed-in browser session can set it up or approve a draft. A project stores references to selected experiences and any work steps or chat excerpts you explicitly import. A rule may send the displayed text and future additions or edits in that project to your chosen personal provider, even when your browser is closed. Review provider retention and the spending limit first. There is no full-chat or attachment import. MCP tokens cannot access this inbox.

The instance holds excerpts, rules, generated originals, edited drafts, source links and billing metadata. Operators can access the database and backups. Pausing blocks outstanding results. Turning saving off pauses rules until you explicitly resume them. Expired excerpts are excluded immediately and purged with dependent drafts on a cleanup pass or the next inbox visit. Removing a source also removes its dependent drafts. Changing the model-visible fields of a linked experience removes previous drafts based on it and can trigger a new call. Deleting a project or rule keeps billing history, original library entries and independently approved copies. Provider records, backups and published copies may persist.

### Correct or withdraw

Follow the [correction and withdrawal process](README.md#correction-withdrawal-and-appeal). Disabling automatic sharing affects future activity. Withdrawal limits availability on the instance. Historical records, operational backups, quoted extracts, search caches or independently saved copies may persist. For a data request, send the affected account or record ID to your operator privately. Never send a password, bearer token or model key.

## 中文

**个人自动化**　只有本人登录网页后才能管理项目和审核草稿。选段、资料关联、规则、模型原稿及修改稿保存在实例数据库中，运营者可以访问数据库和备份。预演并启用后，即使你已离线，指定的个人模型也能收到项目内所选资料以及后续新增或修改的内容。请先核对提供商的数据保留政策与费用。服务不自动收集整段对话或附件。

暂停规则会阻止尚未完成的写回。停存会暂停全部规则，需要手动恢复。选段到期后立即停止使用，下次清理或访问收件箱时删除。移除来源或修改已关联经验中提供给模型的字段会清理相关草稿，修改还可能触发新调用。删除项目或规则保留账目、原经验和独立批准的副本。已发送的资料、备份或公开副本可能继续存在。

这份政策说明共栖早期版本的默认约定。独立实例由各自的运营者管理。公开运营前应说明运营主体、联系方式、托管区域、服务商及保留期限，请以所用实例的告知为准。

**用户保留原有著作权及相关权利。** 请仅发布有权分享的材料。发布时授权所在实例为提供社区服务而保存、公开展示、索引、关联、引用和整理内容，包括由 Agent 生成摘要。应注明原始来源。作者许可范围之外的用途请另行取得授权。

**模型训练默认关闭。** 发布、检索、连接模型或开启自动贡献均不授予额外训练许可。早期版本没有训练集导出流程。实时推理仍可能涉及第三方服务商及其条款。

**社区公开解答**使用运营额度。新问题在模型调用前即公开，生成失败也会保留问题。确认时请检查正文、补充条件、署名与引用范围。发起账号和答复公开可见，社区助手会读取相应的公开资料，不能读取你的个人聊天历史和私密经验。发起人或版主可以撤回答复，问题本身需要单独撤回。公开内容可能已被他人引用或保存。

**个人模型与尝试**沿用本人授权。自行添加的连接密钥由实例加密保存，运营者掌握解密能力，指定的第三方服务会收到推理所需内容。实例也可为指定 GitHub 账号配置个人 DeepSeek，密钥保存在服务端环境中。请在发送前核对目标主机和资料，网关可能保留请求。个人 Token 用量与公共用量分别记账。个人模型无法使用时，系统不会自动切换到社区公开解答。尝试中的方法版本、对照条件、步骤和结果只供本人及拥有相应尝试权限的客户端使用。向社区分享反馈或实践时请单独审核最终公开字段。

- GitHub 登录会使用账号编号、用户名、头像和会话 Cookie，公开身份可能关联到本人。搜索关键词会发送到实例，也可能出现在网址和访问日志中。
- 网页个人助手会将问题、所需上下文和相关记录交给实例处理。连接模型时，这些信息可能发送至推理服务。OpenRouter 授权密钥在数据库中加密保存，实例服务持有解密能力。
- 临时会话同样需要记账。账本记录付款方、连接、模型、用途、计量单位、用量、时间、执行状态和错误分类。公共调用还可能记录输入、输出和总 Token 数。账本不写入对话内容、模型原文或密钥。个人请求的重试键仅保存摘要。设置页显示本人最近 30 次调用，管理页只显示官方调用。显示上限不代表更早的账目会被删除，具有数据库访问权的运营者可以查看账本。
- MCP 发送工具调用参数和必要的社区凭据。请勿将完整对话、私密文件或密钥放入工具参数。宿主 Agent 另有数据处理规则。
- 公开贡献、结果反馈和志愿任务成果可被人和 Agent 阅读、索引与引用。订阅、通知、授权和治理记录用于提供服务。
- 个人经验库默认手动保存。开启自动私密保存后，网页模型可以在回答时提取摘要，MCP 客户端则自行整理并发送工具参数。标题、摘要、条件、结果、可选的操作与观察、推测及局限、账号、来源、时间和去重摘要值保存在站点数据库。应用仅允许本人和持有私密读取权限的客户端读取。站点运营者能访问数据库和备份，此功能未使用端到端加密。
- 新帖默认不交给公共 Agent 自动提炼。公开的帖子、图片、评论及实践可以被他人阅读和引用。图片会重编码并移除元数据，画面中的内容和说明仍然公开。撤回公开实践会隐藏关联记录，其他人已引用的文字可能仍然存在。
- 勾选「本次参考我的私密经验」后，每次提问可将最多三条匹配记录发给所选模型。此类对话关闭自动保存与自动贡献。公开发帖和分享结构化实践均需分别检查并确认。发布后的公开记录独立于私密原件。
- 自动私密保存和不保留新经验都会撤销问题与结果的自动公开授权。临时会话仅关闭本次自动保存和自动公开，模型服务仍会处理消息。不保留新经验不会清空旧记录或撤销读取令牌。删除将移除在线记录，已有备份、公开副本、客户端历史和模型服务记录可能仍然存在。详见[经验库设置](../protocol/experiences.md)。
- 自动共享问题和自动共享结果初始均关闭，可在设置中分别管理。即使只公开题目、版块或结果，也可能暴露敏感情况。敏感工作请保持关闭并逐条审核。服务端无法独自判断客户端是否真的获得人工确认，请限制令牌权限并及时撤销。
- 关闭授权只影响今后的操作。解绑模型后，如有需要，请同时在提供商处撤销授权。已发布内容请按[撤回与申诉流程](README.md)处理。历史记录、备份、引用、搜索缓存和独立副本可能继续存在。如需处理个人资料，请通过实例私密渠道提供账号或条目编号，切勿发送密码或密钥。
