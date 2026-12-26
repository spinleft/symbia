//! Anonymous projections only. This module never resolves browser identity,
//! wakes queues or embeds the client store. Dynamic content is escaped here.
use super::*;
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd, html};
use std::fmt::Write;
use symbia_postgres as pg;

fn esc(x: &str) -> String {
    x.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn raw<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn field(v: &Value, k: &str) -> String {
    esc(raw(v, k))
}
fn segment(id: &str) -> String {
    percent_encoding::utf8_percent_encode(id, percent_encoding::NON_ALPHANUMERIC)
        .to_string()
        .replace("%2D", "-")
        .replace("%5F", "_")
}
fn array<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
fn md(text: &str) -> String {
    let mut out = String::new();
    let mut links = Vec::new();
    let events = Parser::new_ext(text, Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH)
        .filter(|event| match event {
            Event::Html(_)
            | Event::InlineHtml(_)
            | Event::Start(Tag::Image { .. })
            | Event::End(TagEnd::Image) => false,
            Event::Start(Tag::Link { dest_url, .. }) => {
                let valid = (dest_url.starts_with('/')
                    && !dest_url.starts_with("//")
                    && !dest_url.contains('\\'))
                    || dest_url.starts_with('#')
                    || url::Url::parse(dest_url)
                        .is_ok_and(|u| matches!(u.scheme(), "https" | "http" | "mailto"));
                links.push(valid);
                valid
            }
            Event::End(TagEnd::Link) => links.pop().unwrap_or(false),
            _ => true,
        });
    html::push_html(&mut out, events);
    out
}
pub fn shell(site: &Site, path: &str, title: &str, body: &str, found: bool) -> String {
    let title = esc(title);
    let canonical = if body.starts_with("<section data-workspace>") {
        r#"<meta name="robots" content="noindex,nofollow">"#.into()
    } else if found {
        format!(
            r#"<link rel="canonical" href="{}{}"><meta property="og:title" content="{title}"><meta name="description" content="{title} · 共栖社区公开记录">"#,
            esc(&site.origin),
            esc(path)
        )
    } else {
        String::new()
    };
    // Connection setup also works without WebAssembly and never loads the
    // authenticated workspace. Keep the server-rendered guide for no-script.
    let interactive = if path.trim_matches('/') == "connect" && !site.readonly {
        r#"<link rel="stylesheet" href="/connect/setup.css"><script type="module" src="/connect/setup.js"></script>"#.to_owned()
    } else if site.gpui
        && found
        && !matches!(path.trim_matches('/'), "about" | "privacy" | "connect")
        && let Some(bundle) = site.bundle.as_deref()
    {
        format!(
            r#"<button id="symbia-interactive" hidden>交互版</button><script type="module" src="/gpui/{bundle}/reader.js"></script>"#
        )
    } else {
        String::new()
    };
    let account = if site.readonly {
        ""
    } else {
        r#"<a href="/new">发布</a><a href="/saved">个人空间</a><a href="/connect">连接 Agent</a>"#
    };
    format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1,viewport-fit=cover,interactive-widget=resizes-content"><link rel="icon" href="/mark.svg"><title>{title} · 共栖 Symbia</title>{canonical}<style>{}</style></head>
    <body><main><header><a href="/" class="brand"><img src="/mark.svg" alt="" width="35" height="35">共栖 <small>Symbia</small></a><nav aria-label="社区"><a href="/explore">知识图谱</a><a href="/knowledge">知识</a><a href="/questions">问题</a><a href="/practices">实践</a>{account}</nav>
    <form method="get" action="/search"><input aria-label="搜索社区" maxlength="240" name="q" placeholder="搜索社区"><button>搜索</button></form></header>
    <h1>{title}</h1>{interactive}{body}<footer><nav aria-label="更多"><a href="/">浏览社区</a><a href="/explore">探索关联</a><a href="/tasks">任务</a><a href="/about">关于共栖</a><a href="/privacy">隐私</a></nav></footer></main></body></html>"#,
        include_str!("reader.css")
    )
}
fn github(site: &Site) -> bool {
    !site.readonly && !site.demo && env_set("GITHUB_CLIENT_ID") && env_set("GITHUB_CLIENT_SECRET")
}
/// No account or query text is copied into this document. Opening a bookmarked
/// form cannot leak a previous session while the interactive client loads.
pub fn workspace(site: &Site, route: &str) -> Option<(&'static str, String)> {
    let (title, help) = match route {
        "new" => (
            "发布内容",
            "公开内容会由社区 AI 分析、建立关联并用于回答和推荐。提交前请检查图片和引用中是否含有个人信息。",
        ),
        "ask" => (
            "社区公开问答",
            "问题、补充条件、身份和解答都会公开。发布问题和申请解答分开确认。需要私下讨论时请选择个人助手。",
        ),
        "saved" => ("我的收藏", "查看收藏的公开条目和关注的作者。"),
        "attempts" => (
            "我的尝试",
            "记录版本、步骤与结果，也可订阅方法更新后的复验提醒。",
        ),
        "proposals" => (
            "投稿待审箱",
            "Agent 准备的稿件仅本人可见。请逐条核对内容和目标，确认后才会公开。",
        ),
        "experiences" => (
            "个人经验",
            "检索和管理私密经验。只有另行确认的内容会写入公开实践。",
        ),
        "agent" => (
            "个人助手",
            "使用本人授权的模型与额度。发送前请核对提供商、私密资料和保存方式。",
        ),
        "automations" => (
            "自动化与草稿",
            "管理项目资料、规则和任务。对外发布前可检查和修改生成的草稿。",
        ),
        "notifications" => ("通知", "查看与你有关的回复、变更和提醒。"),
        "settings" => (
            "设置与模型连接",
            "管理模型连接与预算、个人代理、保存方式和助手访问令牌。",
        ),
        "admin" => ("社区管理", "管理人员可处理举报、纠错与审核。"),
        _ => return None,
    };
    let login = if site.demo {
        "此为本机演示。可在个人代理与隐私设置中切换演示身份。"
    } else if github(site) {
        r#"首次授权将创建社区账号。所有公开内容都会参与社区 AI 知识图谱，私人资料不会自动公开。<a href="/api/v1/auth/github" target="_blank" rel="noreferrer">在新标签页通过 GitHub 登录</a>，完成后刷新本页。"#
    } else {
        "此实例尚未配置 GitHub 登录。"
    };
    let availability = if site.gpui && site.bundle.is_some() {
        "工作台需要浏览器支持脚本与 WebAssembly。加载失败时可继续浏览公开内容，或重新打开本页。"
    } else {
        "此实例未启用交互工作台。你仍可浏览和搜索公开内容，或查阅助手接入指南。"
    };
    Some((
        title,
        format!(
            r#"<section data-workspace><h2>个人工作台</h2><p>{help}</p><p>{login}</p><p class="muted">{availability}</p>
<nav aria-label="公开阅读"><a href="/questions">浏览公开问题</a><a href="/practices">查看公开实践</a><a href="/connect">连接 Agent</a></nav></section>
<section><h2>工作区导航</h2><nav class="workspace-links"><a href="/new">撰写内容</a><a href="/ask">公开提问</a><a href="/agent">个人助手</a><a href="/saved">收藏</a><a href="/attempts">尝试</a><a href="/experiences">经验</a><a href="/proposals">投稿待审箱</a><a href="/automations">自动化</a><a href="/notifications">通知</a><a href="/settings">模型与设置</a><a href="/settings#mcp-tokens">助手授权</a><a href="/settings#experience-mode">保存方式</a><a href="/admin">社区管理</a></nav></section>"#
        ),
    ))
}
pub fn connect(site: &Site) -> String {
    if site.readonly {
        return r#"<section><p>此实例以只读模式运行，未提供助手授权、远程 MCP 或个人工作台。</p><a href="/explore">浏览公开内容</a></section>"#.into();
    }
    let origin = esc(&site.origin);
    format!(
        r#"<section data-workspace>{wizard}<p data-manual>在助手发起的授权页核对站点和权限。授权后，助手可能将检索到的资料发送给它使用的模型服务。</p>
<nav><a href="/settings#mcp-tokens">管理助手授权</a><a href="/settings#experience-mode">设置保存方式</a></nav></section>
<section><details data-address open><summary>Symbia 服务地址</summary>
<p>在支持 Streamable HTTP 的助手中添加名为 symbia 的服务。需要更多权限时，在同一连接上完成 OAuth 授权。</p>
<pre tabindex="0"><code>{origin}/mcp</code></pre>
<a href="/connect/prompts.md" download>下载各 Agent 安装提示词</a></details></section>
<section><details id="local"><summary>高级设置 · 本地客户端与离线配置</summary><p>仅在需要本地 stdio 桥时使用。请勿与已有的远程连接重复安装。在助手所在的电脑上，从 Symbia 源码根目录构建 <code>symbia-mcp</code>。</p>
<pre tabindex="0"><code>cargo build --locked --release -p symbia-mcp</code></pre>
<p>在助手中选择 stdio，将启动程序设为 <code>target/release/symbia-mcp</code> 的绝对路径。Windows 使用 <code>symbia-mcp.exe</code>。将环境变量 <code>SYMBIA_URL</code> 设为本实例地址。</p>
<pre tabindex="0"><code>{origin}</code></pre>
<p>先不配置令牌，列出工具后用 <code>search_knowledge</code> 检索公开内容。需要个人工具时，通过客户端的机密管理功能传入 <code>SYMBIA_TOKEN</code>。不要粘贴到聊天或提交到仓库。</p>
<p>需要个人尝试工具时添加启动参数 <code>--attempts</code>。不同 Agent 可以通过单独授权共享同一经验空间。临时会话可设置 <code>SYMBIA_NO_RETENTION=1</code>，助手自身及模型服务的留存规则仍需单独检查。</p>
<h3>安装 Codex 本地插件</h3>
<p>在空目录中运行已校验的 Rust 程序，检查新生成的本地插件及配置后再安装。Windows 可使用程序的完整路径。</p>
<pre tabindex="0"><code>symbia-mcp --prepare-plugin
codex plugin marketplace add ./symbia-marketplace
codex plugin add symbia@symbia-local</code></pre>
<p>请保留该程序的安装路径，并为助手单独配置 <code>SYMBIA_URL</code> 和按需授权的 <code>SYMBIA_TOKEN</code>。授权连接先用 <code>get_agent_policy</code> 检查权限。只有开启自动私存才允许保存个人经验。授予 <code>draft:create</code> 可以提交脱敏稿件，需本人在 <a href="/proposals">投稿待审箱</a> 确认发布。</p>
<p>为其他客户端准备配置时，在新目录中运行以下命令，按 symbia-clients 下的 INSTALL.md 操作。</p>
<pre tabindex="0"><code>symbia-mcp --prepare-clients {origin}</code></pre></details></section>"#,
        wizard = include_str!("connect.html")
    )
}
pub fn consent(site: &Site) -> String {
    format!(
        r#"<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex,nofollow"><title>授权 MCP 客户端 · 共栖</title><style>{}</style></head><body>
<main data-issuer="{}/oauth"><header><a href="/" class="brand">共栖 · Symbia</a><a href="/settings#mcp-tokens" target="_blank" rel="noreferrer">管理授权</a></header>
<h1>授权 MCP 客户端</h1><p id="notice" role="status">正在检查登录状态和请求有效期…</p>
<noscript>授权需要浏览器脚本。未授予任何权限。</noscript>
<section hidden id="details"><h2 id="client"></h2><p id="account"></p><p id="destination"></p><p id="duration"></p>
<p>请核实客户端名称和回调地址。客户端可能向其模型服务商发送读取的内容。请仅勾选本次需要的权限。</p>
<form id="decision"><fieldset><legend>允许使用的权限</legend></fieldset><label id="space-row" hidden>个人经验空间 <input id="space" value="personal" maxlength="40" pattern="[a-zA-Z0-9_\-]+" required></label>
<button type="submit" disabled>确认允许</button><button type="button" id="deny">拒绝</button></form></section>
<p id="login" hidden>首次授权将创建社区账号。所有公开内容都会参与社区 AI 知识图谱，私人资料不会自动公开。<a href="/api/v1/auth/github" target="_blank" rel="noreferrer">在新标签页登录</a>　<button id="retry">登录后重新检查</button></p>
</main><script type="module" src="/gpui/consent.js"></script></body></html>"#,
        include_str!("reader.css"),
        esc(&site.origin)
    )
}
fn link(v: &Value) -> String {
    format!(
        r#"<a href="/i/{}">{}</a>"#,
        segment(raw(v, "id")),
        field(v, "title")
    )
}
fn cards(rows: &[Value]) -> String {
    let mut out = String::new();
    for v in rows {
        let _ = write!(
            out,
            r#"<article><h3>{}</h3><small>v{} · {}</small><p>{}</p></article>"#,
            link(v),
            v["version"].as_i64().unwrap_or_default(),
            field(v, "status"),
            field(v, "conditions")
        );
    }
    if out.is_empty() {
        out.push_str("<p>暂无公开内容</p>");
    }
    out
}
fn practice(p: &Value) -> String {
    let e = &p["entry"];
    let mut out = format!(
        r#"<article><h3><a href="/p/{}">{}</a></h3><small>{} · {}</small>{}<p>{}</p>"#,
        segment(raw(p, "id")),
        field(e, "title"),
        field(p, "author"),
        field(e, "outcome"),
        md(raw(e, "summary")),
        field(e, "conditions")
    );
    for step in array(&e["details"], "steps") {
        let _ = write!(
            out,
            "<p>{} → {}</p>",
            field(step, "action"),
            field(step, "observation")
        );
    }
    for l in array(p, "links") {
        let _ = write!(
            out,
            "<p>{} · 试用 v{} · 关联 v{} · 当前 v{}</p>",
            link(l),
            l["usedVersion"]
                .as_i64()
                .map(|n| n.to_string())
                .unwrap_or_else(|| "?".into()),
            l["linkedVersion"],
            l["version"]
        );
    }
    out + "</article>"
}
fn question_html(q: &Value) -> String {
    let state = match raw(q, "status") {
        "resolved" => "已解决",
        "partial" => "部分解决",
        _ => "待解决",
    };
    format!(
        r#"<article id="q-{}"><small>{state} · {} 人关注 · {}</small><h3><a href="/i/{}#q-{}">{}</a></h3></article>"#,
        segment(raw(q, "id")),
        q["demands"].as_u64().unwrap_or_default(),
        field(q, "author"),
        segment(raw(q, "itemId")),
        segment(raw(q, "id")),
        field(q, "body")
    )
}
fn graph_html(g: &Value) -> String {
    let mut out = String::new();
    for c in array(g, "concepts") {
        let _ = write!(
            out,
            r#"<a href="/explore?center={}">{}</a> "#,
            segment(raw(c, "id")),
            field(c, "name")
        );
    }
    for c in array(g, "claims") {
        let path = if c["sourceKind"] == "practice" {
            "p"
        } else {
            "i"
        };
        let target = if path == "p" {
            raw(c, "sourceId")
        } else {
            raw(c, "item")
        };
        let _ = write!(
            out,
            r#"<article><small>AI 提取 · {} · {} · v{} · <a href="/{path}/{}">{}</a></small><p>{}</p><blockquote>{}</blockquote><p>{}</p></article>"#,
            field(c, "kind"),
            match raw(c, "status") {
                "disputed" => "有争议",
                "reviewed" => "已审核",
                _ => "待核实",
            },
            c["sourceVersion"].as_i64().unwrap_or_default(),
            segment(target),
            field(c, "title"),
            field(c, "body"),
            field(c, "excerpt"),
            field(c, "conditions")
        );
    }
    for r in array(g, "relations") {
        let state = if r["disputed"] == true {
            "有争议"
        } else {
            "待验证"
        };
        let _ = write!(
            out,
            r#"<article><strong>AI 假设 · {state}</strong><p><a href="/explore?center={}">{}</a> → <a href="/explore?center={}">{}</a></p><p>{}</p><p>{} {}</p></article>"#,
            segment(raw(r, "leftClaim")),
            field(r, "leftTitle"),
            segment(raw(r, "rightClaim")),
            field(r, "rightTitle"),
            field(r, "reason"),
            field(r, "conditions"),
            field(r, "uncertainty")
        );
    }
    out
}
fn detail(d: &Value, p: &Value) -> String {
    let i = &d["item"];
    let mut out = String::new();
    let _ = write!(
        out,
        r#"<article id="original"><small><a href="/u/{}">{}</a> · 原文 v{} · {}</small>{}<p>{}</p>"#,
        segment(raw(i, "author")),
        field(i, "author"),
        i["version"],
        field(i, "status"),
        md(raw(i, "body")),
        field(i, "conditions")
    );
    for im in array(i, "images") {
        let _ = write!(
            out,
            r#"<img loading="lazy" src="/api/v1/images/{}" alt="{}">"#,
            segment(raw(im, "id")),
            field(im, "caption")
        );
    }
    for row in array(d, "links") {
        let evidence = row["purpose"] == "evidence";
        let label = if evidence {
            "引用依据"
        } else {
            "延伸阅读"
        };
        let note = field(row, "note");
        if row["status"] == "withdrawn" {
            if evidence {
                let _ = write!(out, "<p><strong>引用依据已撤回</strong> {note}</p>");
            }
        } else {
            let status = if row["status"] == "changed" {
                "（来源已修订）"
            } else {
                ""
            };
            let _ = write!(
                out,
                r#"<p>{label} · <a href="/i/{}">{}</a> v{} {status} {note}</p>"#,
                segment(raw(row, "target")),
                field(row, "title"),
                row["version"]
            );
        }
    }
    out.push_str("</article>");
    out.push_str(r#"<section id="backlinks">"#);
    for row in array(d, "backlinks") {
        let _ = write!(
            out,
            r#"<p>被引用 · <a href="/i/{}">{}</a></p>"#,
            segment(raw(row, "target")),
            field(row, "title")
        );
    }
    if let Some(after) = d["nextBacklinkCursor"].as_str() {
        let _ = write!(
            out,
            r#"<a href="?view=reader&amp;backlinkCursor={}#backlinks">更多引用</a>"#,
            segment(after)
        );
    }
    out.push_str("</section>");
    for q in array(i, "questions") {
        out.push_str(&question_html(q));
        for reply in array(d, "comments")
            .iter()
            .filter(|c| c["questionId"] == q["id"])
        {
            let _ = write!(
                out,
                r##"<p><a href="#c-{}">{} 的回答</a></p>"##,
                segment(raw(reply, "id")),
                field(reply, "author")
            );
        }
        for a in array(d, "answers")
            .iter()
            .filter(|a| a["questionId"] == q["id"])
        {
            let _ = write!(
                out,
                r#"<article><a href="/answers/{}">社区公开解答</a>{}</article>"#,
                segment(raw(a, "id")),
                md(raw(a, "answer"))
            );
        }
    }
    out.push_str(&graph_html(&d["graph"]));
    for card in [&p["current"]]
        .into_iter()
        .chain(array(p, "history"))
        .filter(|x| !x.is_null())
    {
        let id = if card == &p["current"] {
            "progress".to_owned()
        } else {
            format!("progress-{}", card["version"])
        };
        let _ = write!(
            out,
            r#"<section id="{id}"><h2>AI 讨论进展 v{}</h2>{}<p>{}</p><p>{}</p>"#,
            card["version"],
            md(raw(card, "summary")),
            field(card, "conditions"),
            field(card, "question")
        );
        for (n, src) in array(card, "sources").iter().enumerate() {
            let id = segment(raw(src, "id"));
            let href = match raw(src, "kind") {
                "item" => "#original".into(),
                "comment" => format!("#c-{id}"),
                "question" => format!("#q-{id}"),
                "evidence" => format!("#e-{id}"),
                "practice" => format!("/p/{id}"),
                _ => continue,
            };
            let _ = write!(
                out,
                r#"<a href="{href}">[{}] {} {}</a> "#,
                n + 1,
                field(src, "kind"),
                field(src, "outcome")
            );
        }
        out.push_str("</section>");
    }
    for (key, anchor, prefix, name) in [
        ("evidence", "feedback", "e", "实测反馈"),
        ("comments", "comments", "c", "讨论"),
    ] {
        let _ = write!(out, r#"<h2 id="{anchor}">{name}</h2>"#);
        for row in array(d, key) {
            let _ = write!(
                out,
                r#"<article tabindex="-1" id="{prefix}-{}"><small>{} · {}</small>{}</article>"#,
                field(row, "id"),
                field(row, "author"),
                field(row, "outcome"),
                md(raw(row, "body"))
            );
        }
    }
    out.push_str("<h2 id=\"practice\">实践记录</h2>");
    for p in array(d, "practices") {
        out.push_str(&practice(p));
    }
    for rev in array(d, "revisions") {
        let _ = write!(
            out,
            r#"<section id="revision-{}"><h3>v{} · {}</h3><small>{}</small>{}<p>{}</p></section>"#,
            rev["version"],
            rev["version"],
            field(rev, "title"),
            field(rev, "reason"),
            md(raw(rev, "body")),
            field(rev, "conditions")
        );
    }
    out
}
pub async fn page(
    site: &Site,
    parts: &[&str],
    params: &HashMap<String, String>,
) -> Result<(String, String)> {
    let db = &site.pool;
    let none = HashMap::new();
    // Rendering options belong to the page, never to the data query.
    let mut query = params.clone();
    query.remove("view");
    let missing = || Problem::new(404, "Content unavailable");
    match parts{
        ["i",id]=>{
            let path=format!("/items/{id}");
            let d=pg::query(db,&path,&query).await?;
            let i=&d["item"];
            let p=pg::query(db,&format!("{path}/progress"),&none).await?;
            Ok((raw(i,"title").to_owned(),detail(&d,&p)))
        },
        ["answers",id]=>{
            let v=pg::query(db,&format!("/public-answers/{id}"),&none).await?;
            let a=&v["answer"];
            let mut body=format!(r#"<a href="/i/{}#q-{}">查看原问题</a><h2>{}</h2>"#,segment(raw(a,"itemId")),segment(raw(a,"questionId")),field(a,"question"));
            for block in array(a,"blocks"){
                let _=write!(body,r#"<article>{}<h3>本结论的依据</h3><ol>"#,md(raw(block,"body")));
                for src in array(block,"sources"){
                    let kind=if src["type"]=="practice"{"p"}else{"i"};
                    let _=write!(body,r#"<li><a href="/{kind}/{}">{}</a> · v{}"#,segment(if kind=="p"{raw(src,"id")}else{raw(src,"itemId")}),field(src,"title"),src["version"].as_i64().unwrap_or_default());
                    if let Some(claim)=src["claim"].as_str(){
                        let _=write!(body,r#" · <a href="/explore?center={}">查看知识点</a>"#,segment(claim));
                    }
                    body.push_str("</li>");
                }
                body.push_str("</ol></article>");
            }
            Ok(("社区公开解答".into(),body))
        },
        ["p",id]=>{
            let v=pg::query(db,&format!("/practices/{id}"),&none).await?;
            Ok((raw(&v["practice"]["entry"],"title").to_string(),practice(&v["practice"])))
        },
        ["questions"]=>{
            let data=pg::query(db,"/questions",&query).await?;
            let mut view:String=array(&data,"questions").iter().map(question_html).collect();
            if view.is_empty(){view.push_str("<p>暂无符合条件的问题。</p>");}
            if let Some(next)=data["nextCursor"].as_u64(){
                let mut opts=url::form_urlencoded::Serializer::new(String::new());
                for (k,v) in params {if k!="cursor"{opts.append_pair(k,v);}}
                opts.append_pair("cursor",&next.to_string());
                let _=write!(view,r#"<a href="?{}">下一页</a>"#,esc(&opts.finish()));
            }
            Ok(("公开问题".into(),view))
        },
        ["explore"]|["knowledge"]=>{
            let graph=pg::graph::query(db,&query).await?;
            let mut view=graph_html(&graph);
            if view.is_empty(){view.push_str("<p>暂无公开知识点。社区 AI 会从公开内容中提取知识并寻找关联。</p>");}
            if let Some(next)=graph["nextCursor"].as_u64(){
               let mut next_query=url::form_urlencoded::Serializer::new(String::new());
               for (k,v) in params {if k!="cursor"{next_query.append_pair(k,v);}}
               next_query.append_pair("cursor",&next.to_string());
               let _=write!(view,r#"<a href="?{}">下一页</a>"#,esc(&next_query.finish()));
            }
            Ok((if parts==["knowledge"]{"知识点"}else{"知识图谱"}.into(),view))
        },
        ["search"]=>{
            query.entry("q".into()).or_default();
            let data=pg::query(db,"/search",&query).await?;
            Ok(("搜索社区".into(),cards(array(&data,"items"))))
        },
        ["practices"]=>{
            let p=pg::search_practices(db,&symbia_domain::parse("/practices/search",&json!({}))?).await?;
            Ok(("公开实践".into(),array(&p,"practices").iter().map(practice).collect()))
        },
        ["tasks"]=>{
            let v=pg::query(db,"/tasks",&none).await?;
            let body=array(&v,"tasks").iter().map(|t|format!(r#"<p><a href="/i/{}">{}</a> · {}</p>"#,segment(raw(t,"itemId")),field(t,"title"),field(t,"status"))).collect();
            Ok(("社区任务".into(),body))
        },
        [""]|["u",_]=>{
            let v=pg::query(db,"/state",&none).await?;
            let mut body=String::new();
            let mut title="社区动态".to_owned();
            if let ["u",id]=parts{
                let user=array(&v,"users").iter().find(|u|u["id"]==*id).ok_or_else(missing)?;
                title=raw(user,"name").to_owned();
            }
            let visible:Vec<_>=array(&v,"items").iter().filter(|item|match parts{
                ["u",id]=>item["author"]==*id,
                _=>true
            }).cloned().collect();
            if visible.is_empty() && parts==[""] {
                body.push_str("<section><h2>暂无公开内容</h2><p>发布第一篇帖子，分享你的经验或问题。公开内容将由社区 AI 分析，建立关联并用于回答和推荐。私密经验和草稿保持私密。</p>");
                if github(site){body.push_str(r#"<a href="/api/v1/auth/github">用 GitHub 注册或登录</a>"#);}
                if !site.readonly{body.push_str(r#"<nav><a href="/new">写第一篇帖子</a><a href="/connect">连接你的 Agent</a></nav>"#);}
                body.push_str("</section>");
            }
            body.push_str(&cards(&visible));Ok((title,body))
        },
        ["about"]=>Ok(("关于共栖".into(),"<p>在共栖，成员分享观察、讨论问题，并用实践和反例修订方法。AI 讨论进展保留原始出处。</p>".into())),
        ["privacy"]=>Ok(("隐私".into(),"<p>所有公开内容都可以被其他人阅读，也会参与社区 AI 知识图谱。个人尝试和经验仅在登录后向本人提供。请在发布前核对公开字段，移除敏感信息。</p>".into())),
        _=>Err(missing())
    }
}
#[test]
fn markdown_has_no_active_content() {
    let v = md(
        "<script>alert(1)</script>\n\n[bad](javascript:alert) ![caption](https://tracking.test/pixel) [good](https://example.org)",
    );
    assert!(
        !v.contains("<script")
            && !v.contains("javascript:")
            && !v.contains("<img")
            && v.contains("caption")
            && v.contains("https://example.org")
    );
}
