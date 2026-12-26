# Contributing · 参与共栖

Use Rust 1.100.0 and PostgreSQL 17. Start with the [local demo](README.md#run-a-local-demo). The workspace defaults include the server-side crates, shared client and xtask. Desktop builds require native GPUI dependencies. See the [desktop guide](crates/desktop/README.md) and [CI workflow](.github/workflows/rust.yml).

## Checks

```sh
cargo fmt --all -- --check
cargo clippy --locked --all-targets -- -D warnings
cargo test --locked
cargo test --locked -p symbia-client -p symbia-ui -p symbia-desktop
cargo run --locked -p xtask -- wiki
```

Run the [database and release checks](docs/deployment/rust.md) for changes to storage, access control, model usage, images or packaging. [Browser checks](tools/browser/README.md) use an external test runner. Keep synthetic accounts, first-party test data and credentials isolated from real deployments.

- Update the [API contract](crates/contracts/openapi.json), Rust handlers and the [operation tests](crates/server/tests/http.rs) together. Check [MCP tools](crates/mcp/tools.json), model schemas, both UI languages and protocol docs as applicable.
- Add a numbered SQL file and an entry to the [migration manifest](crates/postgres/migrations/manifest.rs). Keep released SQL and checksums immutable. The SHA-256 input is UTF-8 with LF line endings. Test both a new schema and a verified upgrade.
- Describe the scenario, user impact, verification, remaining risks and any operator steps in the pull request. Review generated contributions for accuracy, authorship and compatibility with Apache-2.0.

For security reports follow [SECURITY.md](SECURITY.md). See [governance](docs/governance/README.md) and the [code of conduct](CODE_OF_CONDUCT.md).

## 中文

使用 [本机演示](README.zh-CN.md#本地体验)和虚构数据复现问题。涉及权限、公共数据、费用和协议的改动，请说明场景和取舍，补充 Rust 回归测试和中英文文案。协议与实现同步更新，已发布的 SQL 保持原样，新版本追加迁移和校验值。提交前列出已跑的检查、尚未验证的环境及升级步骤。数据库、图片、桌面和浏览器的专项检查见[验收手册](docs/deployment/rust.md)。
