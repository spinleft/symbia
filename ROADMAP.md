# Symbia · 共栖

共栖从空社区开始。成员通过 GitHub 登录，自主发表原文。社区 AI 从公开材料中提取可以回到原文的知识点。一个方法可以同时连接不同领域的记录。阅读时可以沿概念、假设、原文和反例来回核对。

## 下一阶段的开发重点

[跨 Agent 的个人经验与投稿](docs/architecture/agent-integration.md)已接入服务端、本地桥接和网页待审箱。[客户端接入包](docs/protocol/agent-clients.md)提供 12 种配置。网页向导支持选择客户端、唤起安装或复制配置、下载接入包、检查服务和验证查询回执。下一步逐个验证真实宿主的授权、技能触发与跨客户端复用，优先覆盖 DeepSeek Harness、Qoder、WorkBuddy、Codex 和 Claude Code。

## 第一版的使用路径

| 想做的事 | 实现位置 | 验证方式 |
| --- | --- | --- |
| 在空站点发布第一条内容 | [部署](docs/deployment/README.md) · [注册与重启](crates/server/tests/startup/mod.rs) | 两个进程并发启动后仍为空。重启保留作者、内容与待处理任务。 |
| 把几篇不同主题的帖子联系起来 | [图谱协议](docs/protocol/knowledge-graph.md) · [HTTP 测试](crates/server/tests/graph/mod.rs) | 引用时记录对方版本。延伸阅读和推理依据分开处理。 |
| 识别相同方法，保留不确定的联系 | [关联判断](crates/inference/src/relation.rs) · [离线召回测试](crates/inference/src/tests/retrieval.rs) | 核对方法、条件、反例和原文片段，检查同名异义和跨语言表达。 |
| 修正 AI 的解释 | [作者操作](crates/app/src/graph.rs) · [数据库回归](crates/postgres/tests/postgres.rs) | 原文保留，阻断失效的结论。独立依据仍能支持其他部分。 |
| 控制计算量 | [任务调度](crates/inference/src/graph.rs) · [计量](crates/inference/src/meter.rs) | 先覆盖不同知识点，再深入核对。公共模型与成员私密工具分别计量。 |
| 在多个客户端跟踪变化 | [增量同步](docs/protocol/changes.md) · [MCP](docs/protocol/README.md) | 切换数据库时重置游标与本地视图。只读取仍可公开的内容。 |

## 进入真实试用前

1. 使用独立的测试站点验证真实 GitHub 登录、回调地址、首位管理员与普通成员权限。全新数据库和生产配置由部署者指定。
2. 在明确模型与费用上限后，分别测量候选召回、模型判断和人工认可。记录被漏掉的反例、引用出处错误、误合并和成本。见[盲评材料](tools/graph-eval/README.md)。
3. 用真实数据分布评估调度延迟、并发工作进程、不同语言和高频概念。根据召回遗漏再评估向量索引的收益。
4. 扩大测试前核对隐私、授权和费用，检查复杂证据链的刷新时延与过期结论。用户主动发布的原文和私密材料始终分开处理。

第一版的本机验证范围见[验收记录](docs/verification/graph-v1.md)。部署、真实模型接入和数据导入均由实例运营者决定。
