## 先确定运行方式

仅想体验请直接看[本地演示](Getting-Started.md)。开放给其他用户时，使用独立 PostgreSQL、稳定的加密密钥、HTTPS 和独立的 GitHub OAuth 应用。生产环境禁止启用演示身份。

| 方式 | 做法 |
| --- | --- |
| 自有服务器 | 执行 `npm ci --include=dev`、`npm run build`、`npm start`，通过 HTTPS 反向代理提供服务。 |
| Docker Compose | 按[配置模板](https://github.com/spinleft/symbia/blob/v0.1.0-alpha/.env.example)配置独立数据库密码及应用密钥，运行 `docker compose up --build`。 |
| Render + Neon | 在同一地区建立数据库与单个 Web 服务。用 [Render Blueprint](https://github.com/spinleft/symbia/blob/v0.1.0-alpha/render.yaml)部署。先填写数据库连接和加密密钥，取得站点域名后配置 OAuth。 |

## 初次登录前

1. 将 `DATABASE_URL` 和 `ENCRYPTION_KEY` 放入托管平台的环境变量。远程数据库连接使用 TLS。加密密钥为 32 个随机字节的 Base64 编码，独立保管，重部署时沿用。
2. `SITE_URL` 填外部 HTTPS 根地址，Render 可通过 `RENDER_EXTERNAL_URL` 提供。GitHub 应用首页填相同地址，回调路径为 `/api/v1/auth/github/callback`。
3. 配置 `GITHUB_CLIENT_ID`、`GITHUB_CLIENT_SECRET` 和 `ADMIN_GITHUB_ID`。最后一个是首位管理员的 GitHub **数字编号**，在账号首次创建时生效。
4. 部署后先访问 `/healthz` 与 `/api/v1/boards`，分别确认应用和数据库可用。用管理员与普通成员各登录一次，验证只有前者可访问管理后台。

## 公共分析与费用

不配置 `OPENROUTER_API_KEY` 时，公共模型分析暂停。开放公共模型前设置专用凭据，并在服务商侧设置独立限额。应用通过 `PUBLIC_BUDGET_USD` 设定公共月预算，试用起点为 2 美元。预算值只控制应用内公共推理，请另行监测托管和数据库用量。

每次尝试先预留预算，成功后按返回费用记账。超时的请求可能已产生费用，预留额可能继续计入当月预算。模型服务恢复或预算恢复后，应用在启动和访问时继续处理持久队列。实例休眠期间任务会等待。请在管理后台核对预算、队列、Agent 开关和审计记录。

| 角色 | 输出 |
| --- | --- |
| Curator | 带来源的候选知识 |
| Connector | 跨版块关联建议 |
| Reviewer | 开放问题、复核任务或修订建议 |
| Moderator | 待人工核查的内容举报 |

四个逻辑角色共用一次结构化分析。正式收录、争议裁决、封禁和志愿结果验收由人负责。

## 升级与恢复

保留独立的数据库备份和对应加密密钥。使用 `npm run backup -- <新备份文件路径>` 备份。恢复时让 `RESTORE_DATABASE_URL` 指向单独的空库，再执行 `npm run restore -- <备份文件路径>`。在隔离环境核查条目、版本、权限和待处理任务，确认可恢复后再切换流量。

[完整部署手册](https://github.com/spinleft/symbia/blob/v0.1.0-alpha/docs/deployment/README.md) · [治理与隐私](Governance.md)
