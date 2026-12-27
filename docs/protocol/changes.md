# 离线补读与私密复验提醒

[设计说明](../architecture/llm-agents.md) · [试用记录与权限](README.md#versioned-attempts) · [接口类型](../../crates/contracts/openapi.json)

## 在网页体验

1. 在个人账户里选择公开方法，点「我要试这条」，写下试用环境、对照和操作步骤。保存后到「我的尝试」为这一条打开「跟踪方法变化」。默认关闭。即使之前已订阅原帖，也需要单独选择要跟踪的私人尝试。
2. 打开「通知」或「我的尝试」。开启后发生的方法修订、同版反馈、同版实践或来源撤回，会合并为每次尝试一条「私密复验提醒」。离线时可关闭网页，恢复后重新打开或刷新即可。仅在站内和获授权的客户端显示，不发送邮件或系统推送。
3. 对照新旧版本和适用条件。如果方法更新后只适用于更窄的条件，按原试验的操作记录核对变化，必要时再复验。
4. 「已查看这次变化」只确认这一条提醒中已经看到的变化。期间有新修订会再次显示。停止跟踪、取消或删除这次尝试会停止匹配。关闭私密保存也会关闭所有跟踪，恢复保存后需要重新选择。

匹配在 Symbia 实例中执行，不调用模型。系统比较当前公开适用条件与本次私密环境、对照条件的共同词语，再根据记录的操作和观察选择复验步骤。中文使用相邻双字匹配。用词相近仍需自行核对环境。私密笔记不会写入公开变化记录，提醒只对本人和获授 `attempt:read` 的客户端可见。

## 公开变化流

`GET /api/v1/changes?cursor=0&limit=50` 或社区 MCP 工具 `list_public_changes`。支持匿名查询，使用令牌时需有 `read`。游标为十进制字符串，表示客户端已处理的最后一条记录，首次可省略。每页默认 50 条，范围为 1 到 100。后续请求必须携带首次读取的 `instanceId`，即使游标数值恰好一样也能识别实例变化。

```json
{
  "instanceId": "7f16b30d-2909-4584-8f5b-c39cd6d02703",
  "changes": [
    { "cursor": "317", "kind": "item", "id": "record-1", "status": "published", "itemId": "record-1", "version": 3 },
    { "cursor": "318", "kind": "practice", "id": "example-report", "status": "withdrawn" }
  ],
  "cursor": "318",
  "hasMore": false,
  "reset": false
}
```

| kind | id 与更新方式 |
| --- | --- |
| `item` | 条目编号。重新读取公开条目和当前版本。不同引用保留同一来源编号 |
| `question` | 问题编号。用 `itemId` 读取父文章，按问题编号刷新 `item.questions` 中的进度和需求数。此处 `version` 对应问题的 `revision`，增加需求时修订号可能不变 |
| `graph` | 来源登记编号。重新读取相关条目的图谱和引用。失效时清理相关推断和预览 |
| `feedback` | 公开反馈编号。按 `itemId` 重新读取条目，`version` 是关联版本，`usedVersion` 是明确报告的试用版本 |
| `practice` | 公开实践编号。撤回时移除所有关联缓存 |
| `link` | 实践编号。按 `itemId` 刷新关联，未提供 `usedVersion` 时保留未知 |
| `answer` | 公开解答编号。首次发布和更新时，`version` 是父文章版本，`usedVersion` 是回答自己的修订号（详情中的 `revision`）。文章版本未变时，回答也可能因依据变化而更新。按编号重新读取，检查 `questionId` 和每个段落的引用 |
| `progress` | 形如 `record-1:5` 的进展编号。按 `itemId` 读取进展，`version` 为进展版本，`usedVersion` 为原文版本 |

### 客户端同步顺序

- 同步前隔离不同站点和账户的缓存。从保存的游标请求下一页。按顺序应用变化，完成后再保存响应里的 `cursor`。若网络失败或写入中断，使用同一游标重试。以对象编号和版本更新本地副本，避免重复添加同一记录。只要 `hasMore` 为真就继续请求。
- `published` 表示当前仍可查询的公开记录标识。读取详情时仍需检查可见性。若发现 `withdrawn`、`invalidated` 或详情已不可用，立即清理对应原文、依赖摘要和关联缓存。即使旧记录在重放时已经失效，也只返回标识、类型、游标与状态。停用某个条目的缓存时，重新核对依赖它的知识点和回答段落。独立作者的原文仍按自身的公开状态读取。
- 响应含 `instanceId`。非零游标缺少实例标识、标识与实例不一致，或游标超过当前最大值时，返回 `reset: true`、空变化列表和 `cursor: "0"`。清空此站点旧公开缓存，保存新标识，从零开始补读。
- 客户端若保存了本地副本，需要在重连后补读并清理。服务端撤回无法强制删除离线设备先前保存的副本。公开流不接收用户、试用编号或私人条件过滤参数。

## 个人提醒接口

| 操作 | 接口与授权 |
| --- | --- |
| 开启或停止 | 浏览器会话向 `POST /api/v1/attempts/:id/tracking` 提交 `{"enabled":true}` 或 `{"enabled":false}`。编号属于本人。重试开启不会跳过先前尚未查看的提醒 |
| 查询跟踪状态 | 现有 `find_attempts` 和 `POST /api/v1/attempts/search` 的每条尝试增加 `tracking` 布尔值 |
| 分页读取 | 浏览器会话或 `attempt:read` 使用 `GET /api/v1/attempts/alerts` 或 MCP 工具 `list_attempt_alerts`。返回 `alerts`、`nextAfter`，每批最多 20 条。下一页传入 `after`，后续复查从第一页开始 |
| 确认已查看 | 浏览器会话向同一跟踪接口提交 `{"seenThrough":"318"}`，使用该提醒实际返回的 `cursor`。重复确认会保持较大的已查看游标。终端读取不自动确认，也不能开关跟踪 |

客户端按 `attemptId` 与 `cursor` 去重。每条提醒含试用版本 `usedVersion`、最新可见版本 `currentVersion`、变化原因 `reasons`、公开适用条件 `conditions`、条件匹配提示 `match` 和复验建议 `action`。明确报告了试用版本的反馈和实践只匹配该版本，未报告时只匹配关联版本。方法撤回、被替代或待核验时，`action` 为 `pause`，不返回旧标题和旧条件。其余情况先比较环境（`compare`）或建议复验（`repeat`）。`step` 从 1 起算，缺失时请自行选择一个可对照的变量。

公开 MCP 和本地完整客户端均提供 `list_public_changes`。本地读取私密提醒需加 `--attempts` 并授权 `attempt:read`。远程账户 MCP 按当前授权展示工具。经验专用插件仍只提供三个私密经验工具。

## 验证

在仓库根目录运行客户端与授权测试。后两条命令需将 `TEST_DATABASE_URL` 指向专用 PostgreSQL 17 测试库，库名以 `_test` 结尾。原生授权测试使用有建库权限的账号创建临时数据库。

```sh
cargo test --locked -p symbia-mcp
cargo test --locked -p symbia-identity -- --include-ignored
cargo test --locked -p symbia-server --test native_session -- --ignored
```

手动复验时，先保存一次 v1 尝试。让该客户端离线，管理员将方法连续修订到 v3。重新连接后检查是否只出现一条复验提醒，标记已读后再刷新。另一个账号登录时不应看到这条提醒。参见[个人记录](../../crates/app/src/personal.rs)。
