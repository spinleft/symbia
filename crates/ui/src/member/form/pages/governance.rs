use super::*;
pub(super) fn render(v: &mut Sheet, area: &Area, state: &V, d: &V) {
    let en = v.en;
    let t = |a, b| tr(en, a, b);
    let me = &state["user"]["id"];
    let admin = state["user"]["role"] == "admin";
    match area {
        Area::Moderation if admin => {
            v.goto(title(en, &Area::Tasks), Area::Tasks);
            v.open(t("待处理举报", "Incoming reports"));
            for issue in a(d, "reports").iter().filter(|r| r["status"] != "resolved") {
                v.goto(
                    t("查看被举报内容", "Inspect item"),
                    Area::Discussion(s(issue, "itemId").into()),
                );
                v.quick(
                    t("标为已处理", "Resolve"),
                    Moderate,
                    Op::Moderate,
                    "",
                    json!({"action":"resolve","target":issue["id"]}),
                    s(issue, "reason"),
                );
            }
            v.end();
            v.open(t("成员与角色", "Members and roles"));
            for user in a(state, "users")
                .iter()
                .filter(|u| u["id"] != *me && u["id"] != "symbia" && u["role"] != "admin")
            {
                let label = format!("{} · {}", s(user, "name"), s(user, "id"));
                v.start(&label);
                let opts = if user["banned"] == true {
                    vec![("unban", t("解除封禁", "Unban"))]
                } else {
                    vec![
                        ("ban", t("封禁成员", "Ban member")),
                        ("promote", t("授予管理员权限", "Promote to moderator")),
                    ]
                };
                v.select("action", t("角色操作", "Role change"), &opts, "", true);
                v.job(
                    t("核对角色变更", "Review changes"),
                    Moderate,
                    Op::Moderate,
                    "",
                    json!({"target":user["id"]}),
                    &label,
                );
            }
            v.end();
            v.open(t("代理权限", "Agent access"));
            for agent in a(state, "agents") {
                let active = agent["enabled"] == true;
                let label = format!("{} · {}", s(agent, "name"), s(agent, "id"));
                v.quick(
                    if active {
                        t("停用代理", "Disable agent")
                    } else {
                        t("启用代理", "Enable agent")
                    },
                    Moderate,
                    Op::Moderate,
                    "",
                    json!({"target":agent["id"],"action":if active{"disable"}else{"enable"}}),
                    &label,
                );
            }
            v.end();
            v.open(t("审核公开内容", "Review public items"));
            for i in a(state, "items") {
                v.goto(s(i, "title"), Area::Discussion(s(i, "id").into()));
            }
            v.end();
            v.open(t("统计与审计", "Metrics and audit"));
            v.show(&d["metrics"]);
            v.show(&d["audit"]);
            v.end();
        }
        Area::Tasks => {
            for task in a(state, "tasks") {
                let id = s(task, "id");
                let label = format!("{} · {}", s(task, "title"), s(task, "status"));
                v.open(&label);
                v.goto(
                    t("查看关联内容", "Inspect source"),
                    Area::Discussion(s(task, "itemId").into()),
                );
                if task["status"] == "open" {
                    v.quick(
                        t("领取任务", "Claim"),
                        Access,
                        Op::Claim,
                        id,
                        json!({}),
                        &label,
                    );
                }
                if task["status"] == "claimed" && task["owner"] == *me && task["automated"] != true
                {
                    v.start(t("提交供独立审核", "Submit for independent review"));
                    v.field("result", t("提交结果", "Result"), "", 12000, true);
                    v.field("source", t("来源", "Source"), "", 512, false);
                    v.check("challenge", t("这是反例", "Counterevidence"), false);
                    v.job(
                        t("预览提交", "Preview submission"),
                        Public,
                        Op::SubmitTask,
                        id,
                        json!({}),
                        &label,
                    );
                    v.quick(
                        t("释放任务", "Release"),
                        Remove,
                        Op::Release,
                        id,
                        json!({}),
                        &label,
                    );
                }
                v.p("line", s(task, "result"));
                v.p("hint", s(task, "source"));
                if admin && task["status"] == "submitted" && task["owner"] != *me {
                    review(v, Op::ReviewTask, id, &label);
                }
                v.end();
            }
            if a(state, "tasks").is_empty() {
                v.p("hint", t("暂无任务。", "No tasks."));
            }
        }
        _ => v.p("hint", t("需要相应权限。", "Permission required.")),
    }
}
fn review(v: &mut Sheet, op: Op, id: &str, label: &str) {
    for accept in [true, false] {
        v.quick(
            if accept {
                tr(v.en, "采纳并公开", "Accept and publish")
            } else {
                tr(v.en, "驳回", "Reject")
            },
            Moderate,
            op,
            id,
            json!({"accept":accept}),
            label,
        );
    }
}
