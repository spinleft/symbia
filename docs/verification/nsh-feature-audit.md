# Symbia 迁移到 NSH 后的功能核查

核查对象为基于 `684bc22` 的首版 [NSH 客户端](../../apps/symbia/App.tsx)、Rust 服务和本地 PostgreSQL 联调库。以下统计是合并前的快照。个人数据使用测试账号 alice，不能推断其他账号或生产站的状态。

**当前状态**　NSH-01 至 NSH-10 已通过本机回归。原生登录使用非演示服务和合成 GitHub 身份，讨论总结和个人知识使用隔离数据库、演示模型或本机模拟响应。离开编辑器与草稿箱使用打包版 Chromium 和 NSH 模拟平台。目标 HTTPS 站点、真实 GitHub 账号、实体手机和真实模型归纳质量仍需发布前验收。下方第 1 至 6 节保留合并前的核查快照，最新进度以待办与验收记录为准。

### 富文本编辑器迁移后的验收范围

下文原生登录、草稿和写作助手的实测记录保留当时的实现与结果。当前发布页已改为三端共用的 [NSH RichEditor](../architecture/nsh.md#富文本编辑)，旧版内嵌网页的实测结果不能证明新组件在同一平台上的行为。

- [文档转换测试](../../apps/symbia/composer/document.test.ts)覆盖插图位置、独立封面、旧草稿、引用版本和撤销重做。[工作副本](../../crates/server/tests/home_composer.rs)、[原生登录](../../crates/server/tests/native_login.rs)及[生产配置](../../crates/server/tests/http.rs)使用隔离 PostgreSQL 验证。原生登录准备页改为 `/native/ready`。
- 发布前在 Windows 和 Android 实际宿主核对中文输入法、图片选择、返回与退出、存储限制和中断恢复。网页按[浏览器检查流程](../../tools/browser/README.md)验收。

## 待办与验收记录

本版先合并开发进度，保留下列已知问题。P0 影响主要操作或数据可信度，P1 影响功能完整性及跨端一致性，P2 为后续体验与功能补齐。勾选时请在条目后补充修复提交、平台和验证结果。另见[站点升级说明](../deployment/tencent.md)。

- [x] NSH-01 · P0 · 正式原生登录。Windows 原生宿主与 Android 15 模拟器通过登录、重启恢复、退出、换号和编辑器身份检查。见[服务端回归](../../crates/server/tests/native_login.rs)与[发布前验收](../deployment/rust.md#原生登录验收)。
- [x] NSH-02 · P0 · 私有图片。Chromium、Windows 原生宿主、Android 15 模拟器通过带图审核、取消和换号检查。[三端回归](../../tools/browser/README.md#原生图片审核)
- [x] NSH-03 · P0 · Web 头像。打包版、热更新版均通过[浏览器回归](../../tools/browser/nsh-avatar.mjs)，检查了取消、裁剪、保存和刷新。
- [x] NSH-04 · P0 · 社区命题。通过[列表和详情回归](../../apps/symbia/reader/reader.test.tsx)与[数据库分页及来源检查](../../crates/server/tests/home_claims.rs)。保留原始依据。
- [x] NSH-05 · P1 · AI 讨论总结。公开评论或回复变化后自动重算，按要点跳回原文核对。见[讨论总结复验](#2026-12-27-讨论总结复验)。
- [x] NSH-06 · P1 · 个人知识与模型。按调用记录标明模型来源，打通授权首扫、增量合并、支持和反驳依据核对及撤销。见[个人知识复验](#2026-12-27-个人知识复验)。
- [x] NSH-07 · P1 · 待确认与通知。通过[账号与版本隔离](../../crates/server/tests/home_social.rs)、[延期和角标](../../apps/symbia/space/review.test.tsx)、[通知刷新和分页](../../apps/symbia/inbox/index.test.tsx)检查。
- [x] NSH-08 · P1 · 离开编辑器与草稿箱。外层跳转、系统返回和窗口关闭等待保存确认，覆盖大图预览、上传失败恢复、手动存稿、继续编辑与删除。见[草稿保护复验](#2026-12-28-草稿保护复验)。
- [x] NSH-09 · P1 · 列表与导航。超过 150 篇时可继续浏览，恢复登录前路由，区分授权失败、限流和额度不足，支持显式无限配额。见[列表与导航复验](#2026-12-28-列表与导航复验)。
- [x] NSH-10 · P1 · 个人经验与对话。每个账号只保留一个私密经验库。打通 Agent 连续追问、临时会话、主动参考、手动与自动保存，验证隐私设置和跨窗口冲突。见[个人经验与对话复验](#2026-12-28-个人经验与对话复验)。
- [ ] NSH-11 · P2 · 补齐搜索追问和观点对照、跨帖归纳、实践和回答的撤回、模型明细、自动化草稿管理及治理入口。手写草稿箱见 NSH-08。逐项决策见第 4、5 节。
- [ ] NSH-12 · P2 · 真机与外部客户端回归。覆盖 OAuth、系统 WebView、图片选择、安装、授权、撤销及 MCP 交互。

### 2026-12-28 个人经验与对话复验

按最新需求取消多空间选择。每个账号一个私密经验库，兼容标识为 `personal`。下方首版核查记录中的多空间设计已被替代。上线前按[017 升级步骤](../deployment/tencent.md)备份并在副本验证授权影响。

| 检查 | 本机结果 |
| --- | --- |
| [迁移](../../crates/postgres/src/migration.rs)与[授权隔离](../../crates/server/tests/agents/mod.rs) | PostgreSQL 17 从 016 合并旧记录，保留原个人经验编号、关联项目和历史回执，重定向重复记录。旧权限不自动扩大，其他账号的记录和凭据独立。验证历史重试、只写凭据、读取与撤销。 |
| [连续对话](../../apps/symbia/space/conversation.test.tsx)与[请求检查](../../crates/server/tests/agent_dialog.rs) | NSH 的 Web、Windows、Android 模拟环境验证连续追问、最近 3 轮限制、切换账号与模型、离页清空和失败重试。服务端重新核对来源、隐私版本与模型连接，拒绝迟到结果，区分提取跳过、重复和保存失败。 |
| [打包版 Chromium](../../tools/browser/nsh-privacy.mjs)和[跨客户端回归](../../tools/browser/agent-roundtrip.mjs) | 在隔离演示站实际切换手动、自动私密保存和停用。默认临时会话不检索、不自动保存。单独开启摘要并验证入库，可手动记录。停用后仍可主动引用和删除旧记录。两个标签页并发设置或追问时旧版本返回 409。验证令牌写入、OAuth 授权读取、待审投稿和撤销。 |

本机 Rust 回归通过 232 项，跳过需要真实登录的 `github_live`。NSH 通过 119 项，Node 通过 66 项，发布版客户端市场打包检查通过 3 项。连续运行打包浏览器用例曾因禁用缓存触发静态资源限流。在隐私和导航用例前重启演示进程、沿用同一数据库后，整套用例通过。使用合成账号与演示模型，本轮未验证外部模型对话质量或实体设备。

### 2026-12-28 列表与导航复验

本地工作树完成，尚未提交。已有站点升级需应用[迁移 016](../../crates/postgres/migrations/016_personal_unlimited.sql)。[操作说明](../../apps/symbia/README.md#连续浏览与登录返回)和[站点配置](../deployment/README.md#controls-for-graph-maintenance-and-discussion-summaries)列出适用范围与默认行为。

| 验收环境 | 结果 |
| --- | --- |
| PostgreSQL 17 与 [首页分页](../../crates/postgres/tests/feed.rs) | 150 篇边界和 251 篇多页数据，包含微秒、同一时刻发布、旧作者、草稿和撤回记录。服务端提供精确游标，客户端按 ID 去重，并在换号或实例变化时丢弃迟到响应 |
| [打包版 Chromium](../../tools/browser/nsh-navigation.mjs) 和 [NSH 模拟宿主](../../apps/symbia/feed-pages.test.tsx) | 桌面和窄屏连续加载三页，限流后重试，打开第 201 篇并返回。热门和推荐对已加载内容排序，搜索联想可命中旧帖。Windows、Android 模拟宿主覆盖旧帖互动、换页和返回位置 |
| [授权回调](../../crates/identity/src/providers/fixture.rs) 与[导航提示](../../apps/symbia/navigation.test.tsx) | 合成 GitHub 身份覆盖拒绝授权、状态失效及重放。浏览器模拟跳转覆盖拒绝后重试、首次引导返回发布页和已注册用户返回帖子评论区。网络故障、权限不足、HTTP 429、解答未启用和配额不足分别提示。未使用外部 GitHub 账号 |
| [服务端读取限流](../../crates/server/tests/native_login.rs) | 打包资源、公开图片与普通读取分别计数。正式配置下连续读取静态资源触发 429 后，仍能正常读取会话和下一页帖子。模型配额设置不影响请求限流 |
| [公共预算](../../crates/inference/src/tests.rs)、[个人模型设置](../../apps/symbia/preferences/settings.test.tsx)与[升级检查](../../crates/postgres/src/migration.rs) | 实测管理页同时显示无限总额与有限作者日额度。Token、美元分别验证有限上限和无限配额组合、预留结算与授权变更。015 升至 016 保留已有数字、停用状态及 OAuth 空值。测试没有调用付费模型 |

### 2026-12-28 草稿保护复验

本地工作树完成，尚未提交。复用 `composer_drafts`，本项没有新增数据库迁移。以下是迁移前的实测记录。新版见[使用与恢复说明](../../apps/symbia/README.md#草稿箱与离开保护)和[本机恢复存储](../../apps/symbia/composer/storage-recovery.ts)。

| 验收环境 | 结果 |
| --- | --- |
| 打包版 Chromium、Rust 服务和隔离库 | [浏览器回归](../../tools/browser/nsh-drafts.mjs)延迟大图上传并继续输入，点外层首页会等最后一次保存。连续返回依次退出大图和正文预览。模拟 503 后停在原页，重载可恢复修改。首张图从未上传成功时也能恢复正文和图片 |
| 草稿箱与并发 | 同一浏览器回归覆盖手动转存后默认编辑器腾空、窄屏新建与重载、继续编辑、删除、另一页面更新后另存新稿。两份稿件都保留原图。另在 360 像素宽的打包版页面发布一份合成草稿，核对发布后草稿移除，再暂存并删除对该帖的修改，公开原文保持不变 |
| Windows 和 Android 的 NSH 模拟平台 | 当时的离开保护测试在编辑器无应答时分别触发关闭窗口和系统返回，编辑器仍挂载。另测重复跳转、旧回执、发送失败和组件销毁。[草稿箱测试](../../apps/symbia/space/drafts.test.tsx)包括换号、版本冲突、上限和失败重读 |
| PostgreSQL 17 隔离库 | [工作副本测试](../../crates/server/tests/home_composer.rs)覆盖本人权限、来源生命周期、带图转存、版本检查、并发上限和删除保护。列表不返回正文与图片数据 |

未在 Windows 原生宿主、Android 实机上强制结束带图编辑。发布前还需验证系统 WebView 的文件选择、后台回收和存储限制。服务端保存与本机备份同时失败时必须保留编辑器，请勿强制关闭。

### 2026-12-27 个人知识复验

本地工作树完成，尚未提交。[迁移 015](../../crates/postgres/migrations/015_knowledge_origins.sql)为新生成的公开命题和关联记录调用来源。个人整理保留每次增量加入的依据及其调用来源。旧记录缺少调用凭据时显示「模型来源未确认」。[使用说明](../protocol/experiences.md#自动整理我的知识)列出授权范围和撤销后的行为。

| 验收环境 | 结果 |
| --- | --- |
| 打包版 Chromium、Rust 演示服务和 PostgreSQL 17 隔离库 | 使用合成资料。未勾选时不能授权，授权后首扫一篇旧帖。新增一条私人经验自动触发增量，能分别核对帖子和经验原文。确认撤销后再发帖没有新任务，两份已有结果仍可核对 |
| PostgreSQL 17 升级 | [014 升至 015](../../crates/postgres/src/migration.rs)后，原授权、首扫记录、命题和引文保留。来源未确认的旧结果没有套用当前模型名称，任务队列和用量账目均无新增 |
| Rust 服务与隔离库 | [授权和队列回归](../../crates/server/tests/knowledge_auto/mod.rs)覆盖确认时数量变化、重复请求、首扫与增量、撤销重开和旧版本撤销请求。[合并回归](../../crates/server/src/home_knowledge/tests.rs)验证跨次保留依据、同文演示与真实结果分开、错误来源或引文整组隐藏 |
| 本机 HTTP 模拟模型 | [个人模型调用回归](../../crates/personal/src/knowledge/gateway.rs)使用合成的支持、反驳和错误引用响应，验证请求、解析和用量记录 |
| NSH 模拟平台 | [模型与授权](../../apps/symbia/preferences/settings.test.tsx)及[我的知识](../../apps/symbia/space/knowledge.test.tsx)覆盖模型标签、切换账号、进度、来源筛选、展开原文和版本变化。另检查个人回答与自动化草稿分别显示生成来源 |

本轮未调用外部真实模型，也未在 Windows 原生宿主或 Android 设备上实测此功能。发布前使用获得授权的独立样本，按[联调步骤](../../tools/local/README.md#核对个人知识)复核同义合并、条件差异与反驳判断。演示摘录仅验证流程。

### 2026-12-27 讨论总结复验

本地工作树完成，尚未提交。新增[独立任务与失效规则](../../crates/postgres/migrations/014_discussion.sql)和[生成、计量与发布检查](../../crates/inference/src/discussion_jobs.rs)。只要有一条来源无法核对，整份结果就不再展示。长讨论标出本次覆盖范围，未找到有信息量的内容时允许空结果。接口见[讨论总结](../protocol/knowledge-graph.md#讨论总结)。

| 验收环境 | 结果 |
| --- | --- |
| PostgreSQL 17 隔离库 | [013 升至 014](../../crates/postgres/src/migration.rs)时，同帖多条合格评论只排队一次，跳过空帖、仅系统回复及已撤回帖子。[数据库测试](../../crates/postgres/tests/discussion.rs)覆盖并发回复、同帖校验、引文错配、来源更正与撤回。旧任务编号不能覆盖新结果 |
| 本机 HTTP 模拟模型 | [任务测试](../../crates/inference/src/tests/discussion_jobs.rs)覆盖模型收到的字段、生成期间新增回复、伪造引文、空结果、用量未知、进程中断与迟到结算。新评论触发新的调用，同一笔未知用量不自动重试 |
| 打包版 Chromium、Rust 服务和隔离库 | 使用合成评论与调用记录，验证跳转评论和回复、新回复到达后撤下旧总结、重读新版，以及用量记录未确认或引文错误时整份隐藏 |
| Web、Windows 和 Android 的 NSH 模拟平台 | [阅读页回归](../../apps/symbia/reader/discussion.test.tsx)覆盖跨端交互、刷新与迟到响应、连发、保留未提交草稿和回复对象、部分覆盖、帖子换版 |

未调用真实模型。上线前按[本机联调步骤](../../tools/local/README.md#核对讨论总结)用独立样本核对分歧、条件和未解决问题是否被准确表达。迁移会为已有讨论排队，恢复后台处理前检查[用量上限](../deployment/README.md#community-worker)。

### 2026-12-27 原生登录复验

基于 `376b466` 的工作区改动，尚未提交。隔离的 PostgreSQL 17 实例应用了 [013 迁移](../../crates/postgres/migrations/013_native_sessions.sql)，使用非演示 Rust 站点、两个合成 GitHub 账号和独立 Chromium 会话。宿主测试使用本机回环 HTTP，APK 测试副本仅为本机测试开启明文访问。正式打包脚本仍强制 HTTPS。

| 范围 | 验证结果 |
| --- | --- |
| 系统浏览器 | [回调测试](../../crates/identity/src/providers/fixture.rs)模拟 GitHub 成功、取消、新用户及换号。宿主测试由独立浏览器在真实授权页输入本次登录码，使用预置的合成浏览器会话。手机宽度下另验取消、输错码、另一标签页换号及重新确认。未使用真实 GitHub 账号。 |
| Windows | NSH 原生宿主登录后关闭并重启，恢复同一用户。换号前后，主界面与编辑器分别从状态接口读到相同账号，编辑器成功读取草稿。退出再启动为游客。 |
| Android | 开发宿主立即强停曾丢失尚未写入的 Cookie。加入[主动写入](../../scripts/android-cookie-flush/CookieFlushProvider.java)后，独立 x86_64 调试签名 APK 在登录和换号后立即强停，冷启动均恢复预期账号。编辑器和主界面身份一致，退出再启动为游客。 |
| 会话边界 | 生产模式测试使用 HTTPS 站点配置和回环传输，检查 `__Host-` Cookie 属性、错误次数、重放、过期、并发轮换、封禁、会话撤销和跨账号草稿读写。未验证公网 TLS、外部应用跳转、发布签名或实体手机。 |
| 迁移 | 独立建库执行至 012，写入旧浏览器会话和待回调的 OAuth 记录。新服务自动迁移至 013 并再次启动，两次均能识别原浏览器账号，旧 OAuth 记录保留。未操作现有站点数据库。 |

### 2026-12-27 演示站本机复验

NSH-02、03、04、07 对应 `376b466` 之后的工作区改动，尚未提交。使用独立的 PostgreSQL 17 测试库和 Rust 演示服务，关闭模型工作进程。未改动原联调站和生产数据。

| 操作 | 验证结果 |
| --- | --- |
| 审核私有草稿 | [Web 回归](../../tools/browser/nsh-review.mjs)使用真实演示接口提交并编辑一份测试稿，检查插图未返回时禁止确认、两图解码后可确认、取消后未发表。换号后请求旧图返回 404，匿名返回 401。Windows 与 Android 的 [NSH 宿主](../../tools/local/nsh-review-smoke.test.tsx)还检查了取消后重开、切换至 bob 后旧稿消失。未验证实体手机或正式登录。 |
| 更换头像 | 两个 Web 构建使用同一张 `notes.webp`。取消和确认裁剪均未写入资料，点击保存后仅写入一次，刷新读到可解码的 512×512 JPEG。保留原脚本策略。 |
| 浏览社区命题 | 服务端在分页前检查来源、代次、正文引文和命题。启用本地帖子分析时，另验[当前版本的任务与用量记录](../../crates/postgres/tests/item_reading.rs)。列表和阅读页共用命题文本检查。使用合成夹具验证，未重算原联调站的历史数据。 |
| 待确认与通知 | Web 两种构建均经过延期、刷新和恢复。数据库回归覆盖自动化草稿、过期提案、账号隔离和新版本重新出现。NSH 模拟时钟验证了停留在消息页时未读数不变但最新消息变化的情况。 |

演示站原生测试副本仅调整应用标识和联调地址，以免影响已有预览。

## 1. 首版核查时实际验证的结果

| 检查 | 结果 |
| --- | --- |
| 打包 Web（4174）与热更新 Web（4175） | 同一张仓库自带的 `tools/local/seed-content/notes.webp` 都能进入裁剪。点击「使用头像」后两边均提示「无法生成头像，请换一张图片」。4175 的 `about:srcdoc` 报错，读取未定义对象的 `postMessage`。没有保存资料。 |
| 带图待确认草稿 | 同一账号、同一份第 2 版测试稿，Web 的「确认公开发布」按钮可用。Windows 和 Android 进入同一步时均禁用确认按钮，提示「图片加载失败，请重新打开并核对后再发布」。私图接口匿名请求为 401，持正确会话为 200 WebP。三端均取消审核。Android 的待确认和审核页面还会直接显示 `![](attachment:1)` 和 `[symbia-cover]: attachment:0`。 |
| 全部 17 篇帖子 | 17 篇均返回 `reading.status=done`、`reading.model=deepseek-v4.1-flash` 和摘要。15 篇共有 34 条术语。6 篇共有 10 条评论，0 篇返回 `reading.discussion`。摘要和讨论总结是两个独立功能。 |
| 社区命题 | 按 `/home/claims` 的游标读取两页并套用当前页面筛选，54 个不同 ID。26 条帖子来源有 `proposition`，其中 24 条的正文描述与命题文本不同。另 28 条缺少命题文本，分属评论 14 条、证据 10 条、公开实践 4 条。4 条实践内容都是 JSON 片段。 |
| 个人知识 | 带 `X-Symbia-Library: knowledge` 读取 `/home/insights`，有 8 篇来源帖、14 条公开命题、0 个个人整理分组。规则可用但未开启，`firstRun=true`、`historyCount=11`、`historySucceeded=0`。11 是首次授权时可处理的资料数，并非已完成数。 |
| 其他只读接口 | 首页推荐返回 2 个 ID，收集箱可取 17 篇，社区任务 2 条、待确认提案 1 条，连接 Agent 返回 12 份客户端配置。个人自动化的项目、规则、任务、草稿在该账号均为空。 |
| 自动检查 | NSH 类型检查通过，36 个 NSH 测试、59 个编辑器、授权表单和网关测试通过。三种平台配置下的 9 个只读场景通过。只读场景使用 NSH 测试运行时，不能覆盖系统 WebView、文件选择和登录回调。 |

## 2. 阻断使用及数据可信度的问题

### 正式版 Windows 和 Android 登录

[登录页](../../apps/symbia/community.tsx#L74)只给演示环境提供账号切换，GitHub 入口要求 Web 且服务端已配置。正式原生包没有可用登录方式。[旧桌面授权](../../crates/identity/src/desktop.rs#L8)只在非生产环境按开关启用。原生客户端的 Cookie 仅放在 [当前运行会话](../../apps/symbia/core.ts#L41) 中。当时的编辑器会话交接只对本机 4175 生效，开发网关将它转换为编辑器可用的 Cookie。切换到正式 HTTPS 后，这条路径不再生效。

验收时使用非演示环境，分别验证登录回调、重启后恢复、切换账号、退出、私有图片、编辑器与已登录 API 的账号一致性。不要把开发网关的临时凭据逻辑原样暴露给生产。

### 待确认与资料保存

- **Windows 和 Android 私有图片**　[草稿审核](../../apps/symbia/space/agent.tsx#L244)直接给 Image 传地址，未走 [携带会话的请求封装](../../apps/symbia/core.ts#L55)。图片失败会禁用确认。已复现用户可见故障，原生图片请求实际请求头尚未抓取。建议用当前账号的会话读取图片，并在切换账号后清理私有内容。
- **Web 头像**　[编码器](../../apps/symbia/preferences/crop.tsx#L22)依赖 WebView 内的 `window.nsh.postMessage`。4175 已证实该对象不可用。4174 另有 [脚本策略](../../crates/server/src/lib.rs#L203) 限制，不能仅据超时认定同一个根因。[保存资料请求](../../apps/symbia/preferences/profile.tsx#L43)已实现，失败发生在请求之前。建议单独实现 Web 编码回传并保留现有安全策略。
- **稍后处理与角标**　[待确认页](../../apps/symbia/space/agent.tsx#L264)会写入 `/home/review-later`，重新进入只拉提案和自动化草稿，未恢复 [服务端的 later 和 drafts](../../crates/server/src/home_social.rs#L79)。[侧栏](../../apps/symbia/space/index.tsx#L152)和[提醒](../../apps/symbia/inbox/index.tsx#L35)初始使用只计算外部提案的 [proposalCount](../../crates/app/src/account.rs#L58)。应按草稿版本排除延期项，同时计入自动化草稿，验证刷新、恢复和新版本重新出现。
- **未保存的编辑内容**　当时的编辑器返回会等待保存，页面还有卸载时尝试保存的保护。但外层导航与 Android 返回未等待编辑器确认。防抖与 keepalive 限制使快速离开、大图和失败请求存在风险。本次未制造丢稿。

### 社区命题和讨论总结

- [社区命题页](../../apps/symbia/community.tsx#L189)直接展示 `body`，[筛选](../../apps/symbia/community.tsx#L240)也不要求 `proposition`。[详情页](../../apps/symbia/reader/model.ts#L69)已按版本、原文和命题文本筛选。同一条记录在两个页面可能出现不同表述。
- [本地提取工作流](../../crates/inference/src/graph.rs#L394)只将公开帖子本身转给自部署分析模型，其他来源仍可能走演示流程。缺少命题字段并不能单独证明每条记录由哪个模型生成。建议按来源、提取版本、命题和证据的完整性决定是否公开展示，缺少命题的材料可继续保留作依据。先处理展示，再决定是否重新分析，不直接删除原始资料。
- [讨论区](../../apps/symbia/reader/discussion.tsx#L214)有条件显示「AI 讨论总结」，[详情查询](../../crates/postgres/queries/item_reading.sql)没有生成或返回该字段。需要独立的评论汇总任务、结果存储、讨论变化后的失效规则与展示。正文摘要无法替代。

## 3. 哪些仍在使用模拟数据

本机以 `--demo`、`-LiveModel` 和 `-PostAnalysis` 组合运行。站点返回 `demo=true`，测试账号 alice 同时有 `interactiveConnection`，普通连接列表里只有 `demo`。下表区分本次直接读到的结果和依据配置判断的调用路径。

| 功能 | 当前来源与边界 |
| --- | --- |
| 帖子、配图、评论、收藏、关注、经验、任务、提案 | Rust 读写 PostgreSQL。初始内容和账号由[测试数据脚本](../../tools/local/seed-content.mjs)写入，包含「本地测试助手」提案。它们能持久化，但不能视作真实用户活动或真实助手生成记录。 |
| 公开帖子后台分析 | 已读到真实模型标记与完成结果。摘要、术语和关联取决于每篇帖子可用的依据。评论、证据、实践以及其他任务不能据此推断也使用真实模型。 |
| 搜索 Agent | [检索与回答](../../crates/server/src/home_answer.rs#L116)先查数据库，当前有自部署搜索模型。有证据且配额允许时可调模型，回答包含引用。搜索框的提示及输入时联想由[客户端](../../apps/symbia/domain/search.ts)基于已加载帖子和本次浏览生成，没有全站搜索词排行榜。 |
| 我的 Agent、写作 Agent | 当前 alice 的[个人提问](../../apps/symbia/space/agent.tsx#L14)和写作助手优先使用临时交互连接。其他没有该连接的演示账号使用演示模型。本次没有发送问题或写作指令。 |
| 详情问问 AI、社区公开解答 | [详情对话框](../../apps/symbia/reader/dialogs.tsx#L63)读取普通连接。本机交互模型[明确限制请求上下文](../../crates/personal/src/ask.rs#L283)，不能直接附带帖子、任务或回答。社区公开解答走站点公共预算，在当前联调配置下是演示路径。 |
| 我的知识、每周回顾、项目自动化 | 有[规则、首次历史扫描和进度](../../crates/server/src/home_knowledge.rs#L349)、[后台队列](../../crates/server/src/home_knowledge/worker.rs)和数据库。当前个人知识规则未开启，个人自动化只有演示模型可选。[演示提供商](../../crates/personal/src/model.rs#L238)使用程序生成结果。每周回顾读取实际自动化草稿，当前为空。 |
| 设置里的模型配置 | [新增提供商与自定义地址](../../apps/symbia/preferences/models.tsx#L9)在演示站隐藏，正式站受服务端提供商、加密和自定义接入配置控制。测试账号手动调模型和授权后台自动整理是两条独立路径。 |
| 个人命题、通知提示、排序 | [我的知识](../../apps/symbia/domain/knowledge.ts#L143)合并个人分组和已有公开命题。即使从未授权个人整理，也可能看到自己的帖子或收藏产生的命题。部分系统提示由[现有账号状态](../../apps/symbia/inbox/index.tsx#L30)即时生成。客户端计算不等于伪造数据。 |

## 4. 各页面接通情况及其余遗漏

「已接」表示存在前端调用和后端处理代码。表格不代表此次在每个平台逐项提交过写操作。上一版社区网页、早期 GPUI 和后端已有但从未开放的能力分别列出。

| 页面 | 已接 | 尚缺或受限 |
| --- | --- | --- |
| [首页](../../apps/symbia/feed.tsx#L16) | 社区内容、热度和时间排序、推荐 ID、点赞、收藏 | 候选集受 [state 最近 150 篇](../../crates/postgres/src/public.rs#L58) 限制，未续取更早帖子。实测 `GET /api/v1/feed?sort=latest&limit=2` 有下一页游标。17 篇的测试库无法暴露超过 150 篇时的问题。 |
| [搜索结果](../../apps/symbia/navigation.tsx#L44) | 单次检索、AI 回答、引用跳转和关联帖子 | 旧网页的连续追问、不同观点汇总、来源作者和封面没有完整迁移。返回带内容的 `demo` 时没有明显演示标识。服务端返回的 `limited` 可识别，但直接收到 HTTP 429 等异常时统一当作离线。 |
| [社区资料与提问](../../apps/symbia/community.tsx#L118) | 公开问题、实践、命题、发布独立问题、翻页 | 命题文本和来源混用，详见第 2 节。只读部署没有完整适配，实际搜索与实践检索会发 POST，[只读服务](../../crates/server/src/api.rs#L134)不允许该类请求。 |
| [帖子详情](../../apps/symbia/reader/index.tsx) | 正文、点赞、收藏、评论和回复、分享实践结果、提问、关注问题、状态更新、历史版本、举报、关联依据 | 缺讨论总结。含链接、加粗等富文本的段落会[跳过术语识别](../../apps/symbia/reader/prose.tsx#L74)。[分析状态](../../apps/symbia/reader/insights.tsx#L17)将 `unavailable` 显示成正在分析，但不会继续轮询该状态。 |
| 发布、重编与收集箱 | 正文内图、独立封面、预览、自动保存、收集箱、写作建议和待确认稿编辑 | 见原生会话与离开编辑器风险。当时的输入上限是 144 MiB、8192×4320 像素量，单张超过 6 MiB 会压缩，[服务端](../../crates/images/src/vips.rs#L147)最长边 3840。支持选入 8K 不代表原图归档。 |
| [我的帖子、收藏](../../apps/symbia/space/posts.tsx)及[他人主页](../../apps/symbia/space/index.tsx) | 历史帖、编辑、收藏、取消收藏暂留、关注、公开观点和依据 | 他人主页少了旧网页的跨帖共同话题归纳。我的收藏延迟取消逻辑保留，本次未实际更改收藏。 |
| [我的知识、我的发现](../../apps/symbia/space/insights.tsx#L225) | 个人资料快照、证据、纠正、问题、反馈、关联推荐、实践提醒 | 个人命题来源需要更清晰地说明。未验证第一次授权后的真实模型历史整理、增量合并及冲突处理。 |
| [我的经验](../../apps/symbia/space/experiences.tsx#L280) | 私有经验增删改查、尝试记录及追踪 | [授权页](../../apps/symbia/preferences/access.tsx#L29)允许其他经验空间，当前页面只查 `personal`，外部助手写入其他空间的记录无法从这里找到。尝试选帖也限于已加载内容。 |
| [我的 Agent](../../apps/symbia/space/agent.tsx#L25) | 提问、可选参考经验、每周回顾 | 固定发送空历史。未勾选时为临时请求，勾选时使用私有资料，两种模式都会触发 [no_sharing](../../crates/personal/src/ask.rs#L169)，无法进入[自动保存摘要](../../crates/personal/src/ask.rs#L361)。需提供遵循用户隐私设置的显式模式，不能擅自改变临时对话的保存规则。 |
| [待确认](../../apps/symbia/space/agent.tsx#L260)及[消息](../../apps/symbia/inbox/index.tsx#L51) | 提案与自动化草稿、审核操作、通知已读、关注列表 | 图片、延期回读和数量见第 2 节。首屏依赖旧账号状态，[定时刷新](../../apps/symbia/App.tsx#L71)仅在首页触发，长时间停在其他页面可能漏掉新提醒。 |
| [登录与引导](../../apps/symbia/community.tsx#L74)、[设置](../../apps/symbia/preferences/index.tsx) | 演示切换、Web GitHub 入口、昵称、简介、退出、助手令牌、模型及授权、项目规则 | 原生登录和 Web 头像见第 2 节。旧网页保存登录前页面，当前 [Web 跳转](../../apps/symbia/modules/bridge.js#L4)未恢复原帖，且未见对 `authError` 的页面提示。正式 OAuth 回调未实测。 |
| [连接 Agent](../../apps/symbia/connect/service.ts#L25) | 接入目录、配置、下载、MCP 握手、版本和知识检索检查、客户端回执接口 | 目录可读不代表外部客户端已完成接入。本次未执行外部安装、令牌创建、客户端唤起或实际授权。 |
| [社区任务](../../apps/symbia/governance/tasks.tsx)与[管理](../../apps/symbia/governance/index.tsx) | 任务、认领、释放、提交、审核、举报、成员、记录及治理操作 | 任务核验仅提供手工提交。管理页帖子和命题搜索仅筛选已加载数据，不能当作全库查询。 |
| 关于与隐私 | 静态说明及跳转 | 这两页本身不要求数据库读写。 |

## 5. 早期客户端能力及尚未向普通用户开放的接口

以下差异经旧版 GPUI 的 `crates/client/src/browser/workspace.rs`、`crates/ui/src/member/form/pages/` 与当前 [API 契约](../../crates/contracts/openapi.json) 对照。是否恢复取决于产品选择。

| 类型 | 后端能力 | NSH 现状 |
| --- | --- | --- |
| 早期客户端已有 | `POST /api/v1/practices` 与 `POST /api/v1/practices/{id}/withdraw` | 可查看实践、审核助手提案、提交简要反馈，未找到手工发布完整公开实践和主动撤回的同等入口。 |
| 早期客户端已有 | `POST /api/v1/public-answers/{id}/withdraw` | 可申请公开回答，未找到撤回回答并保留问题的操作。 |
| 早期客户端已有 | `POST /api/v1/concepts/{id}/split` | 管理页有审核命题和拆分操作记录，但未找到执行概念拆分的表单。 |
| 早期客户端已有 | `GET /api/v1/model-runs`、`DELETE /api/v1/drafts/{id}` | 个人模型使用明细和逐份删除自动化草稿的独立入口未找到。管理员汇总、忽略提案与这两项操作含义不同。 |
| 后端可用，旧社区网页也未完整开放 | [任务上下文](../../crates/personal/src/ask.rs#L17)的 `taskId`、[发布字段](../../crates/app/src/community.rs#L54)的 `practiceIds`、`conditions`、`invite` | 可以按需要补充核验辅助和结构化引用，不应全部归入迁移回退。 |

已明确取消的星图首页、版块、标签、轮播和重复的旧客户端不列为待恢复功能。

## 6. 推荐验收顺序

1. **先修会阻断操作的问题。** 用正式模式的独立测试环境验证原生登录、会话恢复、退出和编辑器交接。用一份私有图文稿分别验证三端审核与切换账号。两种 Web 构建都用同一张图片测试头像生成、撤销与保存。
2. **校正知识与 AI 来源。** 统一命题和证据的展示规则，处理演示记录，验证未授权时的个人知识说明。补齐评论总结。真实个人自动化只在明确授权、账号和额度边界内验证。
3. **补齐跨页面状态。** 验证延期、角标、未保存离开、消息刷新、登录返回、经验空间与隐私模式。再补搜索追问、分页及治理入口。
4. **增加跨端回归。** 使用超过 150 篇帖子的独立测试库、跨空间经验、含图提案、延期草稿和评论变更。为真实浏览器与原生宿主增加测试，覆盖裁剪成功、私有媒体、登录回调和退出后清理。

本次只做审计。没有提交发帖、审核、个人资料、模型授权或数据修复请求，没有主动调用模型。服务自身的演示会话建立和正常后台调度仍会发生。未验证生产部署及外部客户端全链路。
