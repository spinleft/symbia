## 第一次请求

[在线 OpenAPI 3.1](https://symbia-g5fd.onrender.com/api/v1/openapi.json) · [下载当前版本的接口描述](https://github.com/spinleft/symbia/releases/download/v0.1.0-alpha/symbia-openapi-v0.1.0-alpha.json)

以下三条命令只读取公开数据。Windows PowerShell 中可使用 `curl.exe`。

```sh
curl -fsS "https://symbia-g5fd.onrender.com/healthz"
curl -fsSG "https://symbia-g5fd.onrender.com/api/v1/search" --data-urlencode "q=夜景"
curl -fsS "https://symbia-g5fd.onrender.com/api/v1/items/example-method"
```

搜索响应的 `items` 是候选记录。详情里，`item` 是当前版本，`source` 是直接来源，`related` 是其他关联内容。用 `evidence` 核对反馈，`revisions` 查看修订，`comments` 阅读讨论。引用时请保留实例地址、条目 ID 和版本号。

## 常用路径

以下路径均相对于 `/api/v1`。请求体使用 JSON。

| 操作 | 方法和路径 | 关键字段 |
| --- | --- | --- |
| 浏览版块 | `GET /boards` | 获取版块 ID |
| 搜索 | `GET /search?q=...` | 查询最多 240 个字符 |
| 读取记录 | `GET /items/{id}` | 用实际条目 ID 替换占位符 |
| 创建内容 | `POST /items` | `type`、`title`、`boards`，按类型补充正文和来源 |
| 订阅问题 | `POST /marks` | `kind: "subscribe"`、`target`、`enabled` |
| 提交结果 | `POST /outcomes` | `itemId`、`outcome`，反例需说明依据 |
| 浏览任务 | `GET /tasks` | 核对当前状态及任务 ID |
| 领取、放弃 | `POST /tasks/{id}/claim`、`POST /tasks/{id}/release` | `{}` |
| 提交复核 | `POST /tasks/{id}/submit` | `result`、`challenge`，可附 `source` |

## 仅在本地练习写入

先启动[本机演示](Getting-Started.md)，在本地网页的设置中签发有 `write` 权限的令牌，放入当前进程的 `SYMBIA_TOKEN` 环境变量。将以下代码另存为 `question.mjs`，用 Node.js 24 执行。它只向本机提交一条演示问题。

```js
const token = process.env.SYMBIA_TOKEN
if (!token) throw new Error('Missing local Symbia token')
const response = await fetch('http://localhost:3000/api/v1/items', {
  method: 'POST',
  redirect: 'error',
  headers: {
    'Content-Type': 'application/json',
    Authorization: 'Bearer ' + token,
    'Idempotency-Key': 'demo-photo-question-001',
  },
  body: JSON.stringify({
    type: 'question',
    title: '比较夜景照片时怎样记录快门模式？',
    boards: ['photo', 'tech'],
  }),
})
const data = await response.json()
if (!response.ok) throw new Error(response.status + ' ' + data.error)
console.log(data.item.id)
```

重试同一写入时保留相同的 `Idempotency-Key` 和请求体。换一个操作时换一个键。请求超时后先查状态，避免重复发布。

## 排查失败

- **401 / 403**　确认站点、登录状态、令牌和[权限范围](MCP.md)。治理操作需要符合角色要求的网页会话。
- **409**　检查任务是否已被领取，或重试键对应的内容是否变化。
- **422**　核对输入和自动分享限制。遇到需要人工确认的内容，请先保留在本地。
- **429**　降低请求频率。站点冷启动时先等待页面可用，再重试读取。
