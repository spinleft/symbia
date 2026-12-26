//! A proposal is private until its owner reviews and approves the saved revision.
//! Private audit notes never enter the publication preview or a review request.
use super::*;

fn kind(en: bool, action: &str) -> &'static str {
    match action {
        "article" => tr(en, "新内容", "New post"),
        "answer" => tr(en, "回答问题", "Answer"),
        "feedback" => tr(en, "知识点反馈", "Claim feedback"),
        "practice" => tr(en, "公开实践", "Practice report"),
        _ => tr(en, "未知投稿", "Unknown proposal"),
    }
}

fn destination(en: bool, state: &V, draft: &V) -> String {
    let t = |a, b| tr(en, a, b);
    let target = &draft["target"];
    let user = &state["user"];
    let mut text = format!(
        "{} · v{}\n{} · {} ({})",
        kind(en, s(target, "action")),
        draft["revision"],
        t("公开署名", "By"),
        s(user, "name"),
        s(user, "id")
    );
    if let Some(item) = target["itemId"].as_str() {
        let _ = write!(
            text,
            "\n{} · {item} · v{}",
            t("关联内容", "Item"),
            target["version"]
        );
    }
    if let Some(q) = target["questionId"].as_str() {
        let _ = write!(text, "\n{} · {q}", t("目标问题", "Question"));
    }
    if let Some(claim) = target["claimId"].as_str() {
        let _ = write!(
            text,
            "\n{} · {claim} · v{}",
            t("目标知识点", "Claim"),
            target["claimVersion"]
        );
    }
    if let Some(title) = draft["targetTitle"].as_str() {
        let _ = write!(text, "\n{title}");
    }
    text
}

fn public_text(en: bool, state: &V, payload: &V) -> String {
    let t = |a, b| tr(en, a, b);
    let mut text = String::new();
    for key in ["title", "body", "summary", "conditions", "outcome"] {
        let value = s(payload, key);
        if !value.is_empty() {
            let _ = writeln!(text, "{}\n{value}\n", caption(key, en));
        }
    }
    for (i, q) in a(payload, "questions").iter().enumerate() {
        if let Some(q) = q.as_str() {
            let _ = writeln!(text, "{} {}\n{q}\n", t("问题", "Question"), i + 1);
        }
    }
    for link in a(payload, "links") {
        let id = s(link, "target");
        let purpose = if link["purpose"] == "evidence" {
            t("依据", "Evidence")
        } else {
            t("延伸阅读", "Further reading")
        };
        let _ = write!(text, "{purpose} · {id} · v{}", link["version"]);
        if let Some(item) = a(state, "items").iter().find(|row| row["id"] == id) {
            let _ = write!(text, " · {}", s(item, "title"));
        }
        if let Some(note) = link["note"].as_str() {
            let _ = write!(text, "\n{note}");
        }
        text.push('\n');
    }
    text
}

fn pending(d: &V) -> bool {
    d["status"] == "pending" && safe_id(s(d, "id")) && d["revision"].as_u64().is_some_and(|r| r > 0)
}

pub(super) fn render(v: &mut Sheet, state: &V, data: &V, focus: &str) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let mut drafts = a(data, "proposals")
        .iter()
        .filter(|d| pending(d))
        .collect::<Vec<_>>();
    v.p("hint",t("投稿仅你可见。请核对目标、署名、正文和引用。修改只保存私密版本，发布须另行确认。","Only you can see these proposals. Check the destination, byline, text and sources. Edits are private. Publication requires a separate confirmation."));
    if drafts.is_empty() {
        v.p("notice", t("暂无待审投稿。", "No proposals to review."));
        v.goto(t("设置助手权限", "Manage assistant access"), Area::Keys);
        return;
    }
    if !focus.is_empty() {
        if let Some(index) = drafts.iter().position(|d| d["id"] == focus) {
            let selected = drafts.remove(index);
            drafts.insert(0, selected);
        } else {
            v.p(
                "warning",
                t(
                    "指定的稿件不在待审箱中，请核对账号或稿件状态。",
                    "This proposal is not pending. Check your account and the proposal status.",
                ),
            );
        }
    }
    for draft in drafts {
        let id = s(draft, "id");
        let revision = draft["revision"].as_u64().unwrap_or_default();
        let action = s(&draft["target"], "action");
        let payload = &draft["publicPayload"];
        let title = payload["title"]
            .as_str()
            .or_else(|| draft["targetTitle"].as_str())
            .unwrap_or_default();
        let open = if id == focus { " open" } else { "" };
        let _ = write!(
            v.html,
            r#"<details class="card"{open}><summary>{} · {} · v{revision}</summary>"#,
            kind(en, action),
            escape(title)
        );
        v.h(t("核对信息 · 仅你可见", "Private review notes"));
        v.p(
            "hint",
            &format!(
                "{} · {}\n{} · {}\n{} · {}\n{} · {}",
                t("来自", "From"),
                s(draft, "client"),
                t("私密空间", "Private space"),
                s(draft, "space"),
                t("创建时间", "Created"),
                s(draft, "createdAt"),
                t("到期时间", "Expires"),
                s(draft, "expiresAt")
            ),
        );
        if let Some(reason) = draft["reason"].as_str() {
            v.p("notice", reason);
        }
        let target = destination(en, state, draft);
        v.h(t("发布位置与署名", "Destination and byline"));
        v.p("line", &target);
        let target_info = &draft["target"];
        if let Some(item) = target_info["itemId"].as_str().filter(|id| safe_id(id)) {
            let anchor = target_info["questionId"]
                .as_str()
                .filter(|q| safe_id(q))
                .map(|q| format!("#q-{q}"))
                .unwrap_or_default();
            v.link(
                &format!("/i/{item}{anchor}"),
                t("核对目标原文", "Inspect target"),
            );
        }
        let body = public_text(en, state, payload);
        v.h(t("拟公开全文", "Proposed public text"));
        v.p("line", &body);
        if matches!(action, "article" | "answer" | "feedback" | "practice") {
            v.goto(
                t("编辑投稿", "Edit proposal"),
                Area::EditProposal(id.into(), revision),
            );
            v.start(t("发布已保存版本", "Publish saved revision"));
            v.job(
                t("核对公开投稿", "Review publication"),
                Public,
                Op::ReviewProposal,
                id,
                json!({"revision":revision,"action":"approve"}),
                &format!("{target}\n\n{body}"),
            );
        }
        v.start(t("移出待审箱", "Dismiss from inbox"));
        v.job(
            t("忽略投稿", "Ignore proposal"),
            Ignore,
            Op::ReviewProposal,
            id,
            json!({"revision":revision,"action":"ignore"}),
            &format!("{target}\n{title}"),
        );
        v.end();
    }
}

pub(super) fn edit(v: &mut Sheet, state: &V, data: &V, id: &str, revision: u64) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.goto(t("返回待审箱", "Back to inbox"), Area::Proposals(id.into()));
    let Some(draft) = a(data, "proposals")
        .iter()
        .find(|d| pending(d) && d["id"] == id && d["revision"] == revision)
    else {
        v.p(
            "warning",
            t(
                "稿件已变更，请返回待审箱核对当前版本。",
                "The proposal has changed. Review its current revision in the inbox.",
            ),
        );
        return;
    };
    let target = destination(en, state, draft);
    let payload = &draft["publicPayload"];
    let mut initial = json!({});
    v.p("notice", &target);
    v.start(t("修改稿件", "Edit draft"));
    match s(&draft["target"], "action") {
        "article" => {
            v.field("title", t("标题", "Title"), s(payload, "title"), 180, true);
            v.field("body", t("正文", "Body"), s(payload, "body"), 12000, false);
            v.field(
                "conditions",
                t("适用条件", "Conditions"),
                s(payload, "conditions"),
                2000,
                false,
            );
            v.p(
                "hint",
                t(
                    "请填写正文或至少一个问题。",
                    "Include text or at least one question.",
                ),
            );
            initial["questions"] = json!([]);
            for i in 0..8 {
                v.field(
                    &format!("question{i}"),
                    &format!("{} {}", t("问题", "Question"), i + 1),
                    payload["questions"][i].as_str().unwrap_or_default(),
                    500,
                    false,
                );
            }
            if let Some(links) = payload.get("links") {
                initial["links"] = links.clone();
                v.p(
                    "hint",
                    t(
                        "保留以下引用及原版本。",
                        "Citations and their versions remain unchanged.",
                    ),
                );
                v.p("line", &public_text(en, state, &initial));
            }
        }
        "practice" => community::note(v, payload),
        "answer" => v.field("body", t("回答", "Answer"), s(payload, "body"), 12000, true),
        "feedback" => {
            v.select(
                "outcome",
                t("结果", "Outcome"),
                &[
                    ("success", t("成功", "Success")),
                    ("partial", t("部分成功", "Partial")),
                    ("failure", t("失败", "Failure")),
                    ("challenge", t("反例", "Counterexample")),
                ],
                s(payload, "outcome"),
                true,
            );
            v.field(
                "body",
                t("反馈", "Feedback"),
                s(payload, "body"),
                5000,
                true,
            );
        }
        _ => {
            v.html.push_str("</form>");
            return;
        }
    }
    v.job(
        t("核对投稿修改", "Review proposal edits"),
        Private,
        Op::ReviewProposal,
        id,
        json!({"revision":revision,"action":"edit","publicPayload":initial}),
        &target,
    );
}
