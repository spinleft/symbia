# 编辑 Symbia Wiki

[阅读线上 Wiki](https://github.com/spinleft/symbia/wiki) · [首页源文件](Home.md) · [发布记录](https://github.com/spinleft/symbia/actions/workflows/wiki.yml)

**所有公开页面都在这个目录维护。** 打开需要修改的 Markdown，点 GitHub 的铅笔图标，或在本地编辑后提交。合入 `main` 才会发布。Wiki 网页顶部的 Edit 只修改独立仓库，请优先使用每页底部的「在主仓库编辑本页」。

| 文件 | 说明 |
| --- | --- |
| [Home.md](Home.md) | Wiki 默认首页 |
| [_Sidebar.md](_Sidebar.md) | 每页右侧的导航，新增文章要在这里添加链接 |
| [_Footer.md](_Footer.md) | 每页底部的通用链接 |
| [Getting-Started.md](Getting-Started.md) 等 | 文件名决定 Wiki 地址。用短横线分词，例如 `Personal-Agent.md` |
| README.md | 当前维护说明，仅在主仓库显示 |

## 加一篇文章

1. 在当前目录新建 `Topic.md`，使用普通 Markdown。不要在目录内存放附件、密钥或未发布的私人笔记。
2. 在侧边栏添加链接，沿用 `[个人 Agent](Personal-Agent.md)` 的格式。其他页面也使用同目录相对链接。图片或仓库内其他资料请使用公开的绝对地址。
3. 在仓库根目录运行 `cargo run --locked -p xtask -- wiki` 检查空文件、页面链接和侧边栏。省略目标路径时只验证源文件。
4. 提交相关文件并发起 Pull Request。改名时请一并更新引用。合入主分支后，在 [Wiki 工作流](https://github.com/spinleft/symbia/actions/workflows/wiki.yml) 查看结果。

## 发布和恢复

- Pull Request 只检查文档。主分支修改本目录、Wiki 转换程序或 Wiki 工作流时自动发布，也可从 Actions 手动运行并选择 `main`。
- 工作流使用临时 `GITHUB_TOKEN`，发布任务具有 `contents: write`。首次部署到其他仓库时，请先启用 Wiki 并在 GitHub 网页创建一页 Home。
- 发布时自动转换页面链接、添加源文件编辑入口并记录校验值。若内容一致则跳过提交。删除源文件会同步移除对应的受管页面。无关的手写页面保留。
- 若有人直接修改了带校验标记的 Wiki 页面，发布会在校验不匹配时停止。请先把有效修改合入主仓库，再把 Wiki 中的冲突页恢复到最近一次自动发布版本，最后重新运行工作流。避免移除校验标记。
- 要回退已发布的内容，在主仓库还原对应 Markdown 并提交即可。同步不会强制推送，也不会执行站点部署。

[工作流源码](../../.github/workflows/wiki.yml) · [转换与检查程序](../../crates/xtask/src/wiki.rs)
