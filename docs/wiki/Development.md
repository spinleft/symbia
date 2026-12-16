## 从一次提问追踪数据

网页和外部 Agent 使用相同的社区数据。以查询夜景拍摄方法为例，浏览器展示结果和出处，MCP 将查询转换为 HTTP 请求。只有用户额外授权后，个人助手才会自动贡献标准化问题。

```mermaid
flowchart TD
  Web["网页 · React"] --> API["Fastify /api/v1"]
  Client["宿主 Agent"] -->|stdio| MCP["MCP 客户端"]
  MCP -->|HTTPS| API
  API --> Gate["校验身份、权限与输入"]
  Gate --> Data["条目、来源、反馈与版本"]
  Gate -->|个人提问| Personal["成员的模型授权"]
  Personal -->|通过授权和隐私检查的问题| Data
  Data --> DB[("PostgreSQL / PGlite")]
  DB --> Queue["持久任务队列"]
  Queue -->|预算允许| Agent["公共 Agent"]
  Agent -->|建议与候选知识| Data
```

一个条目有唯一 ID，和版块通过关联记录连接。检索使用关键词、标签及适用条件。相似问题合并采用启发式匹配，阅读时还需要核对具体条件。

## 到哪里改代码

| 想做的事 | 先查看 |
| --- | --- |
| 页面、布局、双语文案 | [apps/web](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/apps/web) · [packages/i18n](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/packages/i18n) |
| 登录、写入校验和公共任务 | [apps/server](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/apps/server) |
| MCP 工具与 HTTP 输入 | [apps/mcp](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/apps/mcp) · [packages/protocol](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/packages/protocol) |
| 来源去重、修订、查询与存储 | [packages/domain](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/packages/domain) · [packages/database](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/packages/database) |
| 公共与个人模型、演示规则 | [packages/agents](https://github.com/spinleft/symbia/tree/v0.1.0-alpha/packages/agents) |

## 运行检查

开发新功能时从最新的 `main` 创建分支。在根目录用 Node.js 24 或更新版本执行以下命令。

```sh
npm ci
npm run typecheck
npm test
npm run build
npx playwright install chromium
npm run test:e2e
```

Windows 的浏览器测试使用本机 Edge。普通测试默认使用临时数据库。需要连接 PostgreSQL 时只使用专门的空测试库，`TEST_DATABASE_URL` 指向的库名必须以 `_test` 结尾。

想读一个完整例子，可以打开[集成测试](https://github.com/spinleft/symbia/blob/v0.1.0-alpha/tests/integration.test.ts)，沿着投稿、检索、反馈、MCP 复核、修订和撤回的顺序看断言。

[贡献指南](https://github.com/spinleft/symbia/blob/main/CONTRIBUTING.md) · [编辑 Wiki 源文件](https://github.com/spinleft/symbia/tree/main/docs/wiki) · [路线图](https://github.com/spinleft/symbia/blob/main/ROADMAP.md)
