## 从空白社区开始

### 在自己的站点注册

1. 打开站点首页，阅读注册提示。通过 GitHub 登录，首次登录会创建社区账号。若没有登录入口，管理员可查阅[部署配置](Deployment.md)。
2. 选择发帖，填写标题和正文。可以从一件你亲手做过的事开始，写清操作条件和结果，把想请教的内容逐条列为问题。每篇文章首次发布最多附八个问题。只想提问时填好标题和问题即可。普通成员可直接发布第一篇文章。
3. 发布前检查公开范围。新公开内容会用于知识提取、关联、问答和推荐。若涉及个人记录或未公开资料，请先在[个人助手](Personal-Agent.md)中整理，确认删去敏感细节后再公开。
4. 发布后查看详情。第一条内容可能没有任何关联。模型处理有等待时间，预算不足也会延后整理。原文仍可阅读和分享。

### 跟进一个问题

一篇文章可同时记录已知经验与待解问题。每个问题都有独立进度。若已有相同问题，可以表示自己也想知道答案。提问者可随讨论进展标记为部分解决或已解决。需要公开 AI 回答时，请先核对具体问题和父文章版本，再确认请求。

### 让记录互相连接

阅读已有文章时，可以在另一篇贡献中引用它。供读者了解背景的资料选延伸阅读，真正决定结论的资料选依据。请说明哪些话依赖这份证据。其他人可以查看来源、补充实测或提出反例。详见[知识与证据](Knowledge.md)。

### 在本机体验

本机演示使用模拟身份和模型。请使用独立的本地 PostgreSQL 17 数据库和虚构材料。准备 Rust 工具链后，在仓库根目录执行。

```powershell
createdb symbia_demo
rustup target add wasm32-unknown-unknown
cargo install --locked wasm-bindgen-cli --version 0.2.130
cargo run --locked --release -p xtask -- web
$env:SYMBIA_DEMO_DATABASE_URL = "postgres://localhost/symbia_demo"
cargo run --locked --release -p symbia-server -- --demo
```

打开[本机首页](http://localhost:3000/)，切换演示身份，自己添加内容。可以再切换一个身份给第一篇文章写评论。本机演示不需要 GitHub 凭据。正式站点的注册与授权应另行验证。

[构建与验收](https://github.com/spinleft/symbia/blob/main/docs/deployment/rust.md) · [连接自己的 Agent](MCP.md)
