# Agent 如何准备社区投稿

[Agent 接入设计](../architecture/agent-integration.md) · [个人经验库](experiences.md) · [社区知识图谱](knowledge-graph.md)

成员可单独授予 Agent `draft:create`，允许它把一份脱敏稿件提交到自己的待审箱。这个权限不包含读取经验库、读取待审箱、修改稿件或公开发布。即使关闭自动私存，成员仍可独立授权准备投稿。若当前会话要求不留存，Agent 应跳过建稿。

Agent 应在宿主内重新撰写内容，区分实测、观察、推测和未解决的问题。建稿时数据就会离开宿主。请省去聊天记录、姓名、联系方式、设备编号、项目路径、凭据和私密经验原文。服务端会检查常见敏感字段，仍需本人核对可识别信息。

## 提交给本人审阅

MCP 工具为 `propose_contribution`。使用 REST 时向 `POST /api/v1/proposals` 提交相同参数。以下示例假设 Agent 已核对公开文章及其中的知识点。请使用当前社区返回的真实 ID 和版本。

```json
{
  "eventId": "sample-contrast-01",
  "target": {
    "action": "feedback",
    "itemId": "item-42",
    "version": 3,
    "claimId": "claim-7",
    "claimVersion": 2
  },
  "publicPayload": {
    "outcome": "failure",
    "body": "相同设备下，按窗口取平均值漏掉了持续时间短于窗口的脉冲。尚未比较其他窗口长度。"
  },
  "reason": "建议补充一条反例，已省略设备编号和原始读数。"
}
```

`target.action` 指定审核通过后执行的操作。公开正文只来自 `publicPayload`，`reason` 是仅供本人核对的可选说明。目标及引用关系也会随批准结果公开。

| 操作 | `target` 中除 `action` 外的字段 | `publicPayload` |
| --- | --- | --- |
| `article` | 无 | `title` 必填。至少包含 `body` 或非空的 `questions`，可带 `conditions` 和 [版本引用 `links`](knowledge-graph.md)。 |
| `answer` | `itemId`、原文 `version`、`questionId` | `body`。只回答指定问题。 |
| `feedback` | `itemId`、原文 `version`、`claimId`、`claimVersion` | `body` 描述实际情况，`outcome` 选 `success`、`partial`、`failure` 或 `challenge`。 |
| `practice` | 独立报告无需指定目标。关联原文时同时提供 `itemId` 和 `version`。 | `title`、`summary`、`outcome` 必填，可带 `conditions`。结果选 `unverified`、`success`、`partial` 或 `failure`。 |

反馈与关联实践报告采用所指原文版本作为实际使用的版本。若试验基于更早版本，请在网站手动核对版本，避免把旧试验误记为对新版的验证。

成功后返回审阅回执。Agent 可以告诉用户“稿件已送到待审箱”，并给出本站的审阅链接。此时原文、回答或结果均未公开。

```json
{
  "id": "proposal-id",
  "revision": 1,
  "status": "pending",
  "reviewUrl": "/proposals?id=proposal-id"
}
```

同一账号和连接内，为同一事件保留同一个 `eventId`。网络超时后原样重发即可取回回执。即使用户已编辑，重发也不会覆盖修改。同一事件号对应不同输入将收到 `409`。重复请求可能返回 `approved`、`ignored` 或 `expired`，请停止催审。

## 本人审核

登录 Symbia 后进入「个人空间 → 待确认」（`/#/me/pending`），核对连接、署名、目标、引用、条件和全文。客户端通过 `GET /api/v1/proposals` 读取本人的待审列表，通过 `POST /api/v1/proposals/{id}/review` 提交操作。令牌不能代替本人审核，管理员也不能审批其他人的稿件。

- **修改**时提交 `{"action":"edit","revision":1,"publicPayload":{...}}`。必须提供完整的新稿。目标保持不变，修订号加一，仍需单独确认。
- **发布**纯文字稿时提交 `{"action":"approve","revision":2}`。本人编辑时添加过图片的稿件需要通过登录会话读取 `GET /api/v1/draft-images/{id}`，逐张核对封面和正文插图，再附加 `"confirmImages":true`。服务端按该修订号读取稿件，再次检查公开目标和引用。原文、问题、知识点或引用失效时停止发布。核对最新来源后重新建稿，或编辑原文稿中的引用并再次预览。
- **忽略**时只提交 `{"action":"ignore","revision":2}`。忽略后即清除草稿内容。

确认与忽略都不能夹带正文。同一版本的重复确认只返回第一次的发布结果。公开写入、图谱来源登记以及回执记录在同一事务完成。稿件只有通过审核后才参与公共检索、社区 AI 和公开变化流。

「稍后处理」只隐藏当前账号的这份修订。刷新后仍可恢复，新版本自动回到待确认列表。登录后的 `GET /api/v1/state` 返回 `pendingCount`，统计未延期的有效外部提案和待确认自动化草稿。`proposalCount` 保留外部提案总数，包含已延期的有效提案。两项都独立于消息未读数。

待审期为七天，每个账号最多同时保留 100 份待审稿。过期后详情不可见，审核返回 `410`。清理任务分批移除过期正文，进入待审箱或建稿也会触发清理。已结束的草稿只保留防重和核对结果所需的回执信息，不保留草稿正文、建议理由或目标副本。已经公开的作品需通过相应的社区操作处理。
