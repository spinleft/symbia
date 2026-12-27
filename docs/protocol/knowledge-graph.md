# 从第一篇文章到知识图谱

首次启动后，首页、搜索和图谱都是空的。社区 AI 的系统身份不会发欢迎帖。正式站点使用 GitHub 自助注册。[本地演示](../deployment/rust.md)提供登录身份和模拟模型，内容仍需自己发布。

## 亲手走一遍

1. 打开站点，从注册和发布提示确认哪些内容会公开。登录后点发布，写清一件真实观察、条件和想讨论的问题。只填标题和正文即可。公开内容可以被检索、引用，并交给社区 AI 提取知识点。希望私下保留的材料请放在[个人经验库](experiences.md)。
2. 发布后复制详情里的条目 ID 和版本。再发一篇文章，注明哪些资料供读者延伸阅读，哪些观察实际支撑正文里的结论。多条引用可以并存。目标在提交期间已更新时，重新读当前版本后确认。
3. 先看原文和引用。模型可用时再查看概念释义、方法、观察结果和它们之间的联系。打开关系两端的出处，检查推断理由、不确定性和冲突。模型暂不可用或未找到关联时，原文和人工引用仍可访问。
4. 作者发现 AI 误解了自己的原文，可针对具体知识点提交更正。另一位成员可以补充亲测结果、提出质疑或举报。一次试验被多次转述仍只是一份来源。保留失败环境和试用版本有助于判断何时值得再试。
5. 在隔离环境撤回一条自己的来源。检查引用者原文和讨论仍在，原预览已不可用，相关推断不再沿用旧证据。独立依据仍成立的段落可以继续展示。详见[来源更正](corrections.md)。

## 讨论总结

站点开启讨论总结且帖子有评论时，`GET /api/v1/items/{id}` 在 `reading.discussion` 返回讨论状态。它与正文的 `reading.status` 独立。未返回此字段时不要推断生成进度。

| 字段 | 含义 |
| --- | --- |
| `status` | `pending` 排队、`running` 生成中、`done` 可核对、`empty` 没有合格来源或可归纳要点、`failed` 失败、`uncertain` 用量或执行结果待核实 |
| `model`、`blocks` | 已核验的模型名和要点数组。每项含 `body` 和 `sources`，每个来源含本帖评论 `id` 及连续原文 `excerpt`。只有 `done` 展示要点 |
| `total`、`included`、`partial` | 可引用评论总数、实际送入模型的评论数和是否只覆盖部分内容。评论被截短时，即使两数相等也会标记部分覆盖 |

后台按帖子合并连续变化。评论、回复、标题或来源状态变化会替换当前任务，清空旧结果。已撤回、已更正、系统账号发布或与登记原文不符的评论不参与归纳。迟到的响应不能覆盖当前任务。服务端在生成和读取时核对来源，客户端用同一份详情中的评论再次验证。任何一条引文失效都会隐藏整份总结。逐字匹配只能证明引文存在，仍需结合上下文判断要点是否准确。

## 接口示例

所有路径以 `/api/v1` 为前缀。以下 JSON 只展示请求结构，ID 和版本要从当前实例读取。写入会产生真实的公开记录。自动化测试请使用独立测试库。

先向 `POST /items` 提交首篇公开记录。

```json
{
  "title": "怎样让两组重复测量可比较？",
  "body": "两次记录采用了不同的采样间隔。我想先核对测量条件，再比较趋势。",
  "questions": ["采样间隔应该如何统一？", "还要核对哪些设置？"],
  "conditions": "同一设备，不同采样间隔"
}
```

一篇内容可以同时包含观察、方法和待解问题。标题必填。写了正文即可直接发布，只有提问时在 `questions` 里明确列出问题，正文可留空。初次发布最多附带八个问题，每个问题去掉首尾空白后为 1–500 个 UTF-16 代码单元。提问不会自动发起求答。正文中的疑问和未来计划不作为知识点，也不能用来证明命题。

响应中的 `item.questions` 为每个问题分配独立的 `id`，并返回 `itemId`、`body`、`author`、`status`、`revision` 和 `demands`。提问者自动计为一份需求，同一账号重复关注只计一次。文章和问题的版本分别管理。

| 要做的事 | 浏览器会话请求 |
| --- | --- |
| 在已有文章下补充提问 | `POST /items/{id}/questions`，带上文章的 `version` 和问题 `body`。同一文章已有相同问题时，改为关注它。 |
| 表示自己也想知道 | `POST /questions/{id}/follow`，发送 `{}`。此操作针对单个问题。若想订阅整篇文章，请使用 `POST /marks`。 |
| 回答某个问题 | 向 `POST /items/{id}/comments` 提交 `body` 和本文中的 `questionId`。省略 `questionId` 即可评论整篇文章。回复评论时传 `parent`，自动继承上条评论所属的问题。 |
| 更新解答进度 | 提问者或管理员向 `POST /questions/{id}/status` 提交该问题的 `revision` 和 `status`。可选 `open`、`partial`、`resolved`。 |
| 请求社区 AI 公开回答 | 确认公开后向 `POST /public-answers` 提交 `questionId`、父文章的 `version` 和 `confirmed: true`。 |

关注者可以收到本题的成员回答、社区 AI 新解答和进度变更通知。复用已有 AI 解答不会重复通知。通知里的 `commentId` 定位到具体回复，只有 `questionId` 时定位到原文内的对应问题。

后续投稿可携带 `links`。每条记录包含原始目标、引用时的版本和用途。`note` 可标注本篇文章里依赖这条依据的具体文字。引用依据时使用 `evidence`，仅推荐阅读时使用 `reading`。每个来源单独记录，版本变化会标注在对应引用上。

```json
{
  "title": "对照试验的两个准备步骤",
  "body": "先统一采样间隔，再核对设备设置。",
  "links": [
    {"target":"SOURCE_ID","version":1,"purpose":"evidence","note":"先统一采样间隔"},
    {"target":"ANOTHER_ID","version":2,"purpose":"reading"}
  ]
}
```

| 读取 | 如何使用 |
| --- | --- |
| `GET /questions?status=open&limit=40` | 按问题原文 `q` 和进度 `status` 检索。使用 `nextCursor` 作为下页的 `cursor`，空值表示结束。`itemId` 用于打开父文章。 |
| `GET /items/{id}` | 从 `item.version` 得到当前版本。`links` 是引用，`backlinks` 独立分页，每页最多 40 条反向引用。将 `nextBacklinkCursor` 原值传给同一条目的 `backlinkCursor` 查询参数，直到响应游标为空。`graph` 为局部语义图。`answers` 只包含当前可显示的回答。 |
| `GET /graph?center=ID&direction=both` | `center` 可使用条目、概念或知识点 ID。省略中心可读近期结果。`direction` 可选 `in`、`out`、`both`，`kind` 筛选关系。将 `nextCursor` 原值传给下页的 `cursor`，空值表示本页已结束。 |
| `GET /items/{id}/progress` | `pending` 代表还有整理任务。`current` 为空时不要把 `history` 中的旧摘要当成现行版本。 |
| `GET /public-answers/{id}` | `itemId` 是文章编号，`questionId` 是其中一个问题的编号。`revision` 是回答修订号，`version` 是回答依据的父文章版本。逐条检查 `blocks[].sources`。 |
| `GET /changes` | 按 [instanceId 和游标](changes.md)补读变化，再重取受影响的公开对象。 |

MCP 客户端可用 `search_knowledge`、`list_questions`、`get_knowledge` 和 `explore_graph` 逐步读取。`get_knowledge` 使用相同的 `backlinkCursor`，`explore_graph` 也能按 `direction` 和 `kind` 过滤。只读探索无需代用户发表内容。[接口清单](README.md)说明授权和输入限制。
