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

- Node 测试覆盖授权表单和预览网关。
- NSH 测试覆盖路由、组件和[发布页](../../apps/symbia/composer)的文档转换、草稿同步、帖子收集箱及写作助手。Smoke 只读访问本机联调服务，核对三个平台下的页面与 API 请求。
- 在[打包首页](http://127.0.0.1:4174/#/)和[热更新首页](http://127.0.0.1:4175/#/)打开一篇帖子并返回。点击「发布」，选中一段正文加粗，在段落间插图并撤销、重做。保存后重新打开，核对排版、图片位置和返回导航。

## 隔离环境的浏览器测试

[CI 流程](../../.github/workflows/rust.yml)会安装 Playwright、打包应用并启动一次性测试站点。将 `SYMBIA_READER_TEST_URL` 指向该站点的本机 HTTP 根地址，使用以下脚本。仅在可丢弃的演示库运行写入测试。连续运行整套用例时，Playwright 请求拦截会禁用缓存，反复载入静态文件可能触发限流。CI 在隐私和导航用例前重启一次演示进程，继续使用同一份测试数据。

| 脚本 | 检查内容 |
| --- | --- |
| `node tools/browser/agent-roundtrip.mjs --write-demo` | 创建演示内容并验证助手工作流 |
| `node tools/browser/nsh-live.mjs` | 必要时登录演示账号，打开已发布的帖子、个人空间和编辑器 |
| `node tools/browser/nsh-drafts.mjs --write-demo` | 要求 alice 草稿箱为空。延迟图片上传，模拟保存失败和异常刷新，检查外层跳转、连续返回、大图恢复、转存、窄屏续写、冲突另存和删除。清空测试草稿后发布一篇供引用的帖子，再发布和重新编辑带独立封面、图注和引用的帖子。两篇测试帖子会保留在演示库 |
| `node tools/browser/nsh-avatar.mjs --write-demo` | 使用仓库里的 WebP 测试取消和裁剪，替换 alice 的头像，刷新后检查 512×512 JPEG |
| `node tools/browser/nsh-review.mjs --write-demo --defer` | 创建并撤销临时投稿令牌，给 alice 的提案添加封面和插图，验证加载、取消、延期、恢复、角标、完整编辑器修改和换号隔离。保留待审稿，不发布 |
| `node tools/browser/consent.mjs` | 检查原生客户端的浏览器授权、拒绝、降权和撤销 |
| `node tools/browser/nsh-privacy.mjs --write-demo` | 需要一次性测试账号 bob，初始为手动保存且没有经验。用演示模型验证临时追问、新对话、自动摘要和手动保存，用第二个标签页更改隐私设置，检查过期请求被拒绝。切到「不保留新经验」后检查旧记录仍可主动读取和删除。成功后删除测试经验并恢复手动保存。切换设置会影响授权和自动化，请勿使用已有工作数据的账号 |
| `node tools/browser/nsh-navigation.mjs --write-demo` | 最后运行。在一次性演示库中补足至少 251 篇帖子，验证三次续页、限流后重试、返回定位及搜索。模拟 GitHub 回调，覆盖拒绝、重试、跳过引导进入编辑器和已注册用户返回评论区。保留测试帖子 |

带图稿的编辑需要服务端已配置 libvips。恢复会清空本人的所有延期记录，因此 `--defer` 要求测试前 alice 没有延期项。省略该参数可单测图片和账号隔离。用同一套脚本分别检查打包站和开发网关时，切换 `SYMBIA_READER_TEST_URL` 即可。

OAuth 授权页保留在浏览器中。发布和重编在应用内使用 NSH RichEditor，页面和编辑器随同一个 Web 包部署。

## 原生图片审核

在一次性演示库中先运行上面的 `nsh-review.mjs`，保持 bob 的待审箱为空。原生端的 [nativeOrigin](../../apps/symbia/deployment.ts) 需指向同一测试站点的开发网关。按 [Android 联调](../local/android.md) 准备专用模拟器并转发该端口。以下命令使用实际宿主，打开测试稿，等两张图片都能显示后取消，重开再切换到 bob。只提交一次测试账号切换。

```powershell
$env:LOCALAPPDATA = (Resolve-Path '.data/nsh-sdk').Path
$nsh = '.data/nsh-sdk/nsh/bin/nsh.exe'
$steps = Get-Content -Raw -Encoding utf8 tools/local/nsh-review-smoke.test.tsx
$steps | & $nsh test apps/symbia/App.tsx --target windows
./tools/local/android.ps1 Env
$steps | & $nsh test apps/symbia/App.tsx --target android --device $env:ANDROID_SERIAL
```
