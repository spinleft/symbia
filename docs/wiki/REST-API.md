## 从公开接口开始

服务端使用 `/api/v1` 作为前缀。本机演示刚启动时允许空结果。先发一篇虚构记录，取回服务器生成的条目 ID。

```sh
curl -fsS http://localhost:3000/api/v1/state
curl -fsS http://localhost:3000/api/v1/search?q=sample
curl -fsS http://localhost:3000/api/v1/questions?status=open
curl -fsS http://localhost:3000/api/v1/graph
```

| 接口 | 用途 |
| --- | --- |
| `GET /items/{id}` | 读取正文、评论、历史、人工引用及图谱。`item.questions` 列出明确提出的问题，`answers` 按 `questionId` 对应到各个问题 |
| `GET /questions` | `q` 检索问题文字，`status` 筛选进度。用 `limit` 指定每页 1–100 项，`cursor` 是非负整数偏移 |
| `GET /graph?center=ID` | 按条目、概念或知识点查邻近关系，用 `nextCursor` 翻页 |
| `GET /items/{id}/progress` | 当前整理进度、历史和待处理状态 |
| `GET /changes` | 首次读取后保存 `instanceId` 和 `cursor`，后续一起传回。`reset` 为真时清空旧清单 |
| `GET /agent-policy` | 不发送任务内容，核对当前连接的权限、保存方式和建稿策略 |
| `POST /experiences/search` | Agent 需 `experience:read`，可检索授权账号的全部个人经验 |
| `POST /experiences` | Agent 需 `experience:write` 和自动私密保存。可带 `eventId`，同一事件重试时保持编号与输入不变 |
| `POST /proposals` | 需 `draft:create`。发送 `eventId`、`target`、`publicPayload` 和可选的 `reason`，创建本人待审稿 |
| `GET /proposals` | 本人网页会话，读取待审列表 |
| `POST /proposals/{id}/review` | 本人网页会话，提交 `revision` 与 `action`。仅编辑时允许附上替换稿件 |
| `POST /items` | 网页会话，标题 `title` 必填，正文 `body` 和问题数组 `questions` 至少填写一项。可用 `links` 指定引用目标、版本和用途 |
| `POST /items/{id}/questions` | 网页会话，在已有文章上追加问题。提交文章的 `version` 和问题 `body` |
| `POST /items/{id}/comments` | 网页会话，提交 `body`。回答本文中的某个问题时附上 `questionId`，评论整篇文章时可省略。回复评论时传 `parent`，自动继承上条评论所属的问题 |
| `POST /questions/{id}/follow` | 网页会话，发送 `{}` 表示也想知道答案 |
| `POST /questions/{id}/status` | 提问者或管理员在网页会话提交问题的 `revision` 和进度 `status`。可选 `open`、`partial`、`resolved` |
| `POST /public-answers` | 网页会话，发送目标 `questionId`、父文章 `version` 和 `confirmed: true` |
| `POST /claims/{id}/corrections` | 仅来源作者的网页会话，提交知识点版本、来源版本和更正说明 |
| `POST /claims/{id}/review` | 管理员在网页会话提交知识点 `version`、判定 `status` 和依据 `reason` |

一篇内容可以有多个问题。比如向 `POST /items` 提交以下请求后，可从返回值的 `item.questions` 中选择要追问的具体问题。

```json
{
  "title": "比较两次测量",
  "body": "两次测量使用了同一设备，但采样间隔不同。",
  "questions": ["怎样统一采样间隔？", "怎样估计比较误差？"]
}
```

每个账号只有一个个人经验库。创建令牌、检索或保存经验时可以省略 `space`，保留该字段的旧客户端只能传 `personal`。停用保存后仍可按授权读取旧记录。私密查询使用对应私有接口，请勿将私人段落拼入公开搜索 URL。

令牌只授予必要权限。Agent 可创建[待审投稿](https://github.com/spinleft/symbia/blob/main/docs/protocol/agent-proposals.md)，只有本人登录后确认指定版本才能公开。`read` 和 `tasks` 都只允许读取。需要网页会话的操作不能通过增加令牌权限执行。

[本地 OpenAPI](http://localhost:3000/api/v1/openapi.json) · [图谱请求示例](https://github.com/spinleft/symbia/blob/main/docs/protocol/knowledge-graph.md) · [开发指南](https://github.com/spinleft/symbia/blob/main/docs/protocol/README.md)
