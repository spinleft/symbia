## 开发和测试

- [架构概览](https://github.com/spinleft/symbia/blob/main/docs/architecture/README.md)说明 Rust 服务、PostgreSQL、NSH 和 MCP 之间的职责。
- [知识图谱与社区 AI](https://github.com/spinleft/symbia/blob/main/docs/architecture/llm-agents.md)说明如何发现关联、核对依据、更新来源和限制开销。
- [本机验收](https://github.com/spinleft/symbia/blob/main/docs/deployment/rust.md)说明测试数据库、浏览器和桌面依赖。
- [协议](REST-API.md)与 [MCP](MCP.md)说明公开数据和私密权限的区别。
- [NSH 联调指南](https://github.com/spinleft/symbia/blob/main/apps/symbia/README.md)说明如何在 Web、Windows 和 Android 上预览客户端。

```sh
nsh check apps/symbia
nsh test apps/symbia
cargo test --locked
cargo run --locked -p xtask -- wiki
```

数据库集成测试需要专用、名称以 `_test` 结尾的 PostgreSQL 17 测试数据库。将 `TEST_DATABASE_URL` 指向该库后，运行 `cargo test --locked -p symbia-postgres -- --include-ignored`。测试自行创建和清理隔离 schema。

修改公开契约时同步检查 OpenAPI、Rust 输入校验、网页和原生客户端显示、MCP 工具以及双语文案。请使用虚构资料，避免让自动测试接触生产账号和真实模型。
