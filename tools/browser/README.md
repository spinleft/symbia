# NSH 浏览器验收

Web、Windows 和 Android 使用[同一份应用](../../apps/symbia/README.md)。[本地联调](../local/README.md)提供测试账号和独立 PostgreSQL。打包页面由 Rust 服务直接提供，开发预览通过本机网关热更新。

## 本地检查

从仓库根目录运行。前两项不需要登录或数据库。

```powershell
./tools/local/nsh.ps1 Check
./tools/local/nsh.ps1 Test
./tools/local/dev.ps1 Start
./tools/local/nsh.ps1 Web
./tools/local/nsh.ps1 Smoke
```

- Node 测试覆盖所见即所得编辑器、草稿、帖子收集箱、写作助手、授权表单和预览网关。
- NSH 测试覆盖路由与组件。Smoke 只读访问本机联调服务，核对三个平台下的页面与 API 请求。
- 在[打包首页](http://127.0.0.1:4174/#/)和[热更新首页](http://127.0.0.1:4175/#/)打开一篇帖子并返回。点击「发布」，检查编辑器、插图工具和返回导航。Web 端以同源 iframe 打开编辑器。

## 隔离环境的浏览器测试

[CI 流程](../../.github/workflows/rust.yml)会安装 Playwright、打包应用并启动一次性测试站点。将 `SYMBIA_READER_TEST_URL` 指向该站点的本机 HTTP 根地址，使用以下脚本。仅在可丢弃的演示库运行写入测试。

| 脚本 | 检查内容 |
| --- | --- |
| `node tools/browser/agent-roundtrip.mjs --write-demo` | 创建演示内容并验证助手工作流 |
| `node tools/browser/nsh-live.mjs` | 必要时登录演示账号，打开已发布的帖子、个人空间和编辑器 |
| `node tools/browser/consent.mjs` | 检查原生客户端的浏览器授权、拒绝、降权和撤销 |

OAuth 授权页保留在浏览器中。发布和重编共用 [ProseMirror 编辑器](../../apps/symbia/editor)，其离线依赖由 [build.mjs](../writer/build.mjs) 维护。
