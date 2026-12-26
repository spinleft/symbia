use super::*;

fn result_choices(v: &mut Sheet, current: &str) {
    let t = |z, e| tr(v.en, z, e);
    let choices = [
        ("unverified", t("未验证", "Unverified")),
        ("success", t("成功", "Success")),
        ("partial", t("部分成功", "Partial")),
        ("failure", t("失败", "Failure")),
    ];
    v.select("outcome", t("结果", "Outcome"), &choices, current, true);
}
pub(super) fn note(v: &mut Sheet, entry: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.field("title", t("标题", "Title"), s(entry, "title"), 140, true);
    v.field(
        "summary",
        t("摘要", "Summary"),
        s(entry, "summary"),
        2000,
        true,
    );
    v.field(
        "conditions",
        t("适用条件", "Conditions"),
        s(entry, "conditions"),
        500,
        false,
    );
    result_choices(v, entry["outcome"].as_str().unwrap_or("unverified"));
}
fn trial(v: &mut Sheet, entry: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.field(
        "conditions",
        t("尝试条件", "Conditions"),
        s(entry, "conditions"),
        500,
        false,
    );
    v.field(
        "expected",
        t("预期结果", "Expected result"),
        s(entry, "expected"),
        500,
        false,
    );
    v.field(
        "control",
        t("对照设置", "Control settings"),
        s(entry, "control"),
        500,
        false,
    );
    for i in 0..8 {
        let step = &entry["steps"][i];
        let title = format!("{} {}", t("步骤", "Step"), i + 1);
        v.open(&format!("{} · {}", title, s(step, "action")));
        v.field(&format!("step{i}"), &title, s(step, "action"), 500, false);
        v.field(
            &format!("observation{i}"),
            &format!("{} {}", t("观察", "Observation"), i + 1),
            s(step, "observation"),
            500,
            false,
        );
        v.end();
    }
}
fn share(v: &mut Sheet, state: &V, entry: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    v.start(t("公开实践报告", "Public practice report"));
    v.p(
        "warning",
        t(
            "仅复制你填写的公开字段。请移除身份信息和私密细节。",
            "Only these fields will be copied. Remove identifying and private details.",
        ),
    );
    note(v, entry);
    v.field(
        "source",
        t("来源（可选）", "Source (optional)"),
        "",
        512,
        false,
    );
    let mut input = json!({"confirmed":true});
    if entry["usedVersion"].is_number() && entry["currentVersion"].is_number() {
        input["versions"] = json!([{"itemId":entry["itemId"],"usedVersion":entry["usedVersion"],"expectedVersion":entry["currentVersion"]}]);
        input["itemIds"] = json!([entry["itemId"]]);
    } else {
        let items = a(state, "items")
            .iter()
            .map(|i| (s(i, "id"), s(i, "title")))
            .collect::<Vec<_>>();
        v.select(
            "linked",
            t("关联公开条目", "Related public entry"),
            &items,
            "",
            false,
        );
    }
    v.job(
        t("预览实践报告", "Preview practice report"),
        Public,
        Op::Practice,
        "",
        input,
        "",
    );
}
pub(super) fn render(v: &mut Sheet, area: &Area, state: &V, d: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    match area {
        Area::PublicQuestion(initial) => {
            v.p("warning",t("问题和补充说明会公开，模型解答需要另行确认。","Your question and context will be public. Requesting an AI answer requires separate approval."));
            v.goto(
                t(
                    "改问个人模型（不复制内容）",
                    "Ask privately without copying text",
                ),
                Area::Ask,
            );
            if !initial.trim().is_empty() {
                for (item, question) in a(state, "items")
                    .iter()
                    .flat_map(|item| a(item, "questions").iter().map(move |q| (item, q)))
                    .filter(|(_, q)| s(q, "body").contains(initial.trim()))
                    .take(5)
                {
                    v.goto(
                        &format!(
                            "{} · {}",
                            t("已有问题", "Existing question"),
                            s(question, "body")
                        ),
                        Area::PublicAnswer(s(item, "id").into(), Some(s(question, "id").into())),
                    );
                }
            }
            v.start(t("向社区提问", "Ask the community"));
            v.field(
                "question0",
                t("公开问题", "Public question"),
                initial,
                500,
                true,
            );
            v.field("body", t("补充说明", "Context"), "", 12000, false);
            v.job(
                t("预览公开问题", "Preview public question"),
                Public,
                Op::Create,
                "",
                json!({}),
                "",
            );
        }
        Area::PublicAnswer(id, focus) => {
            let item = &d["item"];
            if item["id"] != *id {
                v.p("notice", t("请选择公开内容。", "Select a public item."));
                return;
            }
            v.h(s(item, "title"));
            v.open(t("查看原文与适用条件", "Read the original and conditions"));
            v.p("line", s(item, "body"));
            v.p("line", s(item, "conditions"));
            v.end();
            v.goto(
                t(
                    "改问个人模型（不复制内容）",
                    "Ask privately without copying text",
                ),
                Area::Ask,
            );
            question_controls(v, state, d, focus.as_deref());
            withdrawals(v, state, d, focus.as_deref());
        }
        Area::Create(p) => {
            v.start(t("撰写公开内容", "Compose public content"));
            v.p("notice", Public.warning(en));
            v.field("title", t("标题", "Title"), "", 180, true);
            v.field("body", t("正文", "Body"), "", 12000, false);
            v.p("hint",t("请填写正文或至少一个问题。每个问题都可以单独跟进。","Add a body or at least one question. Each question can be followed separately."));
            v.open(t("添加问题（最多 8 个）", "Add questions (up to 8)"));
            for n in 0..8 {
                v.field(
                    &format!("question{n}"),
                    &format!("{} {}", t("问题", "Question"), n + 1),
                    "",
                    500,
                    false,
                );
            }
            v.end();
            v.field("conditions", t("适用条件", "Conditions"), "", 2000, false);
            let mut preselected = Vec::new();
            let sources = a(state, "items")
                .iter()
                .filter(|i| s(i, "status") == "published")
                .filter_map(|i| {
                    let version = i["version"].as_u64()?;
                    let key = format!("{}:{version}", s(i, "id"));
                    if p.evidence.contains(s(i, "id")) {
                        preselected.push(key.clone());
                    }
                    Some((key, format!("{} · v{version}", s(i, "title"))))
                })
                .collect::<Vec<_>>();
            if preselected.len() != p.evidence.len() {
                v.p(
                    "warning",
                    t(
                        "部分预选依据已不可用，请核对引用。",
                        "Some preselected evidence is unavailable. Check your citations.",
                    ),
                );
            }
            if !sources.is_empty() {
                let choices = sources
                    .iter()
                    .map(|(id, title)| (id.as_str(), title.as_str()))
                    .collect::<Vec<_>>();
                v.open(t(
                    "引用与延伸阅读（可选）",
                    "Citations and further reading (optional)",
                ));
                v.p("hint",t("最多选择 32 条链接，每篇内容请选择一种用途。当依据变化时，系统保留你的原文并标记变化。","Select up to 32 links. Each stores the selected version. Choose one purpose per item. If evidence changes, your text is preserved and the change is flagged."));
                v.flags(
                    "_evidence",
                    t("作为依据", "Use as evidence"),
                    &choices,
                    &json!(preselected),
                );
                v.flags(
                    "_reading",
                    t("仅作延伸阅读", "Further reading only"),
                    &choices,
                    &json!([]),
                );
                v.end();
            }
            if !a(d, "practices").is_empty() || d["nextOffset"].is_number() {
                v.open(t(
                    "引用公开实践（最多 12 条）",
                    "Cite public practices (up to 12)",
                ));
                practice_controls(
                    v,
                    a(d, "practices"),
                    &p.practices,
                    d["nextOffset"].as_u64().and_then(|n| u32::try_from(n).ok()),
                );
                v.end();
            }
            v.field(
                "tags",
                t(
                    "标签（逗号分隔，最多 8 个）",
                    "Tags (comma-separated, up to 8)",
                ),
                "",
                263,
                false,
            );
            v.open(t("图片与讨论邀请", "Images and discussion invitation"));
            v.p("hint",t("最多 4 张静态 JPEG、PNG 或 WebP，每张不超过 1.5 MiB。提交后由本站转码。","Up to four still JPEG, PNG or WebP images. Maximum 1.5 MiB each. This instance converts images after submission."));
            for i in 0..4 {
                let _ = write!(
                    v.html,
                    r#"<label>{} {}<input type="file" name="file{i}" accept="image/jpeg,image/png,image/webp"></label>"#,
                    t("图片", "Image"),
                    i + 1
                );
                v.field(
                    &format!("caption{i}"),
                    &format!("{} {}", t("图片说明", "Caption"), i + 1),
                    "",
                    180,
                    false,
                );
            }
            v.field("invite", t("讨论邀请", "Invitation"), "", 500, false);
            v.end();
            v.job(
                t("预览公开内容", "Preview publication"),
                Public,
                Op::Create,
                "",
                json!({}),
                "",
            );
        }
        Area::Practice(offset) => {
            share(v, state, &V::Null);
            v.h(t("我公开的实践", "My published reports"));
            withdrawals(v, state, d, None);
            if *offset > 0 {
                v.goto(
                    t("上一页", "Previous"),
                    Area::Practice(offset.saturating_sub(20)),
                );
            }
            if let Some(n) = d["nextOffset"].as_u64().and_then(|n| u32::try_from(n).ok()) {
                v.goto(t("下一页", "Next"), Area::Practice(n));
            }
        }
        Area::Attempts(q, offset) | Area::Experiences(q, offset, _) => {
            let attempt = matches!(area, Area::Attempts(..));
            let space = match area {
                Area::Experiences(_, _, space) => space.as_str(),
                _ => "",
            };
            v.start(t("检索私密记录", "Find private records"));
            v.field("query", t("关键词", "Keywords"), q, 240, false);
            if !attempt {
                v.space(space, false);
                v.p(
                    "hint",
                    t(
                        "空间留空时搜索本账号的全部私密经验。",
                        "Leave the space blank to search all your private experiences.",
                    ),
                );
            }
            v.button(t("查找", "Find"), Control::Filter(attempt), false);
            v.html.push_str("</form>");
            if state["experienceMode"] == "off" {
                v.goto(t("启用私密保存", "Enable storage"), Area::Privacy);
            }
            if attempt {
                v.goto(
                    t("查看复验提醒", "Check alerts"),
                    Area::Alerts(String::new()),
                );
                v.open(t(
                    "从当前公开版本开始尝试",
                    "Start a trial from a current public revision",
                ));
                for item in a(state, "items") {
                    let label = format!("{} · v{}", s(item, "title"), item["version"]);
                    v.quick(
                        t("开始尝试", "Start trial"),
                        Private,
                        Op::Try,
                        "",
                        json!({"itemId":item["id"],"usedVersion":item["version"]}),
                        &label,
                    );
                }
                v.end();
            } else {
                v.open(t("新增私密经验", "New private experience"));
                v.start(t("保存经验", "Save entry"));
                v.space(if space.is_empty() { "personal" } else { space }, true);
                note(v, &V::Null);
                v.job(
                    t("核对私密经验", "Review private entry"),
                    Private,
                    Op::AddNote,
                    "",
                    json!({}),
                    "",
                );
                v.end();
            }
            let entries = a(d, if attempt { "attempts" } else { "experiences" });
            if entries.is_empty() {
                v.p("hint", t("暂无记录。", "No records."));
            }
            for entry in entries {
                let id = s(entry, "id");
                let title = s(entry, "title");
                let label = if attempt {
                    format!(
                        "{} · v{} → {} · {}",
                        title,
                        entry["usedVersion"],
                        number(entry, "currentVersion"),
                        s(entry, "status")
                    )
                } else {
                    format!(
                        "{} · {} · {}",
                        title,
                        s(entry, "outcome"),
                        s(entry, "space")
                    )
                };
                v.open(&label);
                v.p("hint", &format!("{} · {id}", t("私密编号", "Private ID")));
                if attempt {
                    v.p(
                        "line",
                        &format!("{}\n{}", s(entry, "usedConditions"), s(entry, "usedBody")),
                    );
                    if entry["status"] != "cancelled" {
                        v.start(t("继续记录", "Update trial"));
                        trial(v, entry);
                        let statuses = [
                            ("recorded", t("完成", "Recorded")),
                            ("in_progress", t("进行中", "In progress")),
                            ("cancelled", t("取消尝试", "Cancel trial")),
                        ];
                        let opts = if entry["status"] == "recorded" {
                            &statuses[..1]
                        } else {
                            &statuses[..]
                        };
                        v.select(
                            "status",
                            t("尝试状态", "Trial status"),
                            opts,
                            s(entry, "status"),
                            true,
                        );
                        result_choices(v, entry["outcome"].as_str().unwrap_or("unverified"));
                        v.job(
                            t("核对记录", "Review update"),
                            Private,
                            Op::Record,
                            id,
                            json!({"expectedRevision":entry["revision"],"steps":[]}),
                            &label,
                        );
                        let on = entry["tracking"] == true;
                        v.quick(
                            if on {
                                t("关闭提醒", "Stop tracking")
                            } else {
                                t("启用提醒", "Track changes")
                            },
                            Private,
                            Op::Track,
                            id,
                            json!({"enabled":!on}),
                            &label,
                        );
                        if entry["status"] == "recorded" && entry["currentVersion"].is_number() {
                            share(v, state, entry);
                        }
                    }
                    if entry["currentVersion"].is_number() {
                        v.goto(
                            t("查看当前版本并反馈", "Inspect current version"),
                            Area::Discussion(s(entry, "itemId").into()),
                        );
                    }
                } else {
                    v.start(t("编辑经验", "Edit experience"));
                    note(v, entry);
                    let mut input = json!({});
                    if entry["details"].is_object()
                        && !entry["details"].as_object().is_some_and(|d| d.is_empty())
                    {
                        input["details"] = entry["details"].clone();
                        v.p(
                            "hint",
                            t(
                                "结构化细节将保留在私密记录中。",
                                "Structured details remain private.",
                            ),
                        );
                    }
                    v.job(
                        t("核对经验修改", "Review changes"),
                        Private,
                        Op::EditNote,
                        id,
                        input,
                        &label,
                    );
                    share(v, state, entry);
                }
                v.quick(
                    t("删除私密记录", "Delete private record"),
                    Remove,
                    if attempt {
                        Op::RemoveAttempt
                    } else {
                        Op::RemoveNote
                    },
                    id,
                    json!({}),
                    &label,
                );
                v.end();
            }
            let page = |n| {
                if attempt {
                    Area::Attempts(q.clone(), n)
                } else {
                    Area::Experiences(q.clone(), n, space.into())
                }
            };
            if *offset > 0 {
                v.goto(t("上一页", "Previous"), page(offset.saturating_sub(20)));
            }
            if let Some(next) = d["nextOffset"].as_u64() {
                v.goto(t("下一页", "Next"), page(next as u32));
            }
        }
        Area::Alerts(_) => {
            for r in a(d, "alerts") {
                let label = format!(
                    "{} · v{} → {} · {}",
                    s(r, "title"),
                    r["usedVersion"],
                    number(r, "currentVersion"),
                    s(r, "action")
                );
                v.h(&label);
                v.p("line", &format!("{}\n{}", s(r, "mine"), s(r, "conditions")));
                v.quick(
                    t("标记已查看", "Mark reviewed"),
                    Private,
                    Op::Track,
                    s(r, "attemptId"),
                    json!({"seenThrough":r["cursor"]}),
                    &label,
                );
            }
            if a(d, "alerts").is_empty() {
                v.p("hint", t("暂无提醒。", "No alerts."));
            }
            if let Some(after) = d["nextAfter"].as_str() {
                v.goto(t("下一页", "Next"), Area::Alerts(after.into()));
            }
        }
        Area::Interpret(id) => {
            if let Some(claim) = a(d, "claims").iter().find(|c| c["id"] == *id) {
                v.h(s(claim, "title"));
                interpret(v, state, claim);
            } else {
                v.p(
                    "hint",
                    t(
                        "此知识点已更新或撤回，请重新查看图谱。",
                        "This claim changed or was withdrawn. Reload the graph.",
                    ),
                );
            }
        }
        Area::Discussion(id) => {
            let i = &d["item"];
            let name = s(i, "title");
            v.h(name);
            v.p("line", s(i, "body"));
            for claim in a(&d["graph"], "claims").iter().filter(|c| {
                c["item"] == *id
                    && (c["author"] == state["user"]["id"] || state["user"]["role"] == "admin")
            }) {
                interpret(v, state, claim);
            }
            v.p("hint", s(i, "conditions"));
            withdrawals(v, state, d, None);
            let liked = a(state, "marks")
                .iter()
                .any(|m| m["target"] == *id && m["kind"] == "like");
            v.quick(
                if liked {
                    t("取消赞同", "Unlike")
                } else {
                    t("赞同", "Like")
                },
                Private,
                Op::Like,
                "",
                json!({"kind":"like","target":id,"enabled":!liked}),
                name,
            );
            v.start(t("公开回复", "Public reply"));
            let parents = a(d, "comments")
                .iter()
                .map(|c| (s(c, "id"), s(c, "body")))
                .collect::<Vec<_>>();
            v.select(
                "parent",
                t("回复已有评论", "Reply to comment"),
                &parents,
                "",
                false,
            );
            v.field("body", t("回复内容", "Reply"), "", 12000, true);
            v.job(
                t("预览回复", "Preview reply"),
                Public,
                Op::Comment,
                id,
                json!({}),
                name,
            );
            v.start(t("反馈与反例", "Outcomes and counterevidence"));
            let targets = a(&d["graph"], "claims")
                .iter()
                .filter(|claim| claim["item"] == *id && claim["status"] != "superseded")
                .map(|claim| (s(claim, "id"), s(claim, "body")))
                .collect::<Vec<_>>();
            if !targets.is_empty() {
                v.select(
                    "claimId",
                    t(
                        "针对知识点（留空则反馈整篇）",
                        "Specific claim (leave blank for the entire item)",
                    ),
                    &targets,
                    "",
                    false,
                );
            }
            v.num(
                "usedVersion",
                t("实测版本", "Tested version"),
                &number(i, "version"),
                "1",
                &number(i, "version"),
            );
            v.select(
                "outcome",
                t("反馈类型", "Outcome"),
                &[
                    ("success", "成功 · Success"),
                    ("partial", "部分 · Partial"),
                    ("failure", "失败 · Failure"),
                    ("challenge", "反例 · Counterexample"),
                ],
                "",
                true,
            );
            v.field(
                "body",
                t("观察及证据", "Observations and evidence"),
                "",
                5000,
                true,
            );
            v.field("source", t("来源", "Source"), "", 512, false);
            v.job(
                t("预览反馈", "Preview outcome"),
                Public,
                Op::Feedback,
                "",
                json!({"itemId":id,"expectedVersion":i["version"],"confirmed":true}),
                name,
            );
            question_controls(v, state, d, None);
            v.start(t("向管理员举报", "Report to moderators"));
            v.field("reason", t("举报理由", "Reason"), "", 1000, true);
            v.job(
                t("核对举报", "Review report"),
                Access,
                Op::Report,
                "",
                json!({"itemId":id}),
                name,
            );
            if state["user"]["role"] == "admin" || state["user"]["id"] == i["author"] {
                v.start(t("核对条目状态", "Review item status"));
                if state["user"]["role"] == "admin" {
                    v.select(
                        "status",
                        t("新状态", "New status"),
                        &[
                            ("published", "公开 · Published"),
                            ("withdrawn", "撤回 · Withdrawn"),
                        ],
                        "",
                        true,
                    );
                    v.field("title", t("标题", "Title"), name, 180, true);
                    v.field(
                        "body",
                        t("正文", "Body"),
                        s(i, "body"),
                        12000,
                        a(i, "questions").is_empty(),
                    );
                    v.field(
                        "conditions",
                        t("条件", "Conditions"),
                        s(i, "conditions"),
                        2000,
                        false,
                    );
                }
                v.field(
                    "reason",
                    t("审核或撤回理由", "Review or withdrawal reason"),
                    "",
                    1000,
                    true,
                );
                v.job(
                    if state["user"]["role"] == "admin" {
                        t("核对状态变更", "Review status change")
                    } else {
                        t("撤回本条内容", "Withdraw item")
                    },
                    Moderate,
                    Op::Review,
                    id,
                    json!({"status":"withdrawn"}),
                    name,
                );
            }
        }
        _ => {}
    }
}

fn question_controls(v: &mut Sheet, state: &V, d: &V, focus: Option<&str>) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let item = &d["item"];
    let item_id = s(item, "id");
    if focus.is_none() {
        v.start(t("补充问题", "Ask a follow-up"));
        v.field("body", t("新问题", "New question"), "", 500, true);
        v.job(
            t("预览追问", "Preview follow-up"),
            Public,
            Op::AddQuestion,
            item_id,
            json!({"version":item["version"]}),
            s(item, "title"),
        );
    }
    let questions = a(item, "questions");
    if let Some(id) = focus
        && !questions
            .iter()
            .any(|q| q["id"] == id && q["itemId"] == item_id)
    {
        v.p(
            "warning",
            t(
                "问题已不可见，请刷新。",
                "This question is no longer visible. Reload the page.",
            ),
        );
        return;
    }
    for q in a(item, "questions")
        .iter()
        .filter(|q| q["itemId"] == item_id && focus.is_none_or(|id| q["id"] == id))
    {
        let id = s(q, "id");
        let label = s(q, "body");
        if focus.is_none() && questions.len() > 1 {
            v.goto(label, Area::PublicAnswer(item_id.into(), Some(id.into())));
            continue;
        }
        let current = s(q, "status");
        v.h(label);
        v.p(
            "line",
            &format!(
                "{} · @{} · {} {}",
                crate::presentation::question_status(current, en),
                s(q, "author"),
                q["demands"],
                t("人关心", "following")
            ),
        );
        v.start(t("回答这个问题", "Answer this question"));
        v.field("body", t("公开回答", "Public response"), "", 12000, true);
        v.job(
            t("预览回答", "Preview response"),
            Public,
            Op::Comment,
            item_id,
            json!({"questionId":id}),
            label,
        );
        v.start(t("关注问题", "Follow this question"));
        v.job(
            t("我也关心", "Follow question"),
            Public,
            Op::FollowQuestion,
            id,
            json!({}),
            label,
        );
        if state["user"]["role"] == "admin" || state["user"]["id"] == q["author"] {
            v.start(t("更新问题状态", "Update question status"));
            let options = [
                ("open", t("重新打开", "Reopen")),
                ("partial", t("部分解决", "Partially resolved")),
                ("resolved", t("已解决", "Resolved")),
            ];
            let choices = options
                .into_iter()
                .filter(|(key, _)| *key != current)
                .collect::<Vec<_>>();
            v.select(
                "status",
                t("问题状态", "Question status"),
                &choices,
                "",
                true,
            );
            v.job(
                t("核对问题状态", "Review question status"),
                Public,
                Op::QuestionStatus,
                id,
                json!({"revision":q["revision"]}),
                label,
            );
        }
        answer_request(v, state, d, q);
    }
}
fn answer_request(v: &mut Sheet, state: &V, d: &V, q: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let i = &d["item"];
    if state["answersReady"] != true {
        v.p(
            "notice",
            t(
                "社区解答尚未启用或额度不足。",
                "Public answers are unavailable or out of budget.",
            ),
        );
        return;
    }
    let scope = t(
        "使用社区额度，把问题、条件与所选评论交给模型。你的身份与回答会公开。",
        "Community credits fund the model. It receives the question, conditions and selected comment. Your identity and the answer will be public.",
    );
    v.p("warning", scope);
    let context = format!(
        "{} · {}\n{}\n{}\n{}\n{}",
        s(&state["user"], "name"),
        s(i, "title"),
        s(q, "body"),
        s(i, "body"),
        s(i, "conditions"),
        scope
    );
    let input = json!({"questionId":q["id"],"version":i["version"],"confirmed":true});
    v.start(t("社区 AI 解答", "Community AI answer"));
    v.job(
        t("申请公开模型解答", "Request a public answer"),
        Cost,
        Op::PublicAnswer,
        "",
        input.clone(),
        &context,
    );
    let comments = a(d, "comments")
        .iter()
        .filter(|c| {
            c["agent"].is_null() && (c["questionId"].is_null() || c["questionId"] == q["id"])
        })
        .collect::<Vec<_>>();
    if !comments.is_empty() {
        v.open(t("附带一条评论申请解答", "Include a comment"));
        for c in comments {
            let mut with_comment = input.clone();
            with_comment["supplementId"] = c["id"].clone();
            let body = s(c, "body");
            v.start(s(c, "author"));
            v.p("line", body);
            v.job(
                t("附带这条评论", "Include this comment"),
                Cost,
                Op::PublicAnswer,
                "",
                with_comment,
                &format!("{context}\n{body}"),
            );
        }
        v.end();
    }
}

fn withdrawals(v: &mut Sheet, state: &V, d: &V, focus: Option<&str>) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let me = &state["user"]["id"];
    let admin = state["user"]["role"] == "admin";
    for p in a(d, "practices")
        .iter()
        .filter(|p| focus.is_none() && (admin || &p["author"] == me))
    {
        let label = format!("{} · {}", s(&p["entry"], "title"), s(p, "id"));
        v.open(&label);
        v.show(&p["entry"]);
        v.p(
            "notice",
            t(
                "撤回后，引用者的原文保留，系统会标明依据变化。",
                "The author’s text is preserved. Changes to supporting evidence will be flagged.",
            ),
        );
        v.quick(
            t("撤回公开实践", "Withdraw report"),
            Remove,
            Op::WithdrawPractice,
            s(p, "id"),
            json!({}),
            &label,
        );
        v.end();
    }
    for answer in a(d, "answers")
        .iter()
        .filter(|answer| focus.is_none_or(|id| answer["questionId"] == id))
    {
        let label = format!("{} · {}", t("公开解答", "Public answer"), s(answer, "id"));
        v.open(&label);
        v.show(&answer["answer"]);
        if !admin && &answer["requestedBy"] != me {
            v.end();
            continue;
        }
        v.quick(
            t("撤回解答，保留问题", "Withdraw answer, keep question"),
            Remove,
            Op::WithdrawAnswer,
            s(answer, "id"),
            json!({}),
            &label,
        );
        v.end();
    }
}
fn interpret(v: &mut Sheet, state: &V, claim: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let text = s(claim, "body");
    if claim["author"] == state["user"]["id"] {
        v.start(t(
            "纠正 AI 对我内容的理解",
            "Correct how AI interprets my content",
        ));
        v.p("line", s(claim, "excerpt"));
        v.p("hint",t("更正会公开，社区 AI 将重新评估相关知识点与结论。你的原文保持不变。","The correction will be public. Community AI will reassess related claims and conclusions. Your original text is preserved."));
        v.field(
            "body",
            t("更正后的知识点", "Corrected claim"),
            text,
            1600,
            true,
        );
        v.job(
            t("核对更正", "Review correction"),
            Public,
            Op::CorrectClaim,
            s(claim, "id"),
            json!({"version":claim["version"],"sourceVersion":claim["sourceVersion"]}),
            text,
        );
    } else {
        v.p("line", text);
        v.p(
            "hint",
            t(
                "仅原作者可以纠正 AI 对自己内容的解读。",
                "Only authors can correct AI interpretations of their own content.",
            ),
        );
    }
    if state["user"]["role"] == "admin" {
        v.start(t("审核知识点", "Review a claim"));
        v.p("line", text);
        v.select(
            "status",
            t("知识点状态", "Claim status"),
            &[
                ("candidate", t("候选", "Candidate")),
                ("reviewed", t("已审核", "Reviewed")),
                ("disputed", t("有争议", "Disputed")),
                ("superseded", t("已被替代", "Superseded")),
            ],
            s(claim, "status"),
            true,
        );
        v.field("reason", t("审核理由", "Review reason"), "", 1000, true);
        v.job(
            t("核对知识点状态", "Review claim status"),
            Moderate,
            Op::ReviewClaim,
            s(claim, "id"),
            json!({"version":claim["version"]}),
            text,
        );
        for concept in a(claim, "concepts") {
            v.start(t("拆分误合并的概念", "Split a merged concept"));
            v.p("line", text);
            v.p("hint", s(concept, "name"));
            v.field("name", t("新概念名称", "New name"), "", 150, true);
            v.field("description", t("概念说明", "Description"), "", 800, false);
            v.job(
                t("核对拆分", "Review split"),
                Moderate,
                Op::Split,
                s(concept, "id"),
                json!({"claimId":claim["id"]}),
                text,
            );
        }
    }
}
