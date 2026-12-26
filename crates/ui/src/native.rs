//! The native attempt panel lives outside public navigation, cache and history.
use super::*;
use symbia_client::native::{Attempts, Connection, Error, Pairing, Record, Session};
pub(super) fn enabled() -> bool {
    host::read_setting("symbia-native-auth").as_deref() == Some("on")
}

#[derive(Clone)]
pub enum Edit {
    Open,
    Close,
    Connect,
    Disconnect,
    Load(u32),
    Select(Option<usize>),
    Outcome(Option<&'static str>),
    Review,
    Confirm,
    Revise,
}
enum Reply {
    Browser(Pairing),
    Connected(Session),
    Rows(u32, Connection, Attempts),
    Saved(u32),
    Disconnected,
}
pub struct Panel {
    visible: bool,
    session: Option<Session>,
    info: Option<Connection>,
    task: Option<gpui::Task<()>>,
    watcher: Option<gpui::Task<()>>,
    comparison: Option<String>,
    message: String,
    offset: u32,
    rows: Option<Attempts>,
    index: Option<usize>,
    action: Entity<Search>,
    observation: Entity<Search>,
    outcome: Option<&'static str>,
    draft: Option<Record>,
}
impl Panel {
    fn new(cx: &mut Context<Reader>) -> Self {
        let mut input = |label: &str| {
            cx.new(|cx| {
                let mut s = Search::new(cx);
                s.limit = 500;
                s.placeholder = label.into();
                s
            })
        };
        Self {
            visible: true,
            session: None,
            info: None,
            task: None,
            watcher: None,
            comparison: None,
            message: String::new(),
            offset: 0,
            rows: None,
            index: None,
            action: input("步骤 · Action"),
            observation: input("观察结果 · Observation"),
            outcome: None,
            draft: None,
        }
    }
    fn clear_edit(&mut self, cx: &mut Context<Reader>) {
        self.action.update(cx, |s, cx| {
            s.reset(String::new());
            cx.notify()
        });
        self.observation.update(cx, |s, cx| {
            s.reset(String::new());
            cx.notify()
        });
        self.draft = None;
        self.outcome = None;
        self.index = None;
    }
    fn hide(&mut self, cx: &mut Context<Reader>) {
        self.clear_edit(cx);
        self.rows = None;
        self.task = None;
    }
    fn expire(&mut self, cx: &mut Context<Reader>) {
        self.hide(cx);
        self.session = None;
        self.info = None;
        self.watcher = None;
        self.message = "授权已失效，请重新连接。Access expired or revoked.".into();
    }
}
struct Abort(tokio::task::AbortHandle);
impl Drop for Abort {
    fn drop(&mut self) {
        self.0.abort()
    }
}
impl Reader {
    pub(super) fn native_visibility(&mut self, visible: bool, cx: &mut Context<Self>) {
        let Some(p) = self.native.as_mut() else {
            return;
        };
        p.visible = visible;
        if p.session.is_some() {
            if visible {
                let offset = p.offset;
                self.native_edit(Edit::Load(offset), cx)
            } else {
                p.hide(cx);
            }
        }
        cx.notify()
    }
    fn native_job(
        &mut self,
        cx: &mut Context<Self>,
        job: impl Future<Output = Result<Reply, Error>> + Send + 'static,
    ) {
        let Some(p) = self.native.as_mut() else {
            return;
        };
        let task = self.transport.runtime.spawn(job);
        let abort = Abort(task.abort_handle());
        p.task = Some(cx.spawn(async move |view, cx| {
            let _cancel = abort;
            let reply = task.await.unwrap_or(Err(Error::Offline));
            let _ = view.update(cx, |reader, cx| reader.native_received(reply, cx));
        }));
    }
    fn native_watch(&mut self, session: Session, cx: &mut Context<Self>) {
        let runtime = self.transport.runtime.clone();
        let Some(panel) = self.native.as_mut() else {
            return;
        };
        panel.watcher = Some(cx.spawn(async move |view, cx| {
            loop {
                let remaining = session.connection().remaining();
                cx.background_executor()
                    .timer(Duration::from_secs(remaining.min(5)))
                    .await;
                let current = if session.connection().remaining() == 0 {
                    Err(Error::Denied)
                } else {
                    let copy = session.clone();
                    runtime
                        .spawn(async move { copy.status().await })
                        .await
                        .unwrap_or(Err(Error::Offline))
                };
                if view
                    .update(cx, |reader, cx| {
                        let Some(p) = reader.native.as_mut() else {
                            return false;
                        };
                        if p.info
                            .as_ref()
                            .is_none_or(|g| g.id != session.connection().id)
                        {
                            return false;
                        }
                        let Ok(info) = current else {
                            p.expire(cx);
                            cx.notify();
                            return false;
                        };
                        if !info.can_record && p.info.as_ref().is_some_and(|g| g.can_record) {
                            p.clear_edit(cx);
                            p.message = "记录权限已撤销。Recording permission revoked.".into();
                        }
                        p.info = Some(info);
                        cx.notify();
                        true
                    })
                    .ok()
                    != Some(true)
                {
                    break;
                }
            }
        }));
    }
    fn native_received(&mut self, reply: Result<Reply, Error>, cx: &mut Context<Self>) {
        let Some(p) = self.native.as_mut() else {
            return;
        };
        p.task = None;
        p.comparison = None;
        match reply {
            Ok(Reply::Browser(pair)) => {
                p.comparison = Some(pair.comparison().into());
                host::open(cx, pair.approval_url());
                self.native_job(cx, async move { pair.finish().await.map(Reply::Connected) });
            }
            Ok(Reply::Connected(session)) => {
                p.info = Some(session.connection().clone());
                p.session = Some(session.clone());
                let visible = p.visible;
                self.native_watch(session, cx);
                if visible {
                    self.native_edit(Edit::Load(0), cx)
                }
            }
            Ok(Reply::Rows(offset, info, rows)) => {
                if p.visible && info.remaining() > 0 {
                    p.info = Some(info);
                    p.rows = Some(rows);
                    p.offset = offset;
                }
            }
            Ok(Reply::Disconnected) => {
                p.expire(cx);
                p.message = "已断开连接。Disconnected.".into();
            }
            Ok(Reply::Saved(revision)) => {
                p.message = format!("已保存 · Saved · r{revision}");
                self.native_edit(Edit::Load(0), cx)
            }
            Err(Error::Denied) => p.expire(cx),
            Err(error) => {
                let unknown = p.draft.is_some() && matches!(error, Error::Offline | Error::Timeout);
                if !unknown {
                    p.draft = None;
                }
                if error == Error::Conflict {
                    p.hide(cx);
                }
                p.message=match error{
                    Error::Disabled=>"此站点未开放桌面预览，请在浏览器中继续。Desktop preview unavailable.",
                    Error::Conflict=>"记录有更新，请刷新后核对版本。Revision changed. Refresh to review.",
                    Error::RateLimited=>"操作频繁，请稍后重试。Try again later.",
                    Error::Timeout=>"等待超时，请重新连接。Approval timed out.",
                    Error::Offline if unknown=>"保存结果未知。可用同一请求重试，或刷新核对。Retry the same request or refresh.",
                    Error::Offline=>"网络不可用，请在浏览器核实连接。Network unavailable. Check connections in the browser.",
                    _=>"请检查步骤数、内容和版本。Check step count, content and revision."
                }.into();
            }
        }
        cx.notify()
    }
    pub(super) fn native_edit(&mut self, edit: Edit, cx: &mut Context<Self>) {
        if matches!(edit, Edit::Open) && enabled() && self.native.is_none() {
            self.native = Some(Panel::new(cx));
            self.menu = false;
            cx.notify();
            return;
        }
        if matches!(edit, Edit::Close) {
            if let Some(session) = self.native.take().and_then(|mut p| p.session.take()) {
                self.transport.runtime.spawn(async move {
                    let _ = session.disconnect().await;
                });
            }
            cx.notify();
            return;
        }
        let Some(p) = self.native.as_mut() else {
            return;
        };
        if p.task.is_some() || !p.visible {
            return;
        }
        if !matches!(edit, Edit::Load(_)) {
            p.message.clear()
        }
        match edit {
            Edit::Connect if p.session.is_none() => {
                let api = self.transport.api.clone();
                self.native_job(
                    cx,
                    async move { Pairing::start(api).await.map(Reply::Browser) },
                )
            }
            Edit::Disconnect => {
                let Some(s) = p.session.take() else { return };
                p.watcher = None;
                p.info = None;
                p.hide(cx);
                self.native_job(cx, async move {
                    s.disconnect().await.map(|_| Reply::Disconnected)
                });
            }
            Edit::Load(offset) => {
                let Some(s) = p.session.clone() else { return };
                p.hide(cx);
                if !p.message.starts_with("已保存") {
                    p.message.clear()
                }
                self.native_job(cx, async move {
                    let rows = s.attempts(offset).await?;
                    let info = s.status().await?;
                    Ok(Reply::Rows(offset, info, rows))
                });
            }
            Edit::Select(i) => {
                p.clear_edit(cx);
                p.index = i;
            }
            Edit::Outcome(result) => p.outcome = result,
            Edit::Review => {
                let Some(session) = &p.session else { return };
                let Some(attempt) = p.index.and_then(|i| p.rows.as_ref()?.attempts.get(i)) else {
                    return;
                };
                let result = session.append(
                    attempt,
                    &p.action.read(cx).value,
                    &p.observation.read(cx).value,
                    p.outcome,
                );
                match result {
                    Ok(draft) => p.draft = Some(draft),
                    Err(e) => self.native_received(Err(e), cx),
                }
            }
            Edit::Revise => p.draft = None,
            Edit::Confirm => {
                let (Some(s), Some(draft)) = (p.session.clone(), p.draft.clone()) else {
                    return;
                };
                self.native_job(cx, async move {
                    s.record(&draft).await.map(|r| Reply::Saved(r.revision))
                });
            }
            _ => {}
        }
        cx.notify()
    }

    pub(super) fn native_view(&self, panel: &Panel, cx: &mut Context<Self>) -> AnyElement {
        let p = self.colors();
        let site = self.transport.absolute("/").unwrap_or_default();
        let row = || div().flex().flex_none().flex_wrap().gap_2().items_center();
        let card = || {
            div()
                .w_full()
                .flex_none()
                .flex()
                .flex_col()
                .gap_2()
                .bg(p.paper)
                .rounded_lg()
                .border_1()
                .border_color(p.border)
                .p_4()
        };
        let small = |text: String| div().text_size(px(14.)).text_color(p.sub).child(text);
        let mut main = div()
            .id("desktop-attempts")
            .size_full()
            .overflow_y_scroll()
            .px_4()
            .py_5()
            .child(
                div()
                    .max_w(px(880.))
                    .mx_auto()
                    .flex()
                    .flex_col()
                    .gap_2()
                    .child(
                        row()
                            .child(self.button(
                                "close",
                                self.t("返回并断开", "Back & disconnect"),
                                Command::Native(Edit::Close),
                                cx,
                            ))
                            .child(self.button(
                                "connections",
                                self.t("浏览器管理连接 ↗", "Manage in browser ↗"),
                                Command::Open("/desktop/connections".into()),
                                cx,
                            ))
                            .child(self.button(
                                "browser",
                                self.t("网页工作区 ↗", "Web workspace ↗"),
                                Command::Open("/attempts".into()),
                                cx,
                            )),
                    )
                    .child(
                        div()
                            .text_size(px(24.))
                            .line_height(px(36.))
                            .child(self.t("我的尝试", "My attempts")),
                    )
                    .child(small(site)),
            );
        let mut body = div()
            .max_w(px(880.))
            .mx_auto()
            .mt_3()
            .flex()
            .flex_col()
            .gap_3();
        if !panel.message.is_empty() {
            body = body.child(div().text_color(p.warn).child(panel.message.clone()));
        }
        if let Some(code) = &panel.comparison {
            body = body.child(
                card()
                    .child(self.t(
                        "在系统浏览器核对账号和以下代码，再决定授权。",
                        "Check the account and this code in your browser before allowing access.",
                    ))
                    .child(
                        div()
                            .text_size(px(25.))
                            .line_height(px(38.))
                            .text_color(p.accent)
                            .child(code.clone()),
                    )
                    .child(small(
                        self.t(
                            "请求三分钟后失效，可随时返回取消。",
                            "The request expires in three minutes. Go back to cancel.",
                        )
                        .into(),
                    )),
            );
        } else if let Some(grant) = &panel.info {
            if !panel.visible || grant.remaining() == 0 {
                return main.into_any_element();
            }
            let permission = if grant.can_record {
                self.t("读取与记录", "Read and record")
            } else {
                self.t("只读", "Read only")
            };
            let connection = format!(
                "{} · {} · {} · {} s",
                grant.owner,
                &grant.id[..8],
                permission,
                grant.remaining()
            );
            body = body.child(
                row()
                    .child(div().text_color(p.accent).child(connection))
                    .child(self.button(
                        "refresh",
                        self.t("刷新", "Refresh"),
                        Command::Native(Edit::Load(panel.offset)),
                        cx,
                    ))
                    .child(self.button(
                        "disconnect",
                        self.t("断开", "Disconnect"),
                        Command::Native(Edit::Disconnect),
                        cx,
                    )),
            );
            if let Some(rows) = &panel.rows {
                if let Some(a) = panel.index.and_then(|i| rows.attempts.get(i)) {
                    let mut detail = card()
                        .child(
                            row()
                                .child(self.button(
                                    "list",
                                    self.t("全部尝试", "All attempts"),
                                    Command::Native(Edit::Select(None)),
                                    cx,
                                ))
                                .child(small(format!(
                                    "{} · r{} · {}",
                                    a.status,
                                    a.revision,
                                    a.outcome.as_deref().unwrap_or("—")
                                ))),
                        )
                        .child(div().text_size(px(19.)).child(a.title.clone()))
                        .child(format!(
                            "{} v{}　{} {}",
                            self.t("尝试时", "Tried"),
                            a.used_version,
                            self.t("当前", "Current"),
                            a.current_version
                                .map(|v| format!("v{v}"))
                                .unwrap_or_else(|| self.t("不可用", "Unavailable").into())
                        ));
                    if a.current_version != Some(a.used_version) || a.title.is_empty() {
                        detail=detail.child(div().text_color(p.warn).child(self.t("方法已更新或撤回。记录只关联当时版本。","The source changed or was withdrawn. This record stays on the original version.")));
                    }
                    if a.current_version.is_some() {
                        detail = detail.child(self.button(
                            "source",
                            self.t("查看当前公开版本 ↗", "Open current version ↗"),
                            Command::Open(Route::Item(a.item_id.clone()).path()),
                            cx,
                        ));
                    }
                    for (label, value) in [
                        (
                            self.t("原方法条件", "Original conditions"),
                            &a.used_conditions,
                        ),
                        (self.t("原文", "Original text"), &a.used_body),
                        (self.t("我的条件", "My conditions"), &a.conditions),
                        (self.t("预期", "Expected"), &a.expected),
                        (self.t("对照", "Control"), &a.control),
                    ] {
                        if !value.is_empty() {
                            detail = detail.child(small(label.into())).child(value.clone());
                        }
                    }
                    for (i, step) in a.steps.iter().enumerate() {
                        detail = detail
                            .child(
                                div()
                                    .border_t_1()
                                    .border_color(p.border)
                                    .pt_2()
                                    .child(format!("{}. {}", i + 1, step.action)),
                            )
                            .child(small(step.observation.clone()));
                    }
                    body = body.child(detail);
                    if grant.can_record && a.status != "cancelled" {
                        let mut editor =
                            card().child(self.t("续记此次尝试", "Continue this attempt"));
                        let outcomes = [
                            (None, self.t("仅追加步骤", "Step only")),
                            (Some("success"), self.t("成功", "Success")),
                            (Some("partial"), self.t("部分成功", "Partial")),
                            (Some("failure"), self.t("失败", "Failed")),
                            (Some("unverified"), self.t("待验证", "Unverified")),
                        ];
                        if panel.draft.is_some() {
                            editor = editor
                                .child(div().text_color(p.accent).child(self.t(
                                    "请核对将保存到本人私密记录的内容",
                                    "Review this private update",
                                )))
                                .child(panel.action.read(cx).value.clone())
                                .child(panel.observation.read(cx).value.clone())
                                .child(outcomes.iter().find(|o| o.0 == panel.outcome).unwrap().1)
                                .child(
                                    row()
                                        .child(self.button(
                                            "confirm",
                                            self.t("确认保存", "Save update"),
                                            Command::Native(Edit::Confirm),
                                            cx,
                                        ))
                                        .child(self.button(
                                            "revise",
                                            self.t("继续修改", "Revise"),
                                            Command::Native(Edit::Revise),
                                            cx,
                                        )),
                                );
                        } else {
                            if a.steps.len() < 8 {
                                editor = editor
                                    .child(panel.action.clone())
                                    .child(panel.observation.clone());
                            }
                            let mut choices = row();
                            for (i, (value, label)) in outcomes.into_iter().enumerate() {
                                choices = choices.child(self.button(
                                    format!("choice-{i}"),
                                    format!(
                                        "{}{label}",
                                        if value == panel.outcome { "✓ " } else { "" }
                                    ),
                                    Command::Native(Edit::Outcome(value)),
                                    cx,
                                ));
                            }
                            editor = editor.child(choices).child(self.button(
                                "review",
                                self.t("核对记录", "Review update"),
                                Command::Native(Edit::Review),
                                cx,
                            ));
                        }
                        body = body.child(editor);
                    }
                } else {
                    if rows.attempts.is_empty() {
                        body = body.child(card().child(self.t(
                            "这里还没有尝试。请先在网页工作区创建一条。",
                            "No attempts yet. Start one in the web workspace.",
                        )));
                    }
                    for (i, a) in rows.attempts.iter().enumerate() {
                        let title = if a.title.is_empty() {
                            self.t("原方法已不可用", "Original method unavailable")
                                .to_string()
                        } else {
                            a.title.clone()
                        };
                        body = body.child(
                            card()
                                .child(div().text_size(px(17.)).child(title))
                                .child(small(format!(
                                    "v{} → {} · r{} · {}",
                                    a.used_version,
                                    a.current_version
                                        .map(|v| format!("v{v}"))
                                        .unwrap_or_else(|| "—".into()),
                                    a.revision,
                                    a.status
                                )))
                                .child(self.button(
                                    format!("attempt-{i}"),
                                    self.t("查看详情", "Open attempt"),
                                    Command::Native(Edit::Select(Some(i))),
                                    cx,
                                )),
                        );
                    }
                    let mut pagination = row();
                    if panel.offset > 0 {
                        pagination = pagination.child(self.button(
                            "previous",
                            self.t("上一页", "Previous"),
                            Command::Native(Edit::Load(panel.offset.saturating_sub(20))),
                            cx,
                        ));
                    }
                    if let Some(next) = rows.next_offset {
                        pagination = pagination.child(self.button(
                            "next",
                            self.t("下一页", "Next"),
                            Command::Native(Edit::Load(next)),
                            cx,
                        ));
                    }
                    body = body.child(pagination);
                }
            }
        } else if panel.task.is_none() {
            body=body.child(card().child(self.t("由系统浏览器确认账号。默认只读，记录需另行勾选。","Authorize in your browser. Access is read-only unless you enable recording."))
                .child(small(self.t("本机仅在内存中保存权限，最长 10 分钟。离开窗口后隐藏内容并清除未保存编辑。","In-memory access lasts up to 10 minutes. Switching windows clears unsaved edits.").into()))
                .child(self.button("connect",self.t("连接桌面端 ↗","Connect desktop ↗"),Command::Native(Edit::Connect),cx)));
        }
        if panel.task.is_some() {
            body = body.child(small(self.t("等待操作完成…", "Working…").into()));
        }
        main = main.child(body);
        main.into_any_element()
    }
}
