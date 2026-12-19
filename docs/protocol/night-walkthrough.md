# 夜景摄影验收 · Web 与 MCP

[设计与通过条件](../architecture/llm-agents.md#验收与评估) · [接口和授权](README.md#versioned-attempts) · [浏览器测试](../../tests/night.spec.ts)

使用虚构账号和本地演示数据。网页、服务端、PGlite、MCP 客户端与 stdio 子进程实际运行。模型回答由本地规则生成。相机观察是演示记录，不代表真实拍摄结论。

## 一次跑完

在项目根目录使用 Node.js 24 和已安装的项目依赖。首次使用运行 `npm ci`。Windows 使用本机 Edge，其他平台可先运行 `npx playwright install chromium`。

```sh
npm run build
npm run test:e2e -- tests/night.spec.ts
```

测试会启动仅监听回环地址的演示服务，默认端口为 3199，可通过 `SYMBIA_TEST_PORT` 调整。每次创建独立的 `.data/test-*` 数据目录，不改动 `npm run demo` 的日常数据，不调用外部模型。重复运行无需重置方法版本。要检查供应商异常、账单和权限，再运行 `npm test`。

运行后在 `test-results` 下的夜景用例目录查看 `night-answer.png` 和 `night-report.png`。两张截图分别展示桌面版的公开解答、来源和移动端的实测试用版本。下次运行 Playwright 会刷新测试输出。

第一个用例从个人对话切换到公共问答，检查第二条引用可以被单独选中、取消预览时没有发布请求、确认后只有审核的公开字段被提交。撤回答复后，原问题仍然存在。

第二个用例由阿澈（`bob`）发起，林屿（`alice`）在测试中扮演有审核权限的作者。测试使用 API 将方法更新至指定版本，使用网页处理公开确认，使用 MCP 进程跨端读取与记录。可以按下表核对结果。

| 操作 | 预期结果 |
| --- | --- |
| 搜索「夜景黑条」，选择「问题」，进入 `q-night` 并确认公开解答 | 回答区分两份观察，第二条引用指向 `k-night` 的 v3。另一位成员和 MCP 能读取同一答复 |
| 选择「结合我的情况继续」 | 新个人会话引用这条公开答复。不会自动存经验或转发个人对话 |
| 返回答复，在第二条引用点「我要试这条」，私下填写对照条件并保存 | 只有本人和获授权的客户端能查到这次尝试，公开实测数不变 |
| 终端找回 v3。作者把方法修订为 v5，终端记录「调慢快门仍有横纹」 | 个人记录仍固定在 v3。依赖过期方法的旧解答停止展示。公开统计仍不变 |
| 回「我的尝试」，检查 v3 和 v5，再预览并确认公开失败反馈 | 实际试用版本为 v3，关联版本为 v5。失败反馈增加 1，v5 维持已复核 |
| 把这条反馈补充成公开实践 | 详情同时显示试用版本、关联版本和当前版本。两份公开内容只增加 1 次实测，私密对照字段不在公开记录中 |

## 手动体验

1. 运行 `npm run demo`，在演示设置切换到阿澈。使用新的演示数据时，方法从 v1 开始，手动操作可直接使用该版本。精确复现 v3 到 v5 请使用上面的自动测试。本地演示省略当前单位的问答子限额即可启用确定性解答。Token 模式对应 `PUBLIC_ANSWER_BUDGET_TOKENS`，美元模式对应 `PUBLIC_ANSWER_BUDGET_USD`。显式设为 `0` 会禁用生成。
2. 从[夜景问题](http://localhost:3000/i/q-night)进入「请社区一起解答」。预览公开署名、问题和条件，确认后查看引用。固定机位下的 LED 路灯记录中，快门从 1/500 秒改为 1/50 秒后横纹变浅，仍有残留。车厢内手机自动模式下，放慢快门仍有明显条纹。前者没有注明相机模式，后者没有注明光源类型。可据此规划下一组对照。
3. 从引用的方法开始尝试，填入预期、控制条件和步骤。可直接在[我的尝试](http://localhost:3000/attempts)手动记录，也可在终端接续。手动路径无需额外令牌。
4. 如使用终端，在同一账号的设置中签发仅含 `read`、`attempt:read`、`attempt:write` 的测试令牌。由宿主安全注入 `SYMBIA_TOKEN`，显式设置 `SYMBIA_URL=http://localhost:3000`。按 [MCP 配置](README.md#start-a-client)将 `--attempts` 加到启动参数中，放在 `apps/mcp/dist/index.js` 之后。经验专用插件仍只提供经验工具。
5. 用 `find_attempts` 查找 `{"itemId":"k-night"}`。核对返回的条目、步骤和试用版本。把实际返回的 `id`、`revision` 分别填入下方 `record_attempt` 参数。`expectedRevision` 是个人记录的修订号，与方法版本相互独立。冲突时先重新读取。提交的 `steps` 会替换原有步骤。

```json
{
  "id": "replace-with-returned-id",
  "expectedRevision": 1,
  "outcome": "failure",
  "conditions": "地铁车厢，固定机位",
  "steps": [
    { "action": "调慢快门", "observation": "双次对照仍有横纹" }
  ]
}
```

6. 在网页刷新「我的尝试」。确认是否要分享，另写公开说明，再预览。补充详细实践时，若已刷新或换设备，请手动选中对应的公开短反馈。系统不会按相同文案猜测两条记录来自同一次尝试。实验结束后可在设置中撤销测试令牌。

正式实例需由运营者单独启用[公共预算及个人连接](../deployment/README.md#enabling-public-answers-and-personal-connections)。请勿把演示反馈发布到公开试用站。
