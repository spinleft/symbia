use super::*;
use Impact::*;
mod community;
mod governance;
mod proposals;

fn title(en: bool, area: &Area) -> &'static str {
    let t = |a, b| tr(en, a, b);
    match area {
        Area::Models => t("模型与额度", "Models & limits"),
        Area::Keys => t("接入助手", "Assistant access"),
        Area::Proposals(_) => t("投稿待审箱", "Review proposals"),
        Area::EditProposal(..) => t("编辑私密投稿", "Edit private proposal"),
        Area::Privacy => t("个人代理与隐私", "Agent & privacy"),
        Area::Ask => t("个人问答", "Personal chat"),
        Area::Create(_) => t("图文发布", "Create"),
        Area::PublicQuestion(_) | Area::PublicAnswer(..) => t("社区公开问答", "Public questions"),
        Area::Automation => t("项目与自动化", "Projects & rules"),
        Area::Attempts(..) => t("我的尝试", "Trials"),
        Area::Experiences(..) => t("私密经验", "Experiences"),
        Area::Alerts(_) => t("复验提醒", "Alerts"),
        Area::Interpret(_) => t("核对 AI 解读", "Check AI interpretation"),
        Area::Discussion(_) => t("条目操作", "Item actions"),
        Area::Tasks => t("协作任务", "Tasks"),
        Area::Moderation => t("社区治理", "Moderation"),
        Area::Practice(_) => t("公开实践", "Practice reports"),
    }
}
pub fn build(en: bool, area: &Area, data: &Snapshot) -> Sheet {
    let mut v = Sheet::new(en);
    let t = |a, b| tr(en, a, b);
    let state = &data.state;
    let result = &data.data;
    v.h(title(en, area));
    v.open(t("切换工作区", "Other tools"));
    v.html.push_str("<nav>");
    let mut tabs = vec![
        Area::Privacy,
        Area::Models,
        Area::Keys,
        Area::Proposals(String::new()),
        Area::Ask,
        Area::PublicQuestion(String::new()),
        Area::Create(Default::default()),
        Area::Automation,
        Area::Attempts(String::new(), 0),
        Area::Experiences(String::new(), 0, String::new()),
        Area::Alerts(String::new()),
        Area::Practice(0),
        Area::Tasks,
    ];
    if state["user"]["role"] == "admin" {
        tabs.push(Area::Moderation);
    }
    for tab in tabs {
        v.goto(title(en, &tab), tab);
    }
    v.html.push_str("</nav>");
    v.end();
    match area {
        Area::Models => models(&mut v, state),
        Area::Keys => keys(&mut v, state),
        Area::Proposals(focus) => proposals::render(&mut v, state, result, focus),
        Area::EditProposal(id, revision) => proposals::edit(&mut v, state, result, id, *revision),
        Area::Privacy => {
            v.p("hint",t("允许主动检索和私存时，助手仍须分别获授读取和写入权限，且只能访问指定空间。关闭保存会暂停自动化并取消等待中的任务。","Proactive retrieval and saving each require separate access to the selected space. Turning off storage pauses automation and cancels queued jobs."));
            v.p("notice",t("助手可独立申请创建投稿草稿。所有投稿都需要你逐份核对并确认后才会公开。","Assistants need separate permission to propose drafts. Each proposal stays private until you review and publish it."));
            v.goto(
                t("前往投稿待审箱", "Open proposal inbox"),
                Area::Proposals(String::new()),
            );
            v.start(t("经验保存方式", "Experience storage"));
            v.select(
                "mode",
                t("保存方式", "Mode"),
                &[
                    ("off", t("关闭", "Off")),
                    (
                        "private",
                        t("允许主动检索和私存", "Allow proactive retrieval and saving"),
                    ),
                    ("manual", t("手动保存", "Manual")),
                ],
                s(state, "experienceMode"),
                true,
            );
            v.job(
                t("检查保存方式", "Review storage"),
                Access,
                Op::Mode,
                "",
                json!({}),
                t("修改个人隐私设置", "Change privacy settings"),
            );
            if state["githubReady"] == true {
                v.p("notice", Public.warning(en));
                v.link(
                    "/api/v1/auth/github",
                    t("使用 GitHub 登录", "Sign in using GitHub"),
                );
            }
            v.quick(
                t("注销当前会话", "Sign out"),
                Access,
                Op::Logout,
                "",
                json!({}),
                s(&state["user"], "name"),
            );
        }
        Area::Ask => ask(&mut v, state, &[], None),
        Area::Automation => automation(&mut v, state, result),
        Area::Create(_)
        | Area::PublicQuestion(_)
        | Area::PublicAnswer(..)
        | Area::Practice(_)
        | Area::Attempts(..)
        | Area::Experiences(..)
        | Area::Alerts(_)
        | Area::Interpret(_)
        | Area::Discussion(_) => community::render(&mut v, area, state, result),
        _ => governance::render(&mut v, area, state, result),
    }
    v
}
fn reservation(state: &V, c: &V) -> f64 {
    c["reservation"]
        .as_f64()
        .or_else(|| {
            a(state, "modelProviders")
                .iter()
                .find(|p| p["id"] == c["provider"])
                .and_then(|p| p["maxCost"].as_f64())
        })
        .unwrap_or_default()
}
fn models(v: &mut Sheet, state: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.p("notice",t("仅允许站点配置的服务商。密钥会提交给本站保存，不在预览、链接或本地存储中显示。","Only configured providers are allowed. Credentials go to this instance and are omitted from previews, URLs and browser storage."));
    for c in a(state, "connections") {
        let id = s(c, "id");
        let name = s(c, "name");
        let context = format!(
            "{} · {} · {} {} / {} {}",
            name,
            s(c, "host"),
            t("本月已用", "This month"),
            number(c, "spent"),
            number(c, "monthlyLimit"),
            c["unit"].as_str().unwrap_or("USD")
        );
        v.h(&context);
        v.p(
            "hint",
            &a(c, "models")
                .iter()
                .filter_map(V::as_str)
                .collect::<Vec<_>>()
                .join(" · "),
        );
        let reserve = reservation(state, c);
        if reserve > 0.0 {
            v.p(
                "hint",
                &format!(
                    "{} {reserve} {}",
                    t("单次预留", "Reserved per call"),
                    c["unit"].as_str().unwrap_or("USD")
                ),
            );
            if c["monthlyLimit"].as_f64().is_some_and(|limit| {
                limit + 1e-10 < c["spent"].as_f64().unwrap_or_default() + reserve
            }) {
                v.p(
                    "notice",
                    t(
                        "本月剩余额度不足一次调用。",
                        "Insufficient budget for another request this month.",
                    ),
                );
            }
        }
        if c["managed"] == true && id == "personal-deepseek" {
            v.start(t("调整个人额度", "Adjust personal limit"));
            v.num(
                "monthlyLimit",
                t("每月 Token 上限", "Monthly token limit"),
                &number(c, "monthlyLimit"),
                &reserve.max(1.0).to_string(),
                &number(c, "maxMonthlyLimit"),
            );
            v.check(
                "enabled",
                t("允许模型消费此额度", "Allow spending within this limit"),
                c["ready"] == true,
            );
            v.job(
                t("核对额度与授权", "Review budget and access"),
                Cost,
                Op::Budget,
                "",
                json!({"settingsVersion":c["settingsVersion"]}),
                &context,
            );
        } else if id != "demo" {
            v.quick(
                t("断开模型连接", "Disconnect model"),
                Remove,
                Op::Disconnect,
                id,
                json!({}),
                &context,
            );
        }
    }
    if a(state, "connections").is_empty() {
        v.p("hint", t("暂无可用连接。", "No active connections."));
    }
    for p in a(state, "modelProviders") {
        let reserve = p["maxCost"].as_f64().unwrap_or_default();
        let name = format!(
            "{} · {} · {} {reserve} USD",
            s(p, "name"),
            s(p, "endpoint"),
            t("单次预留", "Reserved per call")
        );
        v.open(&format!("{} · {name}", t("新增连接", "New connection")));
        v.start(&name);
        v.field("name", t("连接名称", "Connection name"), "", 60, true);
        v.field(
            "key",
            t("服务商 API 密钥", "Provider API key"),
            "",
            2048,
            true,
        );
        v.num(
            "monthlyLimit",
            t("每月美元上限", "Monthly USD limit"),
            "",
            &format!("{:?}", reserve.max(0.01)),
            "10000",
        );
        v.job(
            t("核对新连接", "Review connection"),
            Cost,
            Op::AddConnection,
            "",
            json!({"provider":p["id"]}),
            &name,
        );
        v.end();
    }
    if state["modelsEnabled"] == true && state["demo"] != true {
        v.link(
            "/api/v1/auth/openrouter",
            t("通过 OpenRouter 授权", "Authorize via OpenRouter"),
        );
    }
}
fn keys(v: &mut Sheet, state: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    if let Some(url) = state["mcpResource"].as_str() {
        v.p(
            "hint",
            t(
                "在助手中添加此远程 MCP 地址，并在本站完成授权。",
                "Add this remote MCP URL to your assistant and authorize here.",
            ),
        );
        v.p("value", url);
    }
    v.link(
        "/connect",
        t(
            "选择 Agent、下载配置并自检",
            "Choose an agent, get setup files and test the connection",
        ),
    );
    v.p("hint",t("通过客户端的机密管理功能提供 SYMBIA_TOKEN，避免在命令行、聊天或公开仓库中保存。","Use the assistant’s secret store for SYMBIA_TOKEN. Keep tokens out of commands, chats and public repositories."));
    v.start(t("创建访问令牌", "New access token"));
    v.field(
        "name",
        t("设备或助手名称", "Device or assistant"),
        "",
        60,
        true,
    );
    v.space("personal", true);
    v.p("hint",t("同一账号下，使用同一空间名的连接可按各自权限共享私密经验。建议使用不含项目名或路径的代号。","Connections on this account can share experiences in the same space, subject to individual permissions. Avoid project names or file paths."));
    v.p("notice",t("创建草稿会把助手整理的稿件上传到本站的私人待审箱。此权限不读取私密经验，也不能代你发布。","Draft access lets the assistant upload a proposal to your private inbox on this site. It does not grant access to private experiences or publication."));
    v.flags(
        "scopes",
        t("仅选择必要权限", "Choose only the access needed"),
        &[
            ("read", t("读取公开内容", "Public read")),
            (
                "draft:create",
                t("创建私密投稿草稿", "Create private proposals"),
            ),
            ("tasks", t("读取任务", "Read tasks")),
            (
                "experience:read",
                t("读取私密经验", "Read private experiences"),
            ),
            (
                "experience:write",
                t("写入私密经验", "Write private experiences"),
            ),
            ("attempt:read", t("读取尝试", "Read trials")),
            ("attempt:write", t("写入尝试", "Write trials")),
        ],
        &V::Null,
    );
    v.job(
        t("核对令牌权限", "Review token scopes"),
        Access,
        Op::AddToken,
        "",
        json!({}),
        t(
            "持有者将能以你的身份使用所选权限。",
            "The holder can act as you with these permissions.",
        ),
    );
    for key in a(state, "tokens") {
        let label = format!(
            "{} · {} · {} · {}",
            s(key, "name"),
            s(key, "space"),
            a(key, "scopes")
                .iter()
                .filter_map(V::as_str)
                .collect::<Vec<_>>()
                .join(", "),
            s(key, "expiresAt")
        );
        v.quick(
            t("撤销授权", "Revoke access"),
            Remove,
            Op::RevokeToken,
            s(key, "id"),
            json!({}),
            &label,
        );
    }
}
fn model(v: &mut Sheet, c: &V) {
    let opts = a(c, "models")
        .iter()
        .filter_map(V::as_str)
        .map(|m| (m, m))
        .collect::<Vec<_>>();
    v.select("model", tr(v.en, "模型", "Model"), &opts, "", true);
}
fn ask(v: &mut Sheet, state: &V, history: &[V], connection: Option<&str>) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.p("notice",t("消息与选定上下文会交给所选模型，可能产生费用。临时问答默认开启，不自动保存或发布。","The chosen model receives the message and selected context. Charges may apply. Temporary mode prevents automatic saving or publication."));
    let mut count = 0;
    for c in a(state, "connections")
        .iter()
        .filter(|c| c["ready"] == true && connection.is_none_or(|id| c["id"] == id))
    {
        count += 1;
        let name = format!("{} · {}", s(c, "name"), s(c, "host"));
        v.start(&name);
        model(v, c);
        v.field("message", t("你的问题", "Your question"), "", 6000, true);
        let items = a(state, "items")
            .iter()
            .map(|i| (s(i, "id"), s(i, "title")))
            .collect::<Vec<_>>();
        v.select(
            "itemId",
            t("关联公开条目（可选）", "Public context (optional)"),
            &items,
            "",
            false,
        );
        v.select(
            "_mode",
            t("发送与保存范围", "Send and save"),
            &[
                ("temporary", t("临时，不保存", "Temporary, no saving")),
                (
                    "experience",
                    t(
                        "检索并发送相关私密经验",
                        "Retrieve and send related private experiences",
                    ),
                ),
                (
                    "normal",
                    t("使用当前隐私设置", "Follow current privacy settings"),
                ),
            ],
            "temporary",
            true,
        );
        let mut input = json!({"connectionId":c["id"],"history":history});
        if let Some(version) = c.get("settingsVersion") {
            input["settingsVersion"] = version.clone();
        }
        v.job(
            t("核对发送范围与费用", "Review message and usage"),
            Cost,
            Op::Ask,
            "",
            input,
            &format!(
                "{name} · {} {} / {} {}",
                t("本月用量", "Monthly usage"),
                number(c, "spent"),
                number(c, "monthlyLimit"),
                c["unit"].as_str().unwrap_or("USD")
            ),
        );
    }
    if count == 0 {
        v.p(
            "hint",
            t(
                "先连接个人模型并授权额度。",
                "Connect a model and authorize a budget first.",
            ),
        );
    }
    v.goto(title(en, &Area::Models), Area::Models);
}
fn automation(v: &mut Sheet, state: &V, d: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    if d["enabled"] != true {
        v.p(
            "warning",
            t(
                "实例未启用自动化执行。",
                "Automation is disabled on this instance.",
            ),
        );
    }
    v.start(t("新建项目", "New project"));
    v.field("name", t("项目名称", "Project name"), "", 80, true);
    v.job(
        t("核对项目", "Review project"),
        Private,
        Op::AddProject,
        "",
        json!({}),
        "",
    );
    for p in a(d, "projects") {
        let project = s(p, "name");
        let id = s(p, "id");
        v.open(project);
        for source in a(p, "sources") {
            v.p(
                "line",
                &format!(
                    "{}\n{}\n{}",
                    s(source, "title"),
                    s(source, "body"),
                    s(source, "expiresAt")
                ),
            );
            v.quick(
                t("移除资料", "Remove source"),
                Remove,
                Op::RemoveSource,
                s(source, "id"),
                json!({}),
                s(source, "title"),
            );
        }
        let warning = format!(
            "{} · {}",
            project,
            t(
                "加入资料可能立即触发既有规则并将项目资料发送给模型。",
                "Adding material can immediately send project data to models under existing rules."
            )
        );
        v.start(t("添加项目资料", "Add project material"));
        v.select(
            "kind",
            t("资料类型", "Source type"),
            &[
                ("step", t("操作记录", "Step")),
                ("chat", t("对话摘要", "Chat summary")),
            ],
            "step",
            true,
        );
        v.field("title", t("资料标题", "Source title"), "", 140, true);
        v.field("body", t("资料正文", "Source body"), "", 2000, true);
        v.date(t("资料到期时间", "Material expiry"));
        v.job(
            t("核对资料和发送权限", "Review source access"),
            Cost,
            Op::AddSource,
            id,
            json!({"confirmed":true}),
            &warning,
        );
        v.start(t("加入私密经验", "Link private entry"));
        v.field(
            "experienceId",
            t("私密经验编号", "Private entry ID"),
            "",
            100,
            true,
        );
        v.job(
            t("核对经验关联", "Review linked entry"),
            Cost,
            Op::AddSource,
            id,
            json!({"kind":"experience"}),
            &warning,
        );
        for c in a(state, "connections")
            .iter()
            .filter(|c| c["ready"] == true)
        {
            let unit = c["unit"].as_str().unwrap_or("usd");
            let ctx = format!("{project} · {} · {unit}", s(c, "name"));
            v.start(&format!("{} · {}", t("新增规则", "New rule"), s(c, "name")));
            model(v, c);
            v.select(
                "action",
                t("规则用途", "Rule action"),
                &[
                    ("post", t("发帖草稿", "Post draft")),
                    ("weekly", t("每周回顾", "Weekly review")),
                    ("summary", t("摘要", "Summary")),
                    ("merge", t("合并", "Merge")),
                ],
                "",
                true,
            );
            v.num(
                "monthlyLimit",
                &format!("{} ({unit})", t("每月上限", "Monthly limit")),
                "",
                if unit == "tokens" { "1" } else { "0.000001" },
                if unit == "tokens" {
                    "9007199254740991"
                } else {
                    "10000"
                },
            );
            v.field(
                "timeZone",
                t("时区", "Time zone"),
                "Asia/Shanghai",
                100,
                true,
            );
            v.date(t("规则到期时间", "Rule expiry"));
            v.job(
                t("预演规则", "Preview rule"),
                Preview,
                Op::Preview,
                "",
                json!({"projectId":id,"connectionId":c["id"],"unit":unit}),
                &ctx,
            );
        }
        v.quick(
            t("删除项目", "Delete project"),
            Remove,
            Op::RemoveProject,
            id,
            json!({}),
            project,
        );
        v.end();
    }
    for rule in a(d, "rules") {
        let id = s(rule, "id");
        let paused = rule["paused"] == true;
        let project = a(d, "projects")
            .iter()
            .find(|p| p["id"] == rule["projectId"])
            .map(|p| s(p, "name"))
            .unwrap_or("—");
        let label = format!(
            "{} · {} · {} · {} / {} {} · {}",
            project,
            s(rule, "action"),
            s(rule, "model"),
            number(rule, "spent"),
            number(rule, "monthlyLimit"),
            s(rule, "unit"),
            s(rule, "expiresAt")
        );
        v.open(&label);
        if paused {
            v.quick(
                t("恢复自动化", "Resume automation"),
                Cost,
                Op::Pause,
                id,
                json!({"paused":false}),
                &label,
            );
        } else {
            v.quick(
                t("暂停自动化", "Pause automation"),
                Private,
                Op::Pause,
                id,
                json!({"paused":true}),
                &label,
            );
        }
        v.quick(
            t("删除规则", "Delete rule"),
            Remove,
            Op::RemoveRule,
            id,
            json!({}),
            &label,
        );
        v.end();
    }
    for j in a(d, "jobs").iter().filter(|j| j["status"] == "failed") {
        let note = format!(
            "{} · {} · {}",
            s(j, "trigger"),
            s(j, "createdAt"),
            s(j, "error")
        );
        v.quick(
            t("重试任务", "Retry job"),
            Cost,
            Op::Retry,
            s(j, "id"),
            json!({}),
            &note,
        );
    }
    for draft in a(d, "drafts") {
        let id = s(draft, "id");
        let rev = &draft["revision"];
        let name = s(draft, "title");
        v.open(&format!("{name} · v{rev} · {}", s(draft, "status")));
        v.p("line", s(draft, "body"));
        if draft["status"] == "pending" {
            v.start(t("修改私密版本", "Edit private revision"));
            v.field("title", t("标题", "Title"), name, 180, true);
            v.field("body", t("正文", "Body"), s(draft, "body"), 12000, true);
            v.job(
                t("核对修改", "Review edits"),
                Private,
                Op::ReviewDraft,
                id,
                json!({"action":"edit","revision":rev}),
                name,
            );
            let post = draft["action"] == "post";
            v.start(t("审核已保存版本", "Review saved revision"));
            let context = format!("{name}\n\n{}", s(draft, "body"));
            v.job(
                if post {
                    t("预览公开帖子", "Preview public post")
                } else {
                    t("预览私密经验", "Preview private entry")
                },
                if post { Public } else { Private },
                Op::ReviewDraft,
                id,
                json!({"action":"approve","revision":rev,"confirmed":true}),
                &context,
            );
            v.quick(
                t("忽略草稿", "Ignore draft"),
                Private,
                Op::ReviewDraft,
                id,
                json!({"action":"ignore","revision":rev}),
                name,
            );
        }
        v.quick(
            t("删除草稿", "Delete draft"),
            Remove,
            Op::RemoveDraft,
            id,
            json!({}),
            name,
        );
        v.end();
    }
}
pub fn receipt(en: bool, area: &Area, state: &V, plan: &Plan, v: V) -> Sheet {
    let mut sheet = Sheet::new(en);
    let t = |a, b| tr(en, a, b);
    sheet.h(t("操作已完成", "Completed"));
    if plan.change.op == Op::ReviewProposal {
        match s(&v, "status") {
            "pending" => sheet.p(
                "notice",
                t(
                    "修改已私密保存。请重新核对新版本，再决定是否公开。",
                    "Edits saved privately. Review the new revision before publishing.",
                ),
            ),
            "ignored" => sheet.p(
                "notice",
                t(
                    "已忽略这份投稿，未公开。",
                    "Proposal ignored. Nothing was published.",
                ),
            ),
            "approved" => sheet.p(
                "notice",
                t(
                    "已公开你核对的版本。",
                    "The reviewed revision is now public.",
                ),
            ),
            _ => {}
        }
        if let Some(id) = v["practiceId"].as_str().filter(|id| safe_id(id)) {
            sheet.link(
                &format!("/p/{id}"),
                t("查看公开实践", "View practice report"),
            );
        }
    }
    if let Some(token) = v["token"].as_str() {
        sheet.p(
            "warning",
            t(
                "此凭据仅显示一次。请立即妥善保存，不要公开。",
                "Save this credential securely now. It is shown only once.",
            ),
        );
        sheet.p("value", token);
    }
    if plan.change.op == Op::Create && !a(&plan.change.input, "questions").is_empty() {
        if let Some(id) = v["item"]["id"].as_str() {
            sheet.p(
                "notice",
                t(
                    "问题已公开，尚未申请模型解答。",
                    "The question is public. No answer has been requested.",
                ),
            );
            sheet.goto(
                t("核对并申请公开解答", "Review and request an answer"),
                Area::PublicAnswer(id.into(), None),
            );
        }
    }
    if plan.change.op == Op::PublicAnswer {
        sheet.show(&v["answer"]);
    }
    if plan.change.op == Op::Ask {
        sheet.p("value", s(&v, "answer"));
        if v["experienceSaved"] == true {
            sheet.p("hint", t("已保存私密经验摘要。", "Private summary saved."));
        }
        for source in a(&v, "sources") {
            sheet.p("hint", s(source, "title"));
        }
        if !s(&v, "draft").is_empty() {
            sheet.start(t("整理为公开问题", "Prepare a public question"));
            sheet.field(
                "question0",
                t("公开问题", "Public question"),
                s(&v, "draft"),
                500,
                true,
            );
            sheet.field("body", t("补充说明", "Context"), "", 1200, false);
            sheet.job(
                t("预览公开问题", "Preview public question"),
                Public,
                Op::Create,
                "",
                json!({}),
                "",
            );
        }
        let input = &plan.change.input;
        let mut messages = a(input, "history").to_vec();
        messages.push(json!({"role":"user","content":input["message"]}));
        messages.push(json!({"role":"assistant","content":s(&v,"answer").chars().take(3000).collect::<String>()}));
        sheet.open(t("携带对话继续提问", "Continue with previous messages"));
        ask(
            &mut sheet,
            state,
            &messages[messages.len().saturating_sub(20)..],
            input["connectionId"].as_str(),
        );
        sheet.end();
    }
    for id in [v["item"]["id"].as_str(), v["itemId"].as_str()]
        .into_iter()
        .flatten()
    {
        if safe_id(id) {
            let anchor = v["commentId"]
                .as_str()
                .filter(|id| safe_id(id))
                .map(|id| format!("#c-{id}"))
                .unwrap_or_default();
            sheet.link(
                &format!("/i/{id}{anchor}"),
                t("查看公开条目", "View public item"),
            );
        }
    }
    if v["duplicate"] == true {
        sheet.p(
            "hint",
            t("已有相同记录。", "An identical entry already exists."),
        );
    }
    let next = match area {
        Area::EditProposal(id, _) => Area::Proposals(id.clone()),
        Area::Proposals(_) => Area::Proposals(String::new()),
        _ => area.clone(),
    };
    sheet.goto(t("刷新工作区", "Refresh workspace"), next);
    sheet
}
fn safe_id(id: &str) -> bool {
    !id.is_empty()
        && id
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'-' | b'_'))
}
