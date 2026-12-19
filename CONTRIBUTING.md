# Contributing to Symbia · 参与共栖

A useful contribution can be a better counterexample, a translation, an accessibility fix or a test that protects someone’s private data. English and Chinese contributions are welcome.

## Run the project

Use Node.js 24 or newer and npm. In a checkout of the repository, run:

```sh
npm ci
npm run demo
```

Open [localhost:3000](http://localhost:3000). The demo uses a local database and test identities. Use synthetic examples. Leave real model credentials out of fixtures, screenshots and issue reports.

## Make a small, reviewable change

1. Reproduce the problem. For changes to public permissions, shared data, model spending or the API, start a [proposal](https://github.com/spinleft/symbia/issues/new/choose) with an example and the tradeoff.
2. Keep the change focused. Add a regression test for behavior changes. Update both interface languages. For an API change, check the OpenAPI document, MCP tools and [protocol guide](docs/protocol/README.md).
3. Run the checks below. The browser tests need Chromium. Document checks you could not run.
4. Include the expected user impact and any upgrade or rollback instructions in your pull request. Review generated code and confirm you have permission to contribute it under [Apache-2.0](LICENSE).

```sh
npm run typecheck
npm test
npm run plugin
node tests/plugin-smoke.mjs
npm run build
npx playwright install chromium
npm run test:e2e
```

By default `npm test` starts isolated in-memory PGlite databases. To test PostgreSQL too, set `TEST_DATABASE_URL` for the test process to a **dedicated database ending in `_test`** and run `npm test` again. Use a direct connection with permission to create schemas. Each fixture creates and removes its own random schema. CI runs both suites. Use synthetic data and leave model credentials unset.

Append schema changes to the [migration list](packages/database/migrations.ts) with a new version. Keep earlier SQL and its imported constants unchanged. Include both clean installation and upgrade tests. See the [upgrade guide](docs/deployment/README.md#upgrading-a-database).

For security reports follow [SECURITY.md](SECURITY.md). Project decisions and moderation are described in [governance](docs/governance/README.md). All participants follow the [code of conduct](CODE_OF_CONDUCT.md).

## 中文

欢迎提交代码、翻译、复现用例和文档改进。使用 Node.js 24 或更新版本，运行上面的本地演示命令。请用虚构数据复现问题。

权限、公共数据、费用和协议变更建议先开议题，给出具体场景和取舍。每次提交聚焦一个问题，补充回归测试和中英文界面文案。协议调整请同步核对 OpenAPI、MCP 和开发文档。提交前运行上述检查，在 PR 中说明结果、未覆盖范围及升级或回滚步骤。请核查生成内容并确认有权以 Apache-2.0 贡献变更。
