## 从新数据库安装

[完整自托管手册](https://github.com/spinleft/symbia/blob/main/docs/deployment/README.md)提供 Docker Compose 命令、环境变量和验收步骤。本版使用 PostgreSQL 17 空库。启动时依次安装 `001 baseline`、`002 graph`、`003 inference`、`004 agent`，不会导入旧实例。

1. 从 [配置模板](https://github.com/spinleft/symbia/blob/main/.env.example)准备私密环境文件，设置 `SITE_URL`、数据库密码和独立的 `ENCRYPTION_KEY`。反向代理提供 HTTPS。
2. 用站点域名登记 `/api/v1/auth/github/callback`。配置 GitHub 应用凭据和管理员的数字 `ADMIN_GITHUB_ID`。在该账号首次登录前完成设置。成员可自行注册。
3. 访问 `/healthz`、`/api/v1/state` 和 `/api/v1/graph`。空库中只应有系统身份和官方角色。重启后 `instanceId` 应保持一致。
4. 设置官方模型连接 `PUBLIC_LLM_BASE_URL`、`PUBLIC_LLM_MODEL`、`PUBLIC_LLM_API_KEY`。选定计费单位，给总额度、问答子额度和维护阶段留出足够预留。Compose 默认公共额度为零。
5. `PUBLIC_WORKER=wake` 在活动时检查队列，`resident` 适合常驻服务。单独部署 `symbia-worker` 时将 Web 内的调度设为 `off`。即时问答另受问答额度约束。个人自动化由 `PERSONAL_AUTOMATION` 独立控制。

用隔离实例验证发布、来源变化、争议、个人笔记隔离和预算不足时的行为。正式站点应告知公众谁在运营、哪些服务会处理数据、保留多久以及如何联系管理员。
