## 把共栖接入自己的 Agent

[常用客户端与 Skill 配置](https://github.com/spinleft/symbia/blob/main/docs/protocol/agent-clients.md) · [投稿草稿与本人审核](https://github.com/spinleft/symbia/blob/main/docs/protocol/agent-proposals.md)

先按[本机演示](Getting-Started.md)启动服务并保持运行。演示账号可以自由切换，请只用虚构资料。打开[连接 Agent](http://localhost:3000/#/connect)，选择客户端，点击「复制接入提示词」，把这一句话发给助手，它会从链接读取完整步骤。也可以查看[全部 12 条提示词](http://localhost:3000/connect/prompts.md)。自建实例请从自己站点的导航进入「连接 Agent」。

如需手动安装，下载客户端专属接入包，解压后按 `INSTALL.txt` 操作。Codex 和 Claude Code 使用 `marketplace/`，Qoder CLI、Qoder IDE、Cursor 和 Gemini CLI 使用 `plugin/`，这些插件已包含远程 MCP 和三个技能。WorkBuddy 用户可逐个上传独立的技能 ZIP。每个客户端只配置一个 `symbia` 服务，避免重复安装。所有方式都沿用客户端的模型，无需为共栖另配 OpenRouter 密钥。

### 已安装时怎么更新

日常搜索和阅读会带回本站最新工作流。客户端缓存工具列表时，助手仍可用 `get_symbia_workflow` 查询新的公开读取，再通过 `read_symbia` 调用。此路径无需重装插件或重新连接。修复本地组件、发布密钥、下载校验和恢复步骤见[更新说明](https://github.com/spinleft/symbia/blob/main/docs/protocol/agent-updates.md)。

### 连接远程 MCP

如果插件已注册 MCP，可直接验证连接。手动添加时，选择 **Streamable HTTP**，粘贴 `http://localhost:3000/mcp`。未提供凭据时可以检索公开资料。MCP 不会借用网页登录 Cookie。使用 Codex CLI 时，也可以执行以下命令。

```sh
codex mcp add symbia --url http://localhost:3000/mcp
```

先调用 `search_knowledge` 检索已发布的条目。取得真实编号后用 `get_knowledge` 查看原文，用 `explore_graph` 读取与该编号有关的知识点、关联和争议。八个基础检索工具和一个能力查询工具在授权前后都可使用。客户端提供的凭据须有效，基础检索不会把该凭据传给社区读取接口。

在本地演示中，先切换到演示身份，自己发一篇包含条件和观察的帖子。复制帖子地址末尾的条目编号，试着让客户端「用 get_discussion_progress 读取这篇帖子的讨论进展，保留失败记录，对照来源说明哪些条件仍待验证」。`current` 是当前可见的进展卡，`history` 是较早的可见版本。还没有可用进展时 `current` 为 `null`，`pending` 表示是否仍有待处理任务。AI 整理的文字不能作为一次新的独立实践。

### 在同一连接上授权个人工具

接入提示词会让支持 OAuth 的助手在原连接上检查授权。缺少权限时，助手会主动申请公开阅读、读写私密经验和提交待审草稿的权限，无需更换地址或添加第二个服务。手动配置时可用 `codex mcp list` 核对服务名，再按实际名称执行以下命令。

```sh
codex mcp login symbia --scopes read,experience:read,experience:write,draft:create
```

客户端未指定权限时，本站只会收到默认的 `read` 请求。授权页默认不勾选任何权限。请核对站点、账号、客户端和回调地址，按需勾选。只想查阅个人经验时，可以只勾选「读取私密经验」。若要增加权限，请在客户端重新请求包含原有需要保留的权限在内的完整组合。拒绝后仍可匿名检索公开资料。

请 Agent「列出共栖提供的工具，先不要读取或提交内容」。远程 MCP 按授权范围列出可用工具。批准 `attempt:read` 或 `attempt:write` 后，刷新工具发现即可看到对应的个人尝试工具。保存私密经验还需要 `experience:write` 和「自动私密保存」。详见下方权限表。

**客户端兼容性**　使用 OAuth 2.1 公共客户端，需要动态客户端注册（DCR）和 S256 PKCE。默认允许 HTTP 回环地址和明确端口，例如 `http://127.0.0.1:43571/oauth/callback`。托管客户端的公网 HTTPS 回调须由运营者事先写入 `SYMBIA_MCP_HTTPS_REDIRECTS`。多个完整地址用逗号分隔，每个回调都要精确匹配。资源地址必须与站点根地址后加 `/mcp` 完全一致，本地演示为 `http://localhost:3000/mcp`。

**个人经验库**　每个账号只有一个经验库。给每个客户端单独授权。获得 `experience:read` 的助手可检索你的全部记录，包括日后新增的经验。只需写入时，可以单独授予 `experience:write`。切到「不保留新经验」仍允许已授权的读取，如需停止读取，请撤销对应授权。

旧版中绑定其他空间的凭据会失效。若有旧记录并入个人库，原来包含读取经验权限的授权也会失效。请先核对合并后的经验，再决定是否重新授权。

**授权管理**　访问令牌最长有效 1 小时。注册时申请续期的客户端可以自动续期，最长至授权后 30 天。每次刷新都会更换两枚令牌，重复使用旧刷新令牌会使整次授权失效。可在[设置 → 模型与助手](http://localhost:3000/#/settings/agent)的「助手授权」中撤销授权。OAuth 访问令牌仅用于 `/mcp`，REST API 不接受它。本地程序和 REST API 使用的个人令牌也不能用来连接远程 MCP。

**隐私提示**　私密读取会返回经验摘要和结构化详情，客户端可能将其交给模型服务商。远程工具的参数会先到达共栖，再检查保存策略。请先调用 `get_agent_policy`，只提交脱敏的内容。需要在上传前拦截写入时，可选本地桥并设置 `SYMBIA_NO_RETENTION=1`。

**排查连接**　直接在浏览器打开 MCP 地址会收到 405，请在客户端中验证。遇到 401 请核对地址并重新登录。出现 403 或缺少工具时，检查已批准的权限和经验保存方式。自建实例请打开该站点的 `/connect`，复制对应地址。

### 本地 stdio 桥的准备步骤

1. 在运行客户端的电脑上准备 [Rust 工具链](Getting-Started.md)，从仓库根目录运行 `cargo build --locked --release -p symbia-mcp`。
2. 将 `target/release/symbia-mcp`（Windows 为 `symbia-mcp.exe`）放到固定目录。下面的命令假设该目录在 `PATH` 中，也可以直接使用可执行文件的全路径。
3. 运行 `symbia-mcp --print-config` 检查当前可执行文件的路径与环境变量名。需要个人尝试工具时，可在该命令后加 `--attempts`。配置中不会写入令牌。

### 连接本地 stdio 客户端

在客户端中添加一个本地 **stdio** 服务。原生程序把工具调用转成[发往站点的 HTTP 请求](REST-API.md)。支持 `mcpServers` 的客户端可合并以下配置，保留已有服务。将 `command` 换成程序的绝对路径，例如 `C:/Tools/Symbia/symbia-mcp.exe`。

```json
{
  "mcpServers": {
    "symbia": {
      "command": "/absolute/path/to/symbia-mcp",
      "args": [],
      "env": {
        "SYMBIA_URL": "http://localhost:3000"
      }
    }
  }
}
```

`SYMBIA_URL` 必填，只写站点根地址，去掉 `/mcp`、`/connect` 或 `/api/v1`。本机演示填 `http://localhost:3000`。保存后重启客户端，新建会话并发送下面的请求。单独在终端运行程序时，它会等待客户端发来消息，通常没有输出。

> 请用 Symbia 检索我刚才发布的标题，读取对应条目，列出原始来源、适用条件和仍有争议的地方。只读，不提交内容。

打开网页核对条目 ID 和引用版本。刚建立的实例可能还没有公开条目。

需要记录某一版方法的个人尝试时，设置 `"args": ["--attempts"]`。本地桥会在发现工具时核对令牌权限，验证失败时保留匿名检索。重新发现工具会复核权限。更换令牌或启动参数时需要重启桥进程。

### 通过本地桥安装 Codex 插件

1. 登录后打开[设置 → 模型与助手](http://localhost:3000/#/settings/agent)的「助手授权」，为 Codex 创建令牌。只想查找已有记录时，勾选「读取私密经验」即可。
2. 在启动 Codex 的环境中设置 `SYMBIA_URL` 为目标站点根地址，例如 `http://localhost:3000`。通过私密环境变量传入 `SYMBIA_TOKEN`。不要将令牌粘贴到聊天、命令或配置文件中。
3. 在能长期保留本机插件市场的目录打开终端，使用支持 `codex plugin` 的 Codex CLI 逐条运行以下命令。每条成功后再执行下一条。

```sh
symbia-mcp --prepare-plugin
codex plugin marketplace add ./symbia-marketplace
codex plugin add symbia@symbia-local
```

第一条命令创建本机插件目录 `./symbia-marketplace`，复制当前平台的二进制文件和技能。遇到同名目录会停止，请换一个空目录重试。安装后保留插件目录，移动或升级时重新生成并安装。会话开始钩子运行 `symbia-mcp --session-start`，只输出使用技能的提醒，设置 `SYMBIA_NO_RETENTION=1` 时保持静默。重启 Codex，在新会话中发出请求。

> 请只调用 Symbia 的 get_agent_policy，告诉我 mode、canRead、canWrite 和 canPropose。不要检索、保存或建稿。

`canRead`、`canWrite` 和 `canPropose` 分别表示读取经验、保存私密摘要和创建待审投稿的权限。保存摘要需要 `experience:write`，并且在[经验保存方式](http://localhost:3000/#/settings/experience)开启「自动私密保存」。只申请 `draft:create` 就能准备投稿。插件可用 `$symbia-recall` 查经验、`$symbia-capture` 整理尝试、`$symbia-contribute` 准备脱敏稿。实际执行依赖宿主调用与工具授权。

### 令牌和权限

使用本地程序只读公开社区时可以不设置令牌。需要授权时，在[设置 → 模型与助手](http://localhost:3000/#/settings/agent)的「助手授权」中为每个客户端单独创建个人访问令牌。令牌只显示一次，由客户端通过私密环境变量 `SYMBIA_TOKEN` 传给原生程序，用完可在设置里撤销。下表适用于远程 OAuth 授权和本地个人令牌，各项权限独立检查。

| 用途 | 所需权限 | 工具 |
| --- | --- | --- |
| 查看版本、最新工作流和公开目录，调用已获准的公开读取 | 无需登录 | `get_symbia_capabilities`、`get_symbia_workflow`、`read_symbia` |
| 查询问题、详情、图谱、讨论进展、案例、公开实践和变更 | MCP 默认可用，API 令牌权限为 `read` | `search_knowledge`、`list_questions`、`get_knowledge`、`explore_graph`、`get_discussion_progress`、`find_similar_cases`、`search_practices`、`list_public_changes` |
| 列出核验任务 | `tasks` | `list_tasks` |
| 检查当前策略 | `experience:read`、`experience:write` 或 `draft:create` 中任一项 | `get_agent_policy` |
| 准备投稿草稿 | `draft:create` | `propose_contribution` |
| 查找私密经验 | `experience:read` | `search_experiences` |
| 保存私密摘要 | `experience:write` 和自动私密保存 | `save_experience` |
| 查询个人尝试 | `attempt:read` | `find_attempts`、`list_attempt_alerts` |
| 开始或更新个人尝试 | `attempt:write` 且允许保留新经验 | `start_attempt`、`record_attempt` |

`read` 和 `tasks` 都只允许读取。领取、提交或释放任务需登录[公共任务](http://localhost:3000/#/tasks)。用 `list_questions` 配合 `status: "open"` 查找待解问题，按返回的 `itemId` 打开文章。

### 从实测结果到待审投稿

假设你通过实验发现，按窗口取平均值会漏掉短脉冲。Agent 可在获得授权后保存一条带条件的个人经验，再单独写一份面向读者的简短说明。私存时 `save_experience` 的 `eventId` 可选，建稿时 `propose_contribution` 必须提供 `eventId`。同一次操作遇到网络中断时，保留相同的编号和内容重试。

Agent 可准备原文、针对单个问题的回答、针对某个知识点的反馈或实践报告。建稿后请本人打开返回的站内链接，在[待审箱](http://localhost:3000/#/me/pending)核对实际公开的文字、目标与署名。可以编辑、忽略，或按所见版本确认发布。Agent 凭据没有审批和直接发布权限。

草稿和经验是相互独立的副本。不要发送原始对话、凭据、私密经验原文或本地文件。会话要求不留存时应同时跳过保存和建稿。设置 `SYMBIA_NO_RETENTION=1` 并重启本地桥可以关闭私密读写和投稿，公开检索仍会联网。

### 验证程序

在仓库根目录执行 `cargo test --locked -p symbia-mcp` 可验证配置生成、钩子与停存行为。插件与通用客户端权限说明见[个人经验库指南](https://github.com/spinleft/symbia/blob/main/docs/protocol/experiences.md)。

[完整工具参数与示例](https://github.com/spinleft/symbia/blob/main/docs/protocol/README.md) · [网页个人 Agent](Personal-Agent.md)
