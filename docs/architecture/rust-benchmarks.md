# 公开检索与图谱维护的性能验证

旧的跨运行时性能数据使用不同的结构和样本。新安装的界面、检索和知识处理应分别测量。下面给出测量方法，未列出的性能指标尚无验收结论。

## 先确认结果正确

在独立 PostgreSQL 17 测试库运行[数据库集成测试](../../crates/postgres/tests/postgres.rs)。填写本机可访问的连接地址。

```powershell
$env:TEST_DATABASE_URL = "postgres://localhost/symbia_test"
cargo test --locked -p symbia-postgres -- --include-ignored
cargo test --locked -p symbia-inference -- --include-ignored
```

检查空库启动、实例游标、相同时间戳的翻页、双字符检索、同名歧义、引用变更、共同必要证据与独立证据失效。模拟模型适合测试调度和写回顺序，真实关联质量需要单独标注的对照样本。

## 检索实验

使用同一份合成资料，对照空查询、单字、双字、长词、高频词、别名、歧义词和没有结果的请求。单独记录观察到的行数、索引命中、排序方式和响应分位数。核对完整词复查不会把仅有相同前缀的条目作为命中。

```sql
EXPLAIN (ANALYZE, BUFFERS)
SELECT id FROM items
WHERE status NOT IN ('withdrawn','superseded','draft')
  AND search_pairs(item_search_text(title,body,tags,conditions,invite)) && ARRAY['水温']
  AND strpos(lower(item_search_text(title,body,tags,conditions,invite)), '水温') > 0;
```

该查询只测候选过滤与精确复查。完整接口还会排序、补充可确认的概念提及和可见回答。压测前记录数据量与词频，分开冷缓存、热缓存和并发写入状态。

## 维护与撤回

- 在输入恒定、瞬时尖峰和持续过载三种负载下，分别记录首次提取、首轮比较、重评和深入请求的完成数、等待时间及费用。按作者和来源采样，避免热门来源掩盖其他内容的等待。
- 注入相同概念的不同写法、同名异义、相反条件与同一试验的多处引用。记录正确匹配数、误关联、遗漏和误归并。候选召回率与模型最终判断分别报告。
- 修改高出度来源，覆盖多个回答段落共享证据、另有独立证据和旧任务迟到。检查每个公开读入口，确认失效内容不可见且无关作者的文字仍在。
- 分别记录数据库事务时间、扫描范围、模型调用数、重复消耗、预算拒绝和积压恢复时间。有限候选会漏掉一些远距离关联，单次撤回也可能影响大量投影。

[GPUI 历史绘制测量](rust-graph.md)只描述图形工作量。完整浏览器测试还需要独立测量资源加载、可读首屏、输入延迟和弱网重试。
