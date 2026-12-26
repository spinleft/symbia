//! One installation plan per host. All delivery formats use the same text.
use super::Host;

pub(super) struct Guide {
    pub text: String,
    pub skills: String,
    pub plugin: String,
}

pub(super) fn guide(host: &Host, site: &str) -> Guide {
    let id = host.id;
    let name = host.name;
    let endpoint = format!("{site}/mcp");
    let bundled = matches!(
        id,
        "qoder-cli" | "qoder-ide" | "codex" | "claude-code" | "gemini-cli" | "cursor"
    );
    let (install, test) = match id {
        "deepseek-harness" => (
            "优先用 Harness 的 MCP 管理器添加名为 symbia 的 Streamable HTTP 服务。仅静态组合才将 mcp-client.yaml 中的 @deepseek-ai/dsh-mcp-client 插件项合并到当前组合，保留已有 servers。只配置一次，无需另装同名插件。",
            "重载组合或新开会话，确认已发现技能及 mcp__symbia__search_knowledge 等工具。",
        ),
        "qoder-cli" => (
            "优先安装 plugin/ 内的 Qoder 插件。用该目录的实际绝对路径依次执行 qoder plugins validate <目录> 和 qoder plugins install <目录> --scope project。已有相同 MCP 或版本不支持插件时，按需只合并 settings.json 的 mcpServers.symbia 到 ~/.qoder/settings.json 并单独补齐技能。",
            "用 qoder plugins list --json、qoder mcp list 核对。需要时在交互界面运行 /plugins reload、/skills reload，再用 /skills 检查。",
        ),
        "qoder-ide" => (
            "在 Plugins 中通过 Create Plugin 从本地文件夹导入 plugin/，保留隐藏的 .qoder-plugin 和 .mcp.json。已有相同 MCP 或不能导入插件时，仅在 MCP 设置中按 mcp.json 补齐服务并安装缺失技能。",
            "重载 IDE 后在 Agent 模式核对 MCP 工具，在 / 菜单检查技能。",
        ),
        "workbuddy" => (
            "在「专家·技能·连接器 → 连接器」添加自定义 Streamable HTTP 连接器 symbia，配置见 mcp.json。使用远程连接器即可，不要再导入 stdio/ 本地开发模板。",
            "核对已启用的连接器和「已安装」技能。若无法操作界面，请把准备好的 ZIP 和具体点击路径交给我。",
        ),
        "codex" => (
            "优先使用包内 Codex 插件。在稳定的解压目录依次执行 codex plugin marketplace add ./marketplace 和 codex plugin add symbia@symbia-remote。保留 marketplace/。已有同址 MCP 或客户端不支持插件时，只补缺项，按 config.toml 合并 mcp_servers.symbia 并单独安装技能。",
            "用 codex mcp list 及插件和技能列表检查。必要时新开对话，使用实际注册的服务名登录。",
        ),
        "claude-code" => (
            "优先使用包内 Claude Code 插件。在稳定的解压目录依次执行 claude plugin validate ./marketplace、claude plugin marketplace add ./marketplace 和 claude plugin install symbia@symbia-remote --scope project。已有同址 MCP 或没有插件能力时，按需合并包内 .mcp.json 到项目根并单独补齐技能。",
            "在新会话用 /mcp 及 / 菜单核对服务和技能，插件技能名可能带命名空间。",
        ),
        "cursor" => (
            "本地插件可用时，将 plugin/ 内全部文件含 .cursor-plugin 复制到 ~/.cursor/plugins/local/symbia/。已有同址 MCP 或插件受限时，按需合并 mcp.json 到项目 .cursor/mcp.json 并单独补齐技能。不要再导入重复规则。",
            "重载窗口后在 Customize 或 MCP 设置中检查插件、技能和服务，注意插件的工具名称前缀。",
        ),
        "vscode-copilot" => (
            "使用 Copilot 内建 MCP 和 Agent Skills，无需另装插件。原生 Copilot 将 mcp-config.json 中 mcpServers.symbia 合并到项目根 .mcp.json；如使用 VS Code 工作区配置，则改用包内 .vscode/mcp.json 的 servers.symbia。先检测已有配置，只选宿主正在使用的一处。",
            "在命令面板的 MCP: List Servers 或当前宿主的 MCP 管理页检查服务，再检查技能列表。",
        ),
        "gemini-cli" => (
            "优先将 plugin/ 完整保存到名为 symbia 的目录，执行 gemini extensions install <该目录的实际绝对路径>。已有同址服务或无扩展支持时，按需将 settings.json 的 mcpServers.symbia 合并到项目 .gemini/settings.json，保留 httpUrl 并单独补齐技能。",
            "用 gemini extensions list、/mcp 和 /skills list 核对，必要时 /skills reload。",
        ),
        "openclaw" => (
            "使用目标 Agent 的内建 MCP 和技能加载器，无需另装插件。仅合并 openclaw.json 中的 mcp.servers.symbia 到当前网关配置，检查工具策略。不要修改其他 Agent、共享频道或全局安全策略。",
            "运行 openclaw mcp doctor symbia --probe 和 openclaw skills list，确认目标工作区可用。",
        ),
        "opencode" => (
            "使用 OpenCode V2 内建的 MCP 和技能发现机制，无需另装插件。先核对版本，将包内 opencode.json 中的 mcp.servers.symbia 合并到当前项目的同名配置。格式不匹配时按实际版本的配置规范处理。",
            "用 opencode mcp list 和 /mcps 核对，重载后检查项目技能。",
        ),
        "chatgpt" => (
            "在工作区允许的 ChatGPT 插件页面，通过「添加自定义 MCP 服务器」连接 symbia。若宿主支持安装本地 Agent Plugin，则优先使用完整插件，避免重复连接。没有管理权限时只准备可交给我或管理员操作的步骤，不要发布到市场。",
            "在新对话中启用该连接，核对工具和技能。仅连接了 MCP 时请明确指出尚未安装技能。",
        ),
        _ => unreachable!("host catalog must provide installation instructions"),
    };
    let skills = match id {
        "workbuddy" => format!(
            "分别下载 {site}/connect/skills/symbia-recall.zip 、{site}/connect/skills/symbia-capture.zip 和 {site}/connect/skills/symbia-contribute.zip 。在「技能 → 添加技能 → 上传技能」逐个导入原 ZIP。"
        ),
        "chatgpt" if site.starts_with("https://") =>
            "plugin/ 内含 plugin.json、mcp.json 和三份 Skill。请先核对工作区能否导入，若不能，请提供技能清单和所需的管理员操作。".into(),
        "chatgpt" =>
            "云端 ChatGPT 无法访问该本机地址。请找我提供可访问的 HTTPS 站点，并从该站点重新获取含 plugin/ 和三份 Skill 的接入包。不要自行暴露本地服务。".into(),
        _ => {
            let target = if id == "openclaw" { "目标 Agent 工作区的 skills" } else { host.skills };
            let condition = if bundled { "插件已包含三份 Skill。仅在单独安装时，" } else { "" };
            format!("{condition}将包内 skills/ 下三个子目录复制到 {target}，保留每个技能目录下的 SKILL.md，避免多套一层 skills。")
        }
    };
    let auth = "需要额外权限时，在同一连接上发起 OAuth，由我核对站点并确认，随后刷新工具列表。不要索取、展示或保存令牌，不要代签或绕过审批。";
    let local = if site.starts_with("http://") {
        "这是本机站点。先确认你能访问同一台机器，不能访问时请索要可达的站点或接入包，不要将 localhost 当作远程地址。"
    } else {
        ""
    };
    let text = format!(
        "请在我当前的 {name} 中直接安装并验证 Symbia。请只连接 {endpoint} 这一项 MCP 服务。{local}\n\n\
         1. 检查本机版本、已有的 symbia 服务、插件和技能。优先使用我提供的同站接入包，否则从 {site}/connect/kits/{id}.zip 下载。检查来源和清单，安全解压到独立目录，保留隐藏文件。备份要修改的配置，只合并缺项，遇到同名异址先问我。\n\
         2. {install}\n\
         3. {skills} 分别核对 symbia-recall（检索）、symbia-capture（记录经验）、symbia-contribute（拟写投稿）。插件已提供的组件不要重复注册，不执行包内脚本或自动启用可选钩子。\n\
         4. {auth} {test}实际调用 Symbia 的 search_knowledge，查询词为 Symbia，空结果也算成功。若 get_agent_policy 可用，再核对本次授权。测试不写入经验、不建稿、不发布，不上传聊天和工作区内容。\n\
         5. 分别报告 MCP、三份技能、插件和实测结果。宿主已内建的功能标记为内建。遇到必须由我操作的登录、导入、重载或确认，先完成其余步骤，再告诉我具体操作。不能验证的项目请标注待验证。"
    );
    Guide {
        text,
        skills,
        plugin: install.into(),
    }
}
