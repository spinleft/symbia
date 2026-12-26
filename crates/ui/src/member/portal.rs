//! An ephemeral browser-native modal. Its controller lives in the GPUI entity,
//! including network cancellation, previews and focus restoration.
use super::form::{self, Control, Impact, Plan, Sheet, tr};
use super::{Area, Closure, Context, Decision, Edit, JsCast, Reader, Section, host};
use std::time::Duration;
use symbia_client::browser::workspace::{Operation as Op, Snapshot, V, json};
use web_sys::{Element, Event, HtmlDialogElement};

pub struct Portal {
    node: HtmlDialogElement,
    listeners: Vec<(&'static str, Closure<dyn FnMut(Event)>)>,
    actions: Vec<Control>,
    pending: Option<Plan>,
    area: Area,
    busy: bool,
    state: V,
    en: bool,
}
impl Drop for Portal {
    fn drop(&mut self) {
        for (event, callback) in self.listeners.drain(..) {
            let _ = self
                .node
                .remove_event_listener_with_callback(event, callback.as_ref().unchecked_ref());
        }
        self.node.close();
        self.node.set_inner_html("");
        self.node.remove();
    }
}
impl Portal {
    fn new(area: Area, en: bool, dark: bool, name: &str, cx: &mut Context<Reader>) -> Option<Self> {
        let doc = web_sys::window()?.document()?;
        let node = doc
            .create_element("dialog")
            .ok()?
            .dyn_into::<HtmlDialogElement>()
            .ok()?;
        node.set_id("symbia-tools");
        node.set_attribute("aria-labelledby", "tools-heading")
            .ok()?;
        if dark {
            node.set_attribute("data-dark", "").ok()?;
        }
        node.set_inner_html(&format!(r#"<style>{}</style><header><div><h2 id="tools-heading">{}</h2><span>{}</span></div><button type="button" data-exit>{}</button></header><div class="warnbox" role="alert"></div><div class="pane" id="tools-body"></div><div class="pane" id="tools-review" hidden></div>"#,include_str!("workspace.css"),tr(en,"个人工作台","Workspace"),form::escape(name),tr(en,"返回","Back")));
        let mut listeners = vec![];
        for event in [
            "click",
            "keydown",
            "keyup",
            "submit",
            "cancel",
            "pointerdown",
            "wheel",
        ] {
            let view = cx.weak_entity();
            let mut app = cx.to_async();
            let callback = Closure::wrap(Box::new(move |e: Event| {
                e.stop_propagation();
                if event == "submit" {
                    e.prevent_default();
                    return;
                }
                if event != "click" && event != "cancel" {
                    return;
                }
                if !e.is_trusted() {
                    return;
                }
                let mut action = None;
                if event == "click" {
                    let Some(button) = e
                        .target()
                        .and_then(|v| v.dyn_into::<Element>().ok())
                        .and_then(|el| el.closest("button").ok().flatten())
                    else {
                        return;
                    };
                    if !button.has_attribute("data-exit") {
                        let Some(id) = button
                            .get_attribute("data-control")
                            .and_then(|s| s.parse::<usize>().ok())
                        else {
                            return;
                        };
                        action = Some((id, button.closest("form").ok().flatten()));
                    }
                }
                e.prevent_default();
                let _ = view.update(&mut app, |reader, cx| reader.tool_control(action, cx));
            }) as Box<dyn FnMut(Event)>);
            node.add_event_listener_with_callback(event, callback.as_ref().unchecked_ref())
                .ok()?;
            listeners.push((event, callback));
        }
        doc.body()?.append_child(&node).ok()?;
        let portal = Self {
            node,
            listeners,
            actions: vec![],
            pending: None,
            area,
            busy: false,
            state: V::Null,
            en,
        };
        portal.node.show_modal().ok()?;
        Some(portal)
    }
    fn get(&self, selector: &str) -> Element {
        self.node
            .query_selector(selector)
            .ok()
            .flatten()
            .expect("native form scaffold")
    }
    fn error(&self, msg: &str) {
        self.get(".warnbox").set_text_content(Some(msg));
        self.node.set_scroll_top(0);
    }
    fn present(&mut self, sheet: Sheet) {
        self.actions = sheet.actions;
        self.pending = None;
        self.get("#tools-body").set_inner_html(&sheet.html);
        self.revise();
    }
    fn revise(&mut self) {
        self.error("");
        self.pending = None;
        self.busy = false;
        let review = self.get("#tools-review");
        let _ = review.set_attribute("hidden", "");
        review.set_inner_html("");
        let _ = self.get("#tools-body").remove_attribute("hidden");
        self.node.set_scroll_top(0);
    }
    fn loading(&mut self) {
        self.actions.clear();
        self.pending = None;
        self.get("#tools-review").set_inner_html("");
        self.get("#tools-body").set_inner_html("");
        self.error(tr(self.en, "正在核对…", "Checking…"));
        self.busy = true;
    }
    fn loaded(&mut self, data: Snapshot) {
        let sheet = form::build(self.en, &self.area, &data);
        self.state = data.state;
        if matches!(self.area, Area::Create(_)) {
            self.state["practiceChoices"] = data.data["practices"].clone();
        }
        self.present(sheet);
    }
    fn preview(&mut self, plan: Plan, proof: Option<V>) {
        let en = self.en;
        let mut sheet = Sheet::new(en);
        sheet.actions = std::mem::take(&mut self.actions);
        sheet.h(&plan.label);
        sheet.p("warning", plan.impact.warning(en));
        if !plan.context.is_empty() {
            sheet.p("notice", &plan.context);
        }
        if let Some(ids) = plan.change.input["practiceIds"].as_array() {
            for id in ids {
                if let Some(label) = self.state["practiceChoices"]
                    .as_array()
                    .and_then(|items| items.iter().find(|p| p["id"] == *id))
                    .and_then(|p| p["entry"]["title"].as_str())
                {
                    sheet.p(
                        "notice",
                        &format!("{} · {label}", tr(en, "引用实践", "Practice")),
                    );
                }
            }
        }
        if plan.change.op == Op::Create
            && let Some(links) = plan.change.input["links"].as_array()
        {
            for link in links {
                if let Some(title) = self.state["items"]
                    .as_array()
                    .and_then(|items| items.iter().find(|i| i["id"] == link["target"]))
                    .and_then(|i| i["title"].as_str())
                {
                    let label = if link["purpose"] == "evidence" {
                        tr(en, "依据", "Evidence")
                    } else {
                        tr(en, "延伸阅读", "Further reading")
                    };
                    sheet.p(
                        "notice",
                        &format!("{label} · {title} · v{}", link["version"]),
                    );
                }
            }
        }
        if let Some(info) = proof {
            sheet.show(&info);
        }
        sheet.show(&plan.change.input);
        sheet.html.push_str("<div class=row>");
        if plan.change.op != Op::CreateRule {
            sheet.button(tr(en, "返回修改", "Edit"), Control::Revise, false);
        } else {
            sheet.button(
                tr(en, "取消启用", "Cancel activation"),
                Control::Load(Area::Automation),
                false,
            );
        }
        let confirm = match plan.impact {
            Impact::Public => tr(en, "确认公开发布", "Confirm publication"),
            Impact::Cost => tr(
                en,
                "确认调用或授权费用",
                "Confirm usage or spending authority",
            ),
            Impact::Remove => tr(en, "确认移除", "Confirm removal"),
            Impact::Ignore => tr(en, "确认忽略", "Confirm dismissal"),
            Impact::Access => tr(en, "确认权限变更", "Confirm access changes"),
            Impact::Moderate => tr(en, "确认治理操作", "Confirm moderation"),
            Impact::Private => tr(en, "确认私密保存", "Save privately"),
            Impact::Preview => tr(en, "确认站内预演", "Confirm preview"),
        };
        sheet.button(confirm, Control::Confirm, true);
        sheet.html.push_str("</div>");
        self.actions = sheet.actions;
        self.pending = Some(plan);
        self.busy = false;
        self.error("");
        let _ = self.get("#tools-body").set_attribute("hidden", "");
        let review = self.get("#tools-review");
        review.set_inner_html(&sheet.html);
        let _ = review.remove_attribute("hidden");
        let _ = review.set_attribute("tabindex", "-1");
        if let Some(el) = review.dyn_ref::<web_sys::HtmlElement>() {
            let _ = el.focus();
        }
        self.node.set_scroll_top(0);
    }
    fn receipt(&mut self, mut plan: Plan, v: V) {
        if plan.change.op == Op::Preview {
            if !v["previewId"].is_string() {
                self.failure(Decision::DraftStale);
                return;
            }
            plan.change.op = Op::CreateRule;
            plan.change.input["previewId"] = v["previewId"].clone();
            plan.change.input["confirmed"] = json!(true);
            plan.impact = Impact::Cost;
            plan.label = tr(self.en, "确认启用自动化", "Enable automation").into();
            plan.context=tr(self.en,"以下资料可能立即发送到选定模型。启用后，事件触发的规则可在有效期内自动消费额度。","The material below may be sent immediately. Triggered rules can spend the budget automatically until expiry.").into();
            self.preview(plan, Some(v));
            return;
        }
        let sheet = form::receipt(self.en, &self.area, &self.state, &plan, v);
        self.present(sheet);
    }
    fn failure(&mut self, why: Decision) {
        let en = self.en;
        self.state = V::Null;
        let mut sheet = Sheet::new(en);
        sheet.p("warning",match why{
            Decision::Changed=>tr(en,"账号已更改，已清空本次工作台。","Account changed. The workspace has been cleared."),
            Decision::SignedOut=>tr(en,"权限已失效，请重新登录或核对权限。","Sign in again or check your permissions."),
            Decision::Unknown|Decision::DraftUnknown=>tr(en,"无法确认结果。请先查看记录或账本，本次请求不会自动重发。","Outcome unknown. Check your records or usage ledger. No retry will be sent."),
            Decision::DraftStale=>tr(en,"版本、来源或授权已变更，请刷新后重新审核。","Version, sources or access changed. Reload and review again."),
            Decision::Rejected=>tr(en,"操作未完成。请刷新核对权限、版本、额度和填写内容。","Action not completed. Reload and check permissions, versions, limits and fields."),
        });
        if !matches!(why, Decision::Changed | Decision::SignedOut) {
            sheet.goto(tr(en, "刷新记录", "Reload records"), self.area.clone());
        }
        self.present(sheet);
    }
}
impl Reader {
    pub(super) fn tools(&mut self, area: Area, cx: &mut Context<Self>) {
        let (en, dark) = (self.en, self.dark);
        let Some(panel) = self.personal.as_mut() else {
            return;
        };
        let Some((session, _)) = &panel.actor else {
            return;
        };
        if panel.busy || panel.review.is_some() {
            return;
        }
        if panel.portal.is_none() {
            panel.portal = Portal::new(area.clone(), en, dark, &session.user.name, cx);
        }
        let Some(portal) = &mut panel.portal else {
            panel.problem = Some(Decision::Rejected);
            cx.notify();
            return;
        };
        portal.area = area.clone();
        portal.loading();
        let owner = session.user.id.clone();
        let api = self.transport.api.for_instance(Some(&session.instance_id));
        panel.request = Some(cx.spawn(async move |view, cx| {
            let result = api.workspace(&owner, &area).await;
            let _ = view.update(cx, |reader, cx| {
                if !host::visible() {
                    reader.dismiss_private(cx);
                    return;
                }
                let Some(panel) = reader.personal.as_mut() else {
                    return;
                };
                if let Some(portal) = &mut panel.portal {
                    match result {
                        Ok(data) => portal.loaded(data),
                        Err(e) => {
                            portal.failure(e);
                            if matches!(e, Decision::Changed | Decision::SignedOut) {
                                panel.invalidate(cx);
                                panel.problem = Some(e);
                                cx.notify();
                            }
                        }
                    }
                }
            });
        }));
    }
    fn tool_control(&mut self, command: Option<(usize, Option<Element>)>, cx: &mut Context<Self>) {
        let Some(panel) = self.personal.as_mut() else {
            return;
        };
        let Some(portal) = panel.portal.as_mut() else {
            return;
        };
        let Some((index, form)) = command else {
            // Never leave a previous account's GPUI data behind the modal.
            let section = panel.section;
            panel.portal = None;
            if panel.actor.is_some() && section != Section::Compose {
                self.edit(Edit::Open(section), cx)
            } else {
                self.dismiss_private(cx)
            }
            return;
        };
        if portal.busy || !host::visible() {
            return;
        }
        let Some(owner) = panel.expected_owner.clone() else {
            return;
        };
        let Some(action) = portal.actions.get(index).cloned() else {
            return;
        };
        let en = self.en;
        let invalid = tr(
            en,
            "请核对必填项和限制。图片仅支持每张不超过 1.5 MiB 的 JPEG、PNG、WebP。",
            "Check required fields and limits. Each JPEG, PNG or WebP may be up to 1.5 MiB.",
        );
        portal.error("");
        match action {
            Control::Load(area) => self.tools(area, cx),
            Control::MorePractices(offset) => {
                if !matches!(portal.area, Area::Create(_)) {
                    return;
                }
                let Some((session, _)) = panel.actor.as_ref() else {
                    return;
                };
                let api = self.transport.api.for_instance(Some(&session.instance_id));
                portal.busy = true;
                panel.request = Some(cx.spawn(async move |view, cx| {
                    let result = api.more_practices(&owner, offset).await;
                    let _ = view.update(cx, |reader, cx| {
                        if !host::visible() {
                            reader.dismiss_private(cx);
                            return;
                        }
                        let Some(panel) = reader.personal.as_mut() else {
                            return;
                        };
                        let Some(portal) = panel.portal.as_mut() else {
                            return;
                        };
                        portal.busy = false;
                        match result {
                            Ok(data) => {
                                let Some(known) = portal.state["practiceChoices"].as_array_mut()
                                else {
                                    return;
                                };
                                let start = known.len();
                                for report in data["practices"].as_array().into_iter().flatten() {
                                    if !known.iter().any(|row| row["id"] == report["id"]) {
                                        known.push(report.clone());
                                    }
                                }
                                let mut sheet = Sheet::new(en);
                                sheet.actions = std::mem::take(&mut portal.actions);
                                form::practice_controls(
                                    &mut sheet,
                                    &known[start..],
                                    &[],
                                    data["nextOffset"]
                                        .as_u64()
                                        .and_then(|v| u32::try_from(v).ok())
                                        .filter(|v| *v > offset),
                                );
                                portal.actions = sheet.actions;
                                portal.get("#more-practices").set_outer_html(&sheet.html);
                            }
                            Err(e) if matches!(e, Decision::Changed | Decision::SignedOut) => {
                                portal.failure(e);
                                panel.invalidate(cx);
                                panel.problem = Some(e);
                                cx.notify();
                            }
                            Err(_) => portal.error(tr(
                                en,
                                "暂时无法读取更多实践，请重试。",
                                "Cannot load more reports. Try again.",
                            )),
                        }
                    });
                }));
            }
            Control::Revise => portal.revise(),
            Control::Filter(attempt) => {
                let Some(form) = form else { return };
                let mut fields = json!({});
                if form::values(&form, &mut fields).is_err() {
                    portal.error(invalid);
                    return;
                }
                let query = fields["query"].as_str().unwrap_or("").to_owned();
                self.tools(
                    if attempt {
                        Area::Attempts(query, 0)
                    } else {
                        Area::Experiences(
                            query,
                            0,
                            fields["space"].as_str().unwrap_or("").to_owned(),
                        )
                    },
                    cx,
                )
            }
            Control::Prepare(mut plan) => {
                let Some(form) = form else { return };
                let Ok(files) = form::prepare(&form, &mut plan.change) else {
                    portal.error(invalid);
                    return;
                };
                if files.is_empty() {
                    if form::normalize(&mut plan.change).is_err() {
                        portal.error(invalid);
                        return;
                    }
                    portal.preview(plan, None);
                    return;
                }
                portal.busy = true;
                let timer = cx.background_executor().clone();
                panel.request = Some(cx.spawn(async move |view, cx| {
                    let mut images = vec![];
                    for file in &files {
                        for _ in 0..200 {
                            if file.reader.ready_state() == web_sys::FileReader::DONE {
                                break;
                            }
                            timer.timer(Duration::from_millis(25)).await;
                        }
                        if let Ok(v) = file.reader.result()
                            && let Some(url) = v.as_string()
                            && let Some((_, base64)) = url.split_once(',')
                        {
                            images.push(json!({"data":base64,"caption":file.caption}));
                        }
                    }
                    let ok = images.len() == files.len();
                    plan.change.input["images"] = json!(images);
                    let _ = view.update(cx, |reader, _| {
                        let Some(portal) = reader.personal.as_mut().and_then(|p| p.portal.as_mut())
                        else {
                            return;
                        };
                        portal.busy = false;
                        if ok && form::normalize(&mut plan.change).is_ok() {
                            portal.preview(plan, None);
                        } else {
                            portal.error(invalid);
                        }
                    });
                }));
            }
            Control::Confirm => {
                let Some(plan) = portal.pending.take() else {
                    return;
                };
                let Some(key) = web_sys::window()
                    .and_then(|w| w.crypto().ok())
                    .map(|c| c.random_uuid())
                else {
                    portal.failure(Decision::Rejected);
                    return;
                };
                portal.loading();
                let Some((session, _)) = panel.actor.as_ref() else {
                    return;
                };
                let api = self.transport.api.for_instance(Some(&session.instance_id));
                panel.request = Some(cx.spawn(async move |view, cx| {
                    let result = api.apply_change(&owner, &plan.change, &key).await;
                    let _ = view.update(cx, |reader, cx| {
                        if !host::visible() {
                            reader.dismiss_private(cx);
                            return;
                        }
                        let Some(panel) = reader.personal.as_mut() else {
                            return;
                        };
                        let Some(portal) = &mut panel.portal else {
                            return;
                        };
                        match result {
                            Ok(_) if matches!(plan.change.op, Op::Logout) => {
                                reader.dismiss_private(cx);
                            }
                            Ok(data) => portal.receipt(plan, data),
                            Err(e) => {
                                portal.failure(e);
                                if matches!(e, Decision::Changed | Decision::SignedOut) {
                                    panel.invalidate(cx);
                                    panel.problem = Some(e);
                                    cx.notify();
                                }
                            }
                        }
                    });
                }));
            }
        }
    }
}
