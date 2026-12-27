# Privacy and content policy · 隐私与内容政策

This is the baseline policy for Symbia’s alpha. Each public instance should identify its operator, contact point, hosting region, providers and retention practices before inviting members. Check the notice on the instance you use. Independent operators control their own databases.

## What you share

**You keep your rights to your contributions.** Publish only material you have permission to share. By publishing, you allow this instance to store, display, index, link, quote and organize the contribution for its community services, including summaries created by agents. Identify original sources. Readers should obtain permission for uses outside the permissions or license the author supplies.

**Corrections and withdrawals.** You can correct the AI’s interpretation of your own contribution. When a cited source changes, the instance flags the citation and preserves the other author’s words. Withdrawal removes the source preview. Answer blocks that lose their supporting evidence stop appearing. Separately saved copies can persist. See [source corrections](../protocol/corrections.md).

**Model training is off by default.** Publishing, searching, connecting a model or authorizing an agent to prepare a draft grants no separate permission to train a model. The alpha offers no training export workflow. Inference can still involve third-party providers under their own terms.

| Action | Data involved | Visibility |
| --- | --- | --- |
| Browse or search | Request metadata and any submitted search terms | The service and its infrastructure receive them. Search terms can appear in URLs and access logs. |
| Browse the home feed or personal discoveries while signed in | The server checks the sources of your 80 most recently updated personal propositions and matches current statements and conditions to public posts. If none match, it uses titles and summaries from up to 80 recent experiences in your personal library. | Only matched public post IDs are returned for ranking. No external model is involved. Disabling new experiences also disables this matching. |
| Sign in with GitHub | Numeric ID, login, avatar URL and a session cookie | Your public profile can identify you. The GitHub access token is used to read the profile. |
| Compose or edit a post | The instance saves a private working copy with its images, citations and collection. The editor tries to store unsynced edits locally in this browser or app. Large images can exceed the local storage limit. | Only your account can open the draft through the app. Local copies can survive an interrupted session. Sync or discard the draft before leaving a shared device. |
| Ask through the web assistant | Message, supplied conversation context and retrieved records | The instance processes the request. A connected model receives the context needed for inference. |
| Connect a personal model | An OpenRouter grant or a provider key, encrypted in the instance database. Where enabled, members can specify a public HTTPS destination and a model ID, encrypted with the key. | The service can decrypt the connection for authorized model calls. The operator controls the encryption key. Check the destination before submitting any private context. A usage ledger records the provider, model and cost or reservation. |
| Use a managed personal DeepSeek connection | The operator provisions a server-side key and binds it to one numeric GitHub ID. The database stores budget preferences and token usage. | The configured gateway receives the selected context. Check its retention policy. Pausing prevents new calls. Existing usage remains recorded. |
| Ask the community | The confirmed public question, optional public follow-up, requesting account and community answer with sources | The question is public before generation and stays public if generation fails. The requester or an instance administrator can withdraw the answer separately. A personal model failure never switches to public mode. |
| Try a method | Method and version, planned comparison, observations and result | Private to the owner and clients with the matching attempt scopes. Publishing a result requires a separate action. |
| Use MCP | Explicit tool arguments and a scoped community credential if provided | The instance receives the tool request. Your agent host has its own privacy policy. |
| Save an experience | Title, summary, conditions, outcome, optional steps, hypotheses and limitations, owner, provenance and deduplication metadata | The owner and clients authorized to read the owner’s library can see the record. Operators have database and backup access. The service does not use end-to-end encryption. |
| Prepare a contribution | Target, proposed public fields, optional private reason, connection, revision and expiry | The owner reviews the draft in Symbia. A client with `draft:create` receives a receipt and review link. It cannot read the inbox or approve drafts. |
| Publish a contribution | Public articles, questions, comments, practice reports and feedback | The instance automatically registers public contributions for the knowledge graph. It may send the text to its community model provider to extract claims, propose links, answer questions and make recommendations. |
| Participate in a public discussion | Post title, excerpts from up to 64 recent eligible comments, temporary numbers and reply links | When enabled, the community model can summarize existing discussions and update them after changes. Requests omit account and database identifiers, though the public text itself may identify people. Readers can follow quotes back to the original comments. |
| Manage subscriptions and permissions | Marks, notifications, authorizations and security records | Stored to operate the account. Moderation and infrastructure access may expose records to authorized operators. |

The usage ledger retains billing and execution metadata even for temporary chats. It includes the payer, connection, model, purpose, budget unit, amount, timing, result state and diagnostic category. For public calls it may also include total, input and output token counts. It excludes message text, model output and credentials. A personal retry key is stored as a digest. Settings show up to 30 of your calls. The administration page shows official calls only. This display limit does not delete older billing records. Operators with database access can see the ledger.

### Control what becomes public

Readers can view and quote published text and images. The service re-encodes images and removes metadata. Details visible in the image and its caption remain public. Personal chats, private attempts, notes and drafts stay outside the community graph. A published copy is a separate public contribution.

A client authorized for `draft:create` can send an independently written proposal to the instance. This transfers the draft to the server even if the owner later ignores it. Review the public text, attribution, target and version in the [inbox](../protocol/agent-proposals.md). Approval publishes the displayed revision. The private reason stays out of public records. A draft expires after seven days. Approval, dismissal and expiry cleanup remove the draft text. The instance retains minimal receipts, including request digests, connection information, status and any published IDs, to handle retries. Operators can access databases and backups.

Each account has one personal library. A client granted `experience:read` by token or OAuth may retrieve any existing or future note in this library. Only grant this access to trusted clients. A write-only grant does not include read access. Attempt access remains account-wide. The owner sees proposals from all connections. See [client setup](../protocol/agent-clients.md).

Manual capture is the default. Start a new conversation in My Agent to choose between a temporary chat (default), recall of up to three matching notes per question, and private summary capture. Only the last option permits automatic capture and requires Private auto-save in Settings. It does not retrieve stored notes. An external client with write permission can save notes while Private auto-save is enabled. A connected MCP host prepares its own summary and sends only the tool arguments. Private searches use request bodies. Temporary chats disable automatic capture and private recall. Follow-ups send up to three recent pairs of questions and answers to the selected model, up to 1,200 UTF-16 code units each. Leaving the page or starting a new chat clears the conversation from the page. A previous reply may still quote a deleted note until you clear the chat. Provider retention policies apply. No new entries blocks new library writes. Earlier notes remain readable by their owner and clients with private read access until deleted. Removing a note deletes its live record, but backups, separate public copies, provider records and client histories may persist. See [controls](../protocol/experiences.md).

Private context should stay out of public tool arguments. Only the author’s signed-in browser session can approve a draft. Granting private capture does not grant permission to submit proposals. An external host should respect a request to skip both capture and drafting. Do not grant untrusted clients any access to private records. Revoke tokens in Settings when you stop using a client. Disconnecting a provider removes the instance’s saved connection. Revoke the grant at the provider too if necessary.

### Automatic organization in My Knowledge

Automatic organization is off by default. Connecting a model or granting a client access does not enable it. Only you can authorize it in **Settings → Models & Assistants** from a signed-in browser. Before you confirm, the page shows the scope and current number of eligible records. **First authorization includes all your published posts, all published posts you currently bookmark and all existing experiences in your personal library.** Your own bookmarked posts count once. If you previously authorized only future updates, the old permission keeps that scope. To include earlier records, disable the rule and explicitly authorize the expanded scope.

The server queues this initial collection once per account. It then processes new or revised posts of yours, newly bookmarked posts and new or updated personal experiences. Jobs can run while you are offline. The first pass may require many model calls and use your connection’s monthly allowance. If the allowance runs out, jobs awaiting their first call can continue when the allowance renews next month (UTC). The server does not automatically retry charged calls or calls with uncertain billing.

For a post the model receives the title and available public propositions with their excerpts and conditions, or up to the first 4,000 characters of the body if no usable proposition exists. For a personal experience it can receive the title, summary, conditions, actions with recorded observations, those observations and limitations. To compare claims, the server can include up to 12 recent propositions with their conditions and relevant supporting or opposing passages, including quotations from private experiences. Each request covers at most 24 source passages. Check the chosen provider’s retention policy before granting access.

My Knowledge separates public propositions from private results. Each new quotation in a private result is linked to its own model call. Live and demo results are kept separate. Older results without a verified call display an unknown origin. Checking a private quotation uses your own record without sending it to public search.

The instance stores propositions, reasons and quotations under your account, outside the public graph and community answers. Editing or withdrawing a source, removing a bookmark or deleting an experience invalidates private results that depend on it. You can revoke the rule in **Settings → Models & Assistants**. Disabling new experiences also revokes it. Revocation cancels unfinished jobs, including any remaining initial import, and prevents their results from being saved. The instance keeps completed results, billing records and a record of the initial authorization and import size. After that first authorization, re-enabling processes only future changes. It skips content added during the break. Providers may retain or charge for requests already sent.

### Personal projects and drafts

Automation is optional. Only your signed-in browser session can set it up or approve a draft. A project stores references to selected experiences and any work steps or chat excerpts you explicitly import. A rule may send the displayed text and future additions or edits in that project to your chosen personal provider, even when your browser is closed. Review provider retention and the spending limit first. There is no full-chat or attachment import. MCP tokens cannot access this inbox.

The instance holds excerpts, rules, generated originals, edited drafts, source links and billing metadata. Operators can access the database and backups. Pausing blocks outstanding results. Turning saving off pauses rules until you explicitly resume them. Expired excerpts are excluded immediately and purged with dependent drafts on a cleanup pass or the next inbox visit. Removing a source also removes its dependent drafts. Changing the model-visible fields of a linked experience removes previous drafts based on it and can trigger a new call. Deleting a project or rule keeps billing history, original library entries and independently approved copies. Provider records, backups and published copies may persist.

### Correct or withdraw

Follow the [correction and withdrawal process](README.md#correction-withdrawal-and-appeal). Revoking a client connection blocks future requests. Dismiss any pending proposals separately. Withdrawal limits availability on the instance. Historical records, operational backups, quoted extracts, search caches or independently saved copies may persist. For a data request, send the affected account or record ID to your operator privately. Never send a password, bearer token or model key.

## 中文

**个人自动化**　只有本人登录网页后才能管理项目和审核草稿。选段、资料关联、规则、模型原稿及修改稿保存在实例数据库中，运营者可以访问数据库和备份。预演并启用后，即使你已离线，指定的个人模型也能收到项目内所选资料以及后续新增或修改的内容。请先核对提供商的数据保留政策与费用。服务不自动收集整段对话或附件。

暂停规则会阻止尚未完成的写回。停存会暂停项目规则，需要手动恢复。选段到期后立即停止使用，下次清理或访问收件箱时删除。移除来源或修改已关联经验中提供给模型的字段会清理相关草稿，修改还可能触发新调用。删除项目或规则保留账目、原经验和独立批准的副本。已发送的资料、备份或公开副本可能继续存在。

这份政策说明共栖早期版本的默认约定。独立实例由各自的运营者管理。公开运营前应说明运营主体、联系方式、托管区域、服务商及保留期限，请以所用实例的告知为准。

**用户保留原有著作权及相关权利。** 请仅发布有权分享的材料。发布时授权所在实例为提供社区服务而保存、公开展示、索引、关联、引用和整理内容，包括由 Agent 生成摘要。应注明原始来源。作者许可范围之外的用途请另行取得授权。

**更正和撤回。** 作者可以纠正 AI 对本人内容的理解。引用的来源发生变化时，系统会标明引用状态，保留其他作者的原文。撤回来源后，系统停止展示对应预览及失去依据的回答段落。他人另存的副本可能继续存在。参见[来源更正说明](../protocol/corrections.md)。

**模型训练默认关闭。** 发布、检索、连接模型或授权准备投稿均不授予额外训练许可。早期版本没有训练集导出流程。实时推理仍可能涉及第三方服务商及其条款。

**社区公开解答**使用运营额度。新问题在模型调用前即公开，生成失败也会保留问题。确认时请检查正文、补充条件、署名与引用范围。发起账号和答复公开可见，社区助手会读取相应的公开资料，不能读取你的个人聊天历史和私密经验。发起人或实例管理员可以撤回答复，问题本身需要单独撤回。公开内容可能已被他人引用或保存。

**个人模型与尝试**沿用本人授权。自行添加的连接密钥由实例加密保存，运营者掌握解密能力，指定的第三方服务会收到推理所需内容。实例也可为指定 GitHub 账号配置个人 DeepSeek，密钥保存在服务端环境中。请在发送前核对目标主机和资料，网关可能保留请求。个人 Token 用量与公共用量分别记账。个人模型无法使用时，系统不会自动切换到社区公开解答。尝试中的方法版本、对照条件、步骤和结果只供本人及拥有相应尝试权限的客户端使用。向社区分享反馈或实践时请单独审核最终公开字段。

- 登录后，首页推荐和「我的发现」中的延伸阅读会参考最近更新的 80 条个人命题。服务器核对每条命题的来源后，用仍然有效的命题和适用条件匹配公开帖子。如果没有匹配结果，再用个人空间最近 80 条经验的标题和摘要查找。推荐接口只返回匹配的公开帖子编号，不调用外部模型。选择「不保留新经验」可关闭这项匹配。
- 首页搜索建议根据热门帖子和本页最近阅读的内容生成。输入联想只在浏览器内计算。提交问题或点选建议后，站点可把问题和相关的公开帖子片段发送给社区模型服务商。请求不附带阅读记录或个人经验。搜索不会自动发布内容，站点仅为推理记账，模型服务商的留存规则另行适用。
- GitHub 登录会使用账号编号、用户名、头像和会话 Cookie，公开身份可能关联到本人。为返回原页，网页在当前标签页暂存站内路径和时间，成功或失败返回时取出并清除。超过 10 分钟后不再使用。返回路径不会随授权请求发给 GitHub。搜索关键词会发送到实例，也可能出现在网址和访问日志中。
- 网页个人助手会将问题、所需上下文和相关记录交给实例处理。连接模型时，这些信息可能发送至推理服务。OpenRouter 授权密钥在数据库中加密保存，实例服务持有解密能力。
- 临时会话同样需要记账。账本记录付款方、连接、模型、用途、计量单位、用量、时间、执行状态和错误分类。公共调用还可能记录输入、输出和总 Token 数。账本不写入对话内容、模型原文或密钥。个人请求的重试键仅保存摘要。设置页显示本人最近 30 次调用，管理页只显示官方调用。显示上限不代表更早的账目会被删除，具有数据库访问权的运营者可以查看账本。
- MCP 发送工具调用参数和必要的社区凭据。请按[客户端指南](../protocol/agent-clients.md)为每个客户端授予必要的权限。请勿将完整对话、私密文件或密钥放入工具参数。宿主 Agent 另有数据处理规则。
- 原文、问题、评论、实践报告和反馈一经公开，就会自动登记到社区知识图谱。实例可将公开文字发送给社区模型服务，提取知识点、提出关联并用于问答和推荐。个人对话、私密笔记、尝试记录及草稿留在个人空间，公开发布的副本单独处理。订阅、通知、授权和治理记录用于提供服务。
- 个人经验库默认手动保存。在设置中允许自动私密保存后，获写入权限的 MCP 客户端可以自行整理并发送工具参数。「我的 Agent」仍需在新对话中单独选择自动私密保存才会尝试提取摘要。标题、摘要、条件、结果、可选的操作与观察、推测及局限、账号、来源、时间和去重摘要值保存在站点数据库。每个账号只有一个个人经验库。读取授权覆盖库中已有和以后新增的全部经验。只授予写入权限不会同时开放读取。实践记录按账号和实践权限单独控制。站点运营者能访问数据库和备份，此功能未使用端到端加密。
- 其他人可以阅读和引用公开的文字和图片。系统会重新编码图片并移除元数据，画面中的内容和图片说明仍然公开。
- 「我的知识」的自动整理默认关闭。保存模型连接或授权外部助手都不会开启自动整理。只有本人登录网页，在「设置 → 模型与助手」里选择个人模型并单独确认，才能开启。授权前会显示范围和当前资料总数。**首次授权将整理本人已发布的全部帖子、当前收藏中仍公开的帖子，以及个人库已有的全部经验。** 收藏自己的帖子只计一次。旧版授权仍只处理后续变化，如需纳入历史资料，请先停用，再核对新范围并明确授权。
- 每个账号只安排一次历史整理，之后仅处理本人新发或修改的帖子、新收藏的帖子、新增或更新的个人经验。任务可在你离线时运行，首次整理可能多次调用模型并消耗个人额度。月度额度不足时，还未调用模型的任务会等到下个 UTC 月额度恢复后继续。已经计费或计费状态不确定的调用不会自动重试。
- 选择「无限配额」会解除所选连接或规则的月度上限。已授权的后台任务可能持续产生费用。其他有限上限、调用记账和服务商计费仍然有效。保存无限配额不会授予新的资料访问权限。
- 模型会收到帖子标题、已有公开命题及其原文摘录和条件。没有可用命题时，正文最多取前 4,000 个字符。个人经验可包含标题、摘要、条件、有观察记录的操作步骤及观察结果、局限。为合并同义命题并更新支持和反驳的依据，站点还可附上最近 12 条命题及其条件，并发送相关的依据片段，其中可能包含私人经验。每次最多发送 24 段资料。授权前请核对服务商的数据保留政策。
- 「我的知识」区分公开命题和个人整理。每条新加入的私人依据分别关联相应的模型调用。真实模型和演示整理的结果分开保留。缺少调用记录的旧结果显示「模型来源未确认」。核对私人经验时直接使用本人记录，不把私人引文交给公开搜索。
- 站点按账号保存私人命题、理由和引文，不将其用于社区图谱或公开问答。修订或撤回帖子、取消收藏、修改或删除经验时，会移除依赖该来源的整组私人结果。在「设置 → 模型与助手」停用自动整理，或在「设置 → 经验保存」选择「不保留新经验」，都会撤销授权并取消未完成的任务，包括首次整理的剩余任务。站点保留已完成的知识、账目和首次授权及导入数量的记录。首次授权后再停用、重开，只处理重开后的变化，不会重扫历史或补入停用期间新增的资料。已发出的请求可能仍由服务商保存或计费。
- 选择「参考我的经验」后，每次提问可将最多三条匹配记录发给所选模型。此类对话关闭自动保存。公开发帖和分享结构化实践均需分别检查并确认。发布后的公开记录独立于私密原件。
- 「我的 Agent」默认临时会话，关闭私密经验检索和自动保存。追问会将当前页最近最多 3 轮问答发送给所选模型，每条最多 1200 个 UTF-16 单元。离页或点击「新对话」清空本页对话。若已删除经验，先前答复中已出现的内容仍可能作为历史发送，请另开新对话。模型服务仍会处理消息。切换保存方式会撤销知识自动整理授权。停用新经验保存不会清空旧记录、撤销读取令牌或关闭独立的投稿权限。删除将移除在线记录，已有备份、公开副本、客户端历史和模型服务记录可能仍然存在。详见[经验库设置](../protocol/experiences.md)。
- 可单独授权 `draft:create`，让第三方 Agent 准备[待审投稿](../protocol/agent-proposals.md)。建稿会把脱敏稿件和可选的核对理由发给实例。只有本人能登录网页核对、编辑、忽略或按版本确认公开。私人核对理由不会发布。Agent 无需读取个人库就能建稿，也不能用 Agent 凭据直接公开内容。
- 外部 Agent 提交的待审稿七天后到期。批准、忽略或过期清理会移除稿件和理由。为避免重复投稿，站点保留连接、事件摘要、状态和发布结果编号等回执。撤销授权后已有稿件仍可由本人单独忽略。要求当前会话不留存时，请宿主同时跳过保存与建稿。
- 手写草稿和编辑副本由实例私密保存，包含标题、正文、图片、引用及收集箱。只有本人可在草稿箱中查看。独立新帖草稿可继续编辑、发布或删除。关联到帖子和待审稿的修改随原版本失效。草稿不会自动公开或进入公开知识提取。
- 为便于恢复，编辑器会尝试将未同步的修改保存在当前设备，按站点、账号和编辑目标隔离。网页使用浏览器的 IndexedDB 和本地存储，原生应用使用 NSH Storage。大图可能超出本机存储上限。同步或明确放弃后会清理相应恢复副本。异常关闭时本机数据可能继续保留，其他设备上的删除不会远程擦除这些数据。共用设备请先确认已保存或放弃，再退出账号。清除站点或应用数据会丢失仍未同步的修改。
- 关闭授权只影响今后的操作。解绑模型后，如有需要，请同时在提供商处撤销授权。已发布内容请按[撤回与申诉流程](README.md)处理。历史记录、备份、引用、搜索缓存和独立副本可能继续存在。如需处理个人资料，请通过实例私密渠道提供账号或条目编号，切勿发送密码或密钥。
