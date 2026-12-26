//! A private, browser-session-only panel. It never joins the public projection,
//! URL, browser history, change cursor, static HTML or persisted preferences.
use super::*;
mod form;
mod portal;
use symbia_client::browser::workspace::Area;
use wasm_bindgen::{JsCast, closure::Closure};
pub(crate) fn connect(cx: &mut Context<Reader>) {
    let view = cx.weak_entity();
    let mut app = cx.to_async();
    let open = Closure::wrap(Box::new(move || {
        let Some(location) = web_sys::window().map(|w| w.location()) else {
            return;
        };
        let path = location.pathname().unwrap_or_default();
        let route = path.trim_matches('/');
        let section = match route {
            "new" => Section::Compose,
            "settings" | "ask" | "agent" => Section::Settings,
            "attempts" => Section::Attempts,
            "experiences" => Section::Experiences,
            "saved"
                if location.search().is_ok_and(|s| {
                    s.trim_start_matches('?')
                        .split('&')
                        .any(|part| part == "tab=recommended")
                }) =>
            {
                Section::Recommended
            }
            "saved" | "proposals" => Section::Saved,
            "automations" => Section::Automations,
            "notifications" => Section::Inbox,
            "admin" => Section::Admin,
            _ => return,
        };
        let _ = view.update(&mut app, |reader, cx| {
            if reader.personal.is_none() && host::visible() {
                let area = Area::direct(
                    route,
                    &location.search().unwrap_or_default(),
                    &location.hash().unwrap_or_default(),
                );
                reader.open_section_at(section, area, cx);
            }
        });
    }) as Box<dyn FnMut()>);
    if web_sys::window().is_some_and(|w| {
        w.add_event_listener_with_callback("symbia:workspace", open.as_ref().unchecked_ref())
            .is_ok()
    }) {
        open.forget();
    }
}
use symbia_client::browser::{
    Decision, Draft, Kind, Pause, PrivateView, Run, Section, Session, Submission,
};

#[derive(Clone)]
pub enum Edit {
    Tools(Area),
    Correct(String),
    Questions(String, Option<String>),
    Open(Section),
    Close,
    Draft(String),
    Review,
    Action(Submission),
    Confirm,
    Revise,
}

pub struct Personal {
    portal: Option<portal::Portal>,
    section: Section,
    expected_owner: Option<String>,
    actor: Option<(Session, PrivateView)>,
    title: Entity<Search>,
    body: Entity<Search>,
    draft: Option<String>,
    review: Option<(Submission, String)>,
    busy: bool,
    problem: Option<Decision>,
    request: Option<gpui::Task<()>>,
}
impl Personal {
    fn draft(&self) -> Option<&Draft> {
        let (session, PrivateView::Automations(state)) = self.actor.as_ref()? else {
            return None;
        };
        let id = self.draft.as_ref()?;
        state
            .drafts
            .iter()
            .find(|d| session.can_review() && d.reviewable() && d.id == *id)
    }
    fn populate(&self, cx: &mut Context<Reader>) {
        if let Some(d) = self.draft() {
            self.title.update(cx, |s, cx| {
                s.reset(d.title.clone());
                cx.notify();
            });
            self.body.update(cx, |s, cx| {
                s.reset(d.body.clone());
                cx.notify();
            });
        }
    }
    fn invalidate(&mut self, cx: &mut Context<Reader>) {
        self.actor = None;
        self.draft = None;
        self.review = None;
        self.title.update(cx, |s, _| s.reset(String::new()));
        self.body.update(cx, |s, _| s.reset(String::new()));
    }
}
fn field(cx: &mut Context<Reader>, placeholder: &str, limit: usize) -> Entity<Search> {
    cx.new(|cx| {
        let mut input = Search::new(cx);
        input.placeholder = placeholder.to_owned();
        input.limit = limit;
        input
    })
}
fn cmd(edit: Edit) -> Command {
    Command::Member(edit)
}
impl Reader {
    pub fn dismiss_private(&mut self, cx: &mut Context<Self>) {
        if self.personal.take().is_some() {
            cx.notify();
        }
    }
    fn open_section(&mut self, section: Section, cx: &mut Context<Self>) {
        self.open_section_at(section, None, cx);
    }
    fn open_section_at(&mut self, section: Section, area: Option<Area>, cx: &mut Context<Self>) {
        let area = area
            .or_else(|| (section == Section::Compose).then(|| Area::Create(Default::default())));
        let attempt = section == Section::Try;
        let owner = self
            .personal
            .as_ref()
            .and_then(|p| p.expected_owner.clone());
        let mut panel = Personal {
            portal: None,
            section,
            expected_owner: owner.clone(),
            actor: None,
            draft: None,
            review: None,
            busy: true,
            problem: None,
            request: None,
            title: field(
                cx,
                if attempt {
                    self.t("尝试条件", "Trial conditions")
                } else {
                    self.t("标题", "Title")
                },
                if attempt { 500 } else { 180 },
            ),
            body: field(
                cx,
                match section {
                    Section::Try => self.t("希望验证的结果", "Expected result"),
                    Section::Compose | Section::Automations => self.t("正文", "Post body"),
                    _ => self.t("写下公开评论", "Public comment"),
                },
                if attempt { 500 } else { 12000 },
            ),
        };
        let api = self
            .transport
            .api
            .for_instance(self.state.instance_id.as_deref());
        panel.request = Some(cx.spawn(async move |view, cx| {
            let result = api.member(section, owner.as_deref()).await;
            let _ = view.update(cx, |reader, cx| {
                if !host::visible() {
                    reader.dismiss_private(cx);
                    return;
                }
                if let Some(panel) = reader.personal.as_mut() {
                    panel.busy = false;
                    match result {
                        Ok(data)
                            if reader
                                .state
                                .instance_id
                                .as_ref()
                                .is_some_and(|id| *id != data.0.instance_id) =>
                        {
                            panel.problem = Some(Decision::Changed)
                        }
                        Ok(mut data) => {
                            reader.state.instance_id = Some(data.0.instance_id.clone());
                            if section == Section::Recommended {
                                // The personalized order belongs to this authenticated
                                // session. Never put it into ReaderState or navigation.
                                let session = &mut data.0;
                                presentation::rank_for_member(
                                    &mut session.items,
                                    session
                                        .marks
                                        .iter()
                                        .map(|m| (m.kind.as_str(), m.target.as_str())),
                                    chrono::Utc::now().timestamp_millis(),
                                );
                            }
                            panel.expected_owner = Some(data.0.user.id.clone());
                            panel.actor = Some(data);
                        }
                        Err(e) => panel.problem = Some(e),
                    }
                    if let Some(area) = area {
                        reader.tools(area, cx);
                    }
                    cx.notify();
                }
            });
        }));
        self.personal = Some(panel);
        self.menu = false;
        cx.notify();
    }
    pub fn edit(&mut self, edit: Edit, cx: &mut Context<Self>) {
        if let Edit::Questions(id, question) = edit {
            self.open_section_at(Section::Saved, Some(Area::PublicAnswer(id, question)), cx);
            return;
        }
        if let Edit::Correct(id) = edit {
            self.open_section_at(Section::Saved, Some(Area::Interpret(id)), cx);
            return;
        }
        if let Edit::Tools(area) = edit {
            if self.personal.is_none() {
                self.open_section_at(Section::Saved, Some(area), cx);
            } else {
                self.tools(area, cx);
            }
            return;
        }
        if let Edit::Open(section) = edit {
            self.open_section(section, cx);
            return;
        }
        if matches!(edit, Edit::Close) {
            self.personal = None;
            cx.notify();
            return;
        }
        let Some(panel) = self.personal.as_mut() else {
            return;
        };
        let Some((data, _)) = &panel.actor else {
            return;
        };
        if panel.busy {
            return;
        }
        let item = match self.state.result.as_ref() {
            Some(Ok(Page::Item(detail))) => Some(&detail.item),
            _ => None,
        };
        match edit {
            Edit::Draft(id) => {
                panel.draft = Some(id);
                panel.populate(cx);
            }
            Edit::Revise if panel.problem != Some(Decision::Unknown) => {
                panel.review = None;
                panel.problem = None;
            }
            Edit::Review | Edit::Action(_) => {
                let body = panel.body.read(cx).value.trim().to_owned();
                let title = panel.title.read(cx).value.trim().to_owned();
                let submission = if let Edit::Action(s) = edit {
                    s
                } else {
                    match (panel.section, item) {
                        (Section::Automations, _) if !title.is_empty() && !body.is_empty() => {
                            let Some(d) = panel.draft() else { return };
                            let id = d.id.clone();
                            let revision = d.revision;
                            if title != d.title || body != d.body {
                                Submission::DraftEdit {
                                    id,
                                    revision,
                                    title,
                                    body,
                                }
                            } else {
                                Submission::DraftPost {
                                    id,
                                    revision,
                                    title,
                                    body,
                                }
                            }
                        }
                        (Section::Participate, Some(item)) if !body.is_empty() => {
                            Submission::Comment {
                                item: item.id.clone(),
                                body,
                            }
                        }
                        (Section::Try, Some(item)) => Submission::Try {
                            item: item.id.clone(),
                            version: item.version,
                            conditions: title,
                            expected: body,
                        },
                        _ => {
                            panel.problem = Some(Decision::Rejected);
                            cx.notify();
                            return;
                        }
                    }
                };
                let Some(key) = web_sys::window()
                    .and_then(|w| w.crypto().ok())
                    .map(|c| c.random_uuid())
                else {
                    panel.problem = Some(Decision::Rejected);
                    cx.notify();
                    return;
                };
                panel.review = Some((submission, key));
                panel.problem = None;
            }
            Edit::Confirm => {
                let Some((payload, key)) = panel.review.clone() else {
                    return;
                };
                let api = self.transport.api.for_instance(Some(&data.instance_id));
                let owner = data.user.id.clone();
                panel.busy = true;
                panel.problem = None;
                panel.request = Some(cx.spawn(async move |view, cx| {
                    let mut result = api.submit(&owner, &payload, &key).await;
                    let mut updated = None;
                    if let Submission::DraftEdit { id, revision, .. } = &payload
                        && matches!(result, Ok(None))
                    {
                        match api.member(Section::Automations, Some(&owner)).await {
                            Ok((session, PrivateView::Automations(state)))
                                if session.can_review()
                                    && state.drafts.iter().any(|d| {
                                        d.id == *id
                                            && d.reviewable()
                                            && revision.checked_add(1) == Some(d.revision)
                                    }) =>
                            {
                                updated = Some((session, PrivateView::Automations(state)));
                            }
                            Err(Decision::Changed) => result = Err(Decision::Changed),
                            Err(Decision::SignedOut) => result = Err(Decision::SignedOut),
                            _ => result = Err(Decision::DraftStale),
                        }
                    }
                    let _ = view.update(cx, |reader, cx| {
                        if !host::visible() {
                            reader.dismiss_private(cx);
                            return;
                        }
                        let Some(panel) = reader.personal.as_mut() else {
                            return;
                        };
                        panel.busy = false;
                        match result {
                            Ok(Some(id)) => reader.go(Location::new(Route::Item(id)), cx),
                            Ok(None) if updated.is_some() => {
                                panel.review = None;
                                panel.actor = updated;
                                panel.populate(cx);
                            }
                            Ok(None) if matches!(payload, Submission::Try { .. }) => {
                                reader.open_section(Section::Attempts, cx)
                            }
                            Ok(None) if matches!(payload, Submission::Comment { .. }) => {
                                reader.load(cx)
                            }
                            Ok(None) => {
                                let section = panel.section;
                                reader.open_section(section, cx);
                            }
                            Err(e) => {
                                let e = if panel.draft.is_some() && e == Decision::Unknown {
                                    Decision::DraftUnknown
                                } else {
                                    e
                                };
                                if matches!(
                                    e,
                                    Decision::Changed
                                        | Decision::SignedOut
                                        | Decision::DraftStale
                                        | Decision::DraftUnknown
                                ) {
                                    panel.invalidate(cx);
                                }
                                panel.problem = Some(e);
                            }
                        }
                        cx.notify();
                    });
                }));
            }
            _ => {}
        }
        cx.notify();
    }
    pub fn private_view(&self, panel: &Personal, cx: &mut Context<Self>) -> AnyElement {
        let p = self.colors();
        let t = |a, b| self.t(a, b);
        let mut body = div()
            .id(format!(
                "private-{}-{}",
                panel.section as u8,
                panel.review.is_some()
            ))
            .flex()
            .flex_col()
            .flex_1()
            .min_h_0()
            .gap_3()
            .overflow_y_scroll()
            .p_3()
            .bg(p.paper)
            .rounded_lg();
        let title = panel.actor.as_ref().map_or_else(
            || t("个人空间", "Workspace").to_owned(),
            |(data, _)| format!("{}  ·  {}", data.user.name, t("仅自己可见", "Private")),
        );
        body = body.child(
            div()
                .flex()
                .items_center()
                .justify_between()
                .child(div().text_color(p.accent).child(title))
                .child(self.button("close-private", t("关闭", "Close"), cmd(Edit::Close), cx)),
        );
        if let Some(problem) = panel.problem {
            body = body.child(div().text_color(p.warn).child(match problem {
                Decision::DraftStale => t(
                    "草稿版本、来源或权限已变更。请刷新后重新审核。",
                    "Draft, sources or access changed. Reload and review again.",
                ),
                Decision::DraftUnknown => t(
                    "结果未确认。请刷新草稿并核对发布记录。",
                    "Result uncertain. Reload drafts and check publication status.",
                ),
                Decision::Changed => t(
                    "账号已变更，请重新打开。",
                    "Account changed. Reopen this panel.",
                ),
                Decision::SignedOut => t(
                    "请在浏览器中登录或检查权限。",
                    "Sign in or check your permissions.",
                ),
                Decision::Unknown => t(
                    "未能确认提交结果。重试将沿用原请求编号。",
                    "Result unknown. Retry reuses the original request ID.",
                ),
                Decision::Rejected => t(
                    "操作未完成，请核对表单、权限和网络。",
                    "Check the fields, permissions and connection.",
                ),
            }));
        }
        if panel.busy {
            return body.child(t("正在核对…", "Checking…")).into_any_element();
        }
        let Some((data, view)) = &panel.actor else {
            if matches!(
                panel.problem,
                Some(Decision::DraftStale | Decision::DraftUnknown)
            ) {
                return body
                    .child(self.button(
                        "reload-drafts",
                        t("重新读取草稿", "Reload drafts"),
                        cmd(Edit::Open(Section::Automations)),
                        cx,
                    ))
                    .into_any_element();
            }
            return body
                .child(form::Impact::Public.warning(self.en))
                .child(self.button(
                    "github-login",
                    t("通过 GitHub 注册或登录", "Register or sign in with GitHub"),
                    Command::Open("/api/v1/auth/github".into()),
                    cx,
                ))
                .child(self.button(
                    "session-retry",
                    t("重新检查登录状态", "Check sign-in again"),
                    cmd(Edit::Open(panel.section)),
                    cx,
                ))
                .into_any_element();
        };
        if let Some((submission, _)) = &panel.review {
            let public = matches!(
                submission,
                Submission::Comment { .. } | Submission::DraftPost { .. }
            );
            let pause = matches!(submission, Submission::Pause { .. });
            let text = match submission {
                Submission::DraftEdit {
                    revision,
                    title,
                    body,
                    ..
                } => format!(
                    "{} v{revision}\n{title}\n\n{body}",
                    t("修改私密草稿", "Edit private draft")
                ),
                Submission::DraftPost {
                    revision,
                    title,
                    body,
                    ..
                } => format!("v{revision}\n{title}\n\n{body}"),
                Submission::Comment { body, .. } => body.clone(),
                Submission::Try {
                    version,
                    conditions,
                    expected,
                    ..
                } => format!("v{version}\n{conditions}\n{expected}"),

                Submission::Mark {
                    kind,
                    target,
                    enabled,
                } => format!("{}\n{}", self.mark_label(*kind, *enabled), target),
                Submission::ReadAll => {
                    t("将全部通知标记为已读", "Mark every notification as read").into()
                }
                Submission::Pause { kind, label, .. } => format!(
                    "{}\n{}\n{}",
                    label,
                    match kind {
                        Pause::Rule => t(
                            "暂停自动化，取消待执行任务。",
                            "Pause this rule and cancel queued jobs."
                        ),
                    },
                    t(
                        "已发出的请求仍可能产生费用。",
                        "Requests already sent may still incur costs."
                    )
                ),
            };
            body = body
                .child(
                    div()
                        .font_weight(FontWeight::BOLD)
                        .text_color(if public || pause { p.warn } else { p.accent })
                        .child(if matches!(submission, Submission::DraftEdit { .. }) {
                            t(
                                "仅保存私密新版本，保存后请重新核对。",
                                "Save a private revision and review it again.",
                            )
                        } else if public {
                            form::Impact::Public.warning(self.en)
                        } else if pause {
                            t("核对暂停影响", "Review before pausing")
                        } else {
                            t("核对变更", "Review change")
                        }),
                )
                .child(div().p_3().bg(p.page).child(text))
                .child(self.button(
                    "confirm",
                    if public {
                        t("确认公开发布", "Publish publicly")
                    } else if matches!(submission, Submission::DraftEdit { .. }) {
                        t("确认私密保存", "Save private revision")
                    } else if pause {
                        t("确认暂停", "Confirm pause")
                    } else {
                        t("确认保存", "Save")
                    },
                    cmd(Edit::Confirm),
                    cx,
                ));
            if panel.problem != Some(Decision::Unknown) {
                body =
                    body.child(self.button("revise", t("返回修改", "Edit"), cmd(Edit::Revise), cx));
            }
            return body.into_any_element();
        }
        if let Some(d) = panel.draft() {
            return body
                .child(format!(
                    "{}  ·  v{}  ·  {}",
                    t("审核私密草稿", "Review private draft"),
                    d.revision,
                    t(
                        "修改后请先私密保存，再预览公开内容。",
                        "Save edits privately before previewing publication."
                    )
                ))
                .child(panel.title.clone())
                .child(panel.body.clone())
                .child(self.button(
                    "draft-review",
                    t(
                        "核对修改或预览公开帖子",
                        "Review edits or preview public post",
                    ),
                    cmd(Edit::Review),
                    cx,
                ))
                .child(self.button(
                    "draft-cancel",
                    t("放弃未保存的修改并返回", "Discard unsaved edits and return"),
                    cmd(Edit::Open(Section::Automations)),
                    cx,
                ))
                .child(div().flex_none().p_3().bg(p.page).child(format!(
                    "{}  ·  v{}\n{}\n{}",
                    t("当前私密版本", "Current private version"),
                    d.revision,
                    d.title,
                    d.body
                )))
                .into_any_element();
        }
        if matches!(panel.section, Section::Participate | Section::Try) {
            if let Some(Ok(Page::Item(d))) = &self.state.result {
                body = body.child(format!("{}   v{}", d.item.title, d.item.version));
                if panel.section == Section::Participate {
                    let mut actions = div()
                        .flex()
                        .flex_wrap()
                        .gap_1()
                        .child(self.mark_button(data, Kind::Bookmark, &d.item.id, "", cx))
                        .child(self.mark_button(data, Kind::Subscribe, &d.item.id, "", cx));
                    if !d.item.author.is_empty() && data.user.id != d.item.author {
                        actions = actions.child(self.mark_button(
                            data,
                            Kind::Creator,
                            &d.item.author,
                            "",
                            cx,
                        ));
                    }
                    body = body.child(actions);
                }
            }
            if panel.section != Section::Participate {
                body = body.child(panel.title.clone());
            }
            body = body.child(panel.body.clone()).child(self.button(
                "review",
                if panel.section == Section::Try {
                    t("检查私密记录", "Review private record")
                } else {
                    t("预览公开内容", "Preview public content")
                },
                cmd(Edit::Review),
                cx,
            ));
            if let Some(Ok(Page::Item(d))) = &self.state.result {
                body = body.child(self.button(
                    "more-actions",
                    t("回复、反馈与审核", "Replies, outcomes and review"),
                    cmd(Edit::Tools(Area::Discussion(d.item.id.clone()))),
                    cx,
                ));
            }
            return body.into_any_element();
        }
        let mut tabs = div().flex_none().flex().flex_wrap().gap_1();
        for (index, (section, label)) in [
            (Section::Saved, t("收藏", "Saved")),
            (Section::Following, t("关注", "Following")),
            (Section::Inbox, t("通知", "Inbox")),
            (Section::Attempts, t("尝试", "Attempts")),
            (Section::Alerts, t("提醒", "Alerts")),
            (Section::Experiences, t("经验", "Experiences")),
            (Section::Settings, t("设置", "Settings")),
            (Section::Ledger, t("模型账本", "Model usage")),
            (Section::Automations, t("自动化", "Automation")),
            (Section::Admin, t("治理", "Moderation")),
            (Section::Recommended, t("兴趣推荐", "For me")),
        ]
        .into_iter()
        .enumerate()
        {
            if section == Section::Admin && data.user.role != "admin" {
                continue;
            }
            tabs = tabs.child(
                self.button(
                    format!("account-{index}"),
                    label,
                    cmd(Edit::Open(section)),
                    cx,
                )
                .when(panel.section == section, |s| {
                    s.bg(p.tint).border_color(p.accent)
                }),
            );
        }

        let (work_label, area) = match panel.section {
            Section::Attempts => (
                t("继续尝试", "Continue a trial"),
                Area::Attempts(String::new(), 0),
            ),
            Section::Experiences => (
                t("管理经验", "Manage experiences"),
                Area::Experiences(String::new(), 0, String::new()),
            ),
            Section::Alerts => (t("管理提醒", "Manage alerts"), Area::Alerts(String::new())),
            Section::Settings | Section::Ledger => {
                (t("模型与额度", "Models & limits"), Area::Models)
            }
            Section::Automations => (t("项目与规则", "Projects & rules"), Area::Automation),
            Section::Admin => (t("处理治理事项", "Moderate"), Area::Moderation),
            _ => (t("个人工作台", "Workspace tools"), Area::Privacy),
        };
        let tools = div()
            .flex()
            .flex_none()
            .flex_wrap()
            .items_center()
            .gap_2()
            .child(self.button(
                "reload-private",
                t("刷新", "Refresh"),
                cmd(Edit::Open(panel.section)),
                cx,
            ))
            .child(self.button("workbench", work_label, cmd(Edit::Tools(area)), cx))
            .child(self.button(
                "proposal-inbox",
                format!(
                    "{} · {}",
                    t("投稿待审箱", "Review proposals"),
                    data.proposal_count
                ),
                cmd(Edit::Tools(Area::Proposals(String::new()))),
                cx,
            ));
        body = body.child(tabs).child(tools);

        let mut n = 0;
        let record = |text: String| div().flex_none().p_3().bg(p.page).rounded_md().child(text);

        let enabled = |yes| {
            if yes {
                t("已启用", "On")
            } else {
                t("已关闭", "Off")
            }
        };
        let pause = |kind: Pause, id: &str, label: &str, cx: &mut Context<Self>| {
            self.button(
                format!("pause-{id}"),
                t("暂停", "Pause"),
                cmd(Edit::Action(Submission::Pause {
                    kind,
                    id: id.to_owned(),
                    label: label.to_owned(),
                })),
                cx,
            )
        };
        match view {
            PrivateView::Ledger(runs) => {
                body=body.child(t("最近 30 次个人调用。预留与费用未确定的请求不代表实际扣费。","Latest 30 personal calls. Reserved or uncertain amounts are not final charges."));
                for run in runs {
                    n += 1;
                    body = body.child(record(self.describe_run(run)));
                }
            }
            PrivateView::Automations(state) => {
                n += 1;
                body = body.child(record(format!(
                    "{}  ·  {}  ·  {} {}  ·  {} {}  ·  {} {}",
                    enabled(state.enabled),
                    state.worker,
                    state.projects.len(),
                    t("个项目", "projects"),
                    state.rules.len(),
                    t("条规则", "rules"),
                    state.drafts.len(),
                    t("份草稿", "drafts")
                )));
                for rule in &state.rules {
                    let project = state
                        .projects
                        .iter()
                        .find(|p| p.id == rule.project_id)
                        .map_or("—", |p| p.name.as_str());
                    let label = format!("{}  ·  {}  ·  {}", project, rule.action, rule.model);
                    let mut card = record(format!(
                        "{}\n{}   {} / {} {}  ·  {} {}\n{} {}",
                        label,
                        t("本月用量", "Monthly usage"),
                        rule.spent,
                        rule.monthly_limit,
                        rule.unit,
                        t("到期", "Expires"),
                        rule.expires_at,
                        if rule.paused {
                            t("已暂停", "Paused")
                        } else {
                            t("下次执行", "Next run")
                        },
                        if rule.paused {
                            rule.reason.as_deref().unwrap_or("—")
                        } else {
                            rule.next_run_at
                                .as_deref()
                                .unwrap_or(t("事件触发", "On trigger"))
                        }
                    ));
                    if !rule.paused {
                        card = card.child(pause(Pause::Rule, &rule.id, &label, cx));
                    }
                    body = body.child(card);
                }
                for draft in &state.drafts {
                    let mut card = record(format!(
                        "{}  ·  {}\n{}",
                        t("私密草稿", "Private draft"),
                        draft.status,
                        draft.title
                    ));
                    if draft.reviewable() && data.can_review() {
                        card = card.child(self.button(
                            format!("draft-{}", draft.id),
                            t("审核发帖草稿", "Review post draft"),
                            cmd(Edit::Draft(draft.id.clone())),
                            cx,
                        ));
                    }
                    body = body.child(card);
                }
                for job in &state.jobs {
                    body = body.child(record(format!(
                        "{}  ·  {}  ·  {}",
                        t("任务", "Job"),
                        job.trigger,
                        job.status
                    )));
                }
            }
            PrivateView::Admin(state) => {
                for q in &state.queue {
                    n += 1;
                    body = body.child(record(format!(
                        "{}  ·  {}  ·  {}",
                        t("维护队列", "Queue"),
                        q.status,
                        q.count
                    )));
                }
                for issue in &state.reports {
                    n += 1;
                    body = body.child(record(format!(
                        "{}  ·  {}\n{}",
                        t("举报", "Report"),
                        issue.status,
                        issue.reason
                    )));
                }
                for run in &state.runs {
                    n += 1;
                    body = body.child(record(self.describe_run(run)));
                }
                for a in &state.audit {
                    n += 1;
                    body = body.child(record(format!(
                        "{}  ·  {}  ·  {}",
                        t("审计", "Audit"),
                        a.created_at,
                        a.action
                    )));
                }
            }
            PrivateView::Session if panel.section == Section::Settings => {
                n += 1;
                body = body.child(record(format!(
                    "{}  ·  {}",
                    t("私密经验模式", "Experience mode"),
                    match data.experience_mode.as_deref() {
                        Some("private") => t("主动检索和私存", "Proactive retrieval and saving"),
                        Some("manual") => t("手动", "Manual"),
                        _ => t("关闭", "Off"),
                    },
                )));
                body = body.child(self.button(
                    "privacy",
                    t("个人代理与隐私", "Agent & privacy"),
                    cmd(Edit::Tools(Area::Privacy)),
                    cx,
                ));
                body = body.child(t("个人模型连接", "Personal model connections"));
                if data.connections.is_empty() {
                    body = body.child(t("暂无连接", "No connections"));
                }
                for c in &data.connections {
                    body = body.child(record(format!(
                        "{}  ·  {}  ·  {}\n{} {} / {} {}",
                        c.name,
                        c.provider,
                        enabled(c.ready),
                        t("本月用量", "Monthly usage"),
                        c.spent,
                        display(&c.monthly_limit),
                        c.unit.as_deref().unwrap_or("USD")
                    )));
                }
                body = body.child(
                    div()
                        .flex()
                        .flex_wrap()
                        .gap_1()
                        .child(self.button(
                            "ask",
                            t("个人问答", "Personal chat"),
                            cmd(Edit::Tools(Area::Ask)),
                            cx,
                        ))
                        .child(self.button(
                            "connect",
                            t("接入助手", "Connect assistant"),
                            cmd(Edit::Tools(Area::Keys)),
                            cx,
                        )),
                );
            }

            PrivateView::Attempts(list) => {
                for a in list {
                    n += 1;
                    body = body.child(record(format!(
                        "{}  ·  {}\n{} v{}   /   {} {}\n{}\n{}\n{}",
                        a.title,
                        a.status,
                        t("试用", "Tried"),
                        a.used_version,
                        t("当前", "Current"),
                        a.current_version.map_or("—".into(), |v| format!("v{v}")),
                        a.conditions,
                        a.expected,
                        if a.tracking {
                            t("已启用提醒", "Tracking on")
                        } else {
                            t("未跟踪", "Tracking off")
                        }
                    )));
                }
            }
            PrivateView::Experiences(list) => {
                for experience in list {
                    let report = &experience.entry;
                    n += 1;
                    body = body.child(record(format!(
                        "{} · {} · {}\n{}\n{}",
                        experience.space,
                        report.title,
                        report.outcome,
                        report.conditions,
                        report.summary
                    )));
                }
            }
            PrivateView::Alerts(list) => {
                for a in list {
                    n += 1;
                    body = body.child(record(format!(
                        "{}  ·  {}\nv{} → {}",
                        a.title,
                        a.action,
                        a.used_version,
                        a.current_version.map_or("—".into(), |v| format!("v{v}"))
                    )));
                }
            }
            PrivateView::Session if panel.section == Section::Inbox => {
                let unread = data.notifications.iter().filter(|n| !n.read).count();
                if unread > 0 {
                    body = body.child(self.button(
                        "read-notices",
                        format!("{}  ·  {}", unread, t("全部标为已读", "Mark all as read")),
                        cmd(Edit::Action(Submission::ReadAll)),
                        cx,
                    ));
                }
                for notice in &data.notifications {
                    n += 1;
                    let location = Location::discussion(
                        &notice.item_id,
                        notice.comment_id.as_deref(),
                        notice.question_id.as_deref(),
                    );
                    body = body.child(self.button(
                        format!("notice-{n}"),
                        format!(
                            "{}  {}\n{}",
                            if notice.read {
                                t("已读", "Read")
                            } else {
                                t("未读", "Unread")
                            },
                            notice.title,
                            notice.text
                        ),
                        Command::Go(location),
                        cx,
                    ));
                }
            }

            PrivateView::Session if panel.section == Section::Recommended => {
                body=body.child(t(
                    "根据关注的作者、赞同和收藏的标签，结合热度与时间排列。仅此窗口可见。",
                    "Ranked by your followed authors, tags of liked and saved items, activity and recency. Visible only here."
                ));
                for item in &data.items {
                    n += 1;
                    let label = format!(
                        "{}\n{} · {}",
                        item.title,
                        item.author,
                        item.tags.join(" · ")
                    );
                    body = body.child(self.button(
                        format!("suggestion-{n}"),
                        label,
                        Command::to(Route::Item(item.id.clone())),
                        cx,
                    ));
                }
            }
            PrivateView::Session => {
                for item in &data.items {
                    let saved = data.marks.iter().any(|m| {
                        if panel.section == Section::Saved {
                            m.kind == "bookmark" && m.target == item.id
                        } else {
                            match m.kind.as_str() {
                                "creator" => m.target == item.author,
                                "subscribe" => m.target == item.id,
                                _ => false,
                            }
                        }
                    });
                    if saved {
                        n += 1;
                        body = body.child(self.button(
                            format!("saved-{n}"),
                            item.title.clone(),
                            Command::to(Route::Item(item.id.clone())),
                            cx,
                        ));
                    }
                }
            }
        }
        if n == 0 {
            body = body.child(t("暂无记录", "No records"));
        }

        body.into_any_element()
    }
    fn mark_label(&self, kind: Kind, enable: bool) -> &'static str {
        match (kind, enable) {
            (Kind::Bookmark, true) => self.t("收藏", "Save"),
            (Kind::Bookmark, false) => self.t("取消收藏", "Unsave"),
            (Kind::Subscribe, true) => self.t("订阅更新", "Subscribe"),
            (Kind::Subscribe, false) => self.t("取消订阅", "Unsubscribe"),
            (Kind::Creator, true) => self.t("关注作者", "Follow author"),
            (Kind::Creator, false) => self.t("取消关注作者", "Unfollow author"),
        }
    }
    fn mark_button(
        &self,
        data: &Session,
        kind: Kind,
        target: &str,
        name: &str,
        cx: &mut Context<Self>,
    ) -> Stateful<Div> {
        let enabled = !data.marked(kind, target);
        let label = self.mark_label(kind, enabled);
        let title = if name.is_empty() {
            label.to_owned()
        } else {
            format!("{label} · {name}")
        };
        let submission = Submission::Mark {
            kind,
            target: target.to_owned(),
            enabled,
        };
        self.button(
            format!("mark-{}-{target}", kind as u8),
            title,
            cmd(Edit::Action(submission)),
            cx,
        )
    }
    fn describe_run(&self, r: &Run) -> String {
        let t = |a, b| self.t(a, b);
        let purpose = match r.purpose.as_str() {
            "interactive" => t("个人问答", "Personal chat"),
            "automation" => t("自动化", "Automation"),
            "maintenance" => t("公共维护", "Public maintenance"),
            "answer" => t("公开解答", "Public answer"),
            other => other,
        };
        let status = match r.billing.as_str() {
            "uncertain" => t("费用未确定", "Cost uncertain"),
            "reserved" => t("已预留", "Reserved"),
            "charged" => t("已计费", "Charged"),
            other => other,
        };
        let unit = r.unit.as_deref().unwrap_or("USD");
        format!(
            "{}   ·   {}  /  {}\n{}  ·  {}  ·  {} {}   ·   {} {} {}\n{}  {}",
            purpose,
            r.provider.as_deref().unwrap_or("—"),
            r.model.as_deref().unwrap_or("—"),
            r.run_status,
            status,
            display(&r.amount),
            unit,
            t("预留", "Reserved"),
            display(&r.reserved),
            unit,
            r.created_at,
            r.failure_code.as_deref().unwrap_or("")
        )
    }
}
fn display(value: &Option<impl std::fmt::Display>) -> String {
    value
        .as_ref()
        .map_or_else(|| "—".into(), ToString::to_string)
}
