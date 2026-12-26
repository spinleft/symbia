//! Build native, keyboard-accessible controls in Rust. All dynamic HTML text,
//! including option values and returned model output, passes through escape.
use std::fmt::Write;
use symbia_client::browser::workspace::{Area, Change, Operation as Op, Snapshot, V, json};
use wasm_bindgen::JsCast;
use web_sys::{Element, FileReader, HtmlInputElement, HtmlSelectElement, HtmlTextAreaElement};
mod pages;
pub use pages::{build, receipt};

pub fn escape(text: &str) -> String {
    text.replace('&', "&amp;")
        .replace('<', "&lt;")
        .replace('>', "&gt;")
        .replace('"', "&quot;")
        .replace('\'', "&#39;")
}
fn s<'a>(v: &'a V, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}
fn a<'a>(v: &'a V, k: &str) -> &'a [V] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}
fn number(v: &V, k: &str) -> String {
    if v[k].is_null() {
        "—".into()
    } else {
        v[k].to_string()
    }
}
fn yn(yes: bool) -> &'static str {
    if yes { " checked" } else { "" }
}
pub fn tr(en: bool, zh: &'static str, english: &'static str) -> &'static str {
    if en { english } else { zh }
}

#[derive(Clone, Copy)]
pub enum Impact {
    Private,
    Public,
    Cost,
    Access,
    Remove,
    Ignore,
    Moderate,
    Preview,
}
impl Impact {
    pub fn warning(self, en: bool) -> &'static str {
        match self {
            Self::Private => tr(
                en,
                "以下内容仅保存到你的账号。",
                "Save this change privately.",
            ),
            Self::Public => tr(
                en,
                "公开内容可被所有人查看和引用。社区 AI 会自动分析并公开知识点与待验证的关联。发布前请移除私人信息。",
                "Anyone can read and cite public content. Community AI automatically analyzes it and publishes claims and unverified links. Remove private details first.",
            ),
            Self::Cost => tr(
                en,
                "此操作可能立即调用模型并产生费用。请核对接收方、发送范围和额度。已发送的请求无法撤销。",
                "A model may run immediately and incur charges. Verify the recipient, data and limits. Sent requests cannot be recalled.",
            ),
            Self::Access => tr(
                en,
                "请核对授权对象、权限和有效期。变更会影响后续访问。",
                "Verify the recipient, access and duration. Changes affect future access.",
            ),
            Self::Remove => tr(
                en,
                "请核对操作对象。删除或撤销后可能无法恢复。",
                "Check the target. Removal or revocation may be irreversible.",
            ),
            Self::Ignore => tr(
                en,
                "这份稿件将移出待审箱，不会发布。",
                "The proposal will leave your inbox without publication.",
            ),
            Self::Moderate => tr(
                en,
                "治理操作可能改变公开内容或其他成员的权限，并会留下审计记录。",
                "Moderation can affect public content and other accounts. Actions are audited.",
            ),
            Self::Preview => tr(
                en,
                "此次仅在站内预演，不会启用规则。启用前还需确认发送内容和费用。",
                "Preview only. Review the inputs and cost again before enabling.",
            ),
        }
    }
}
#[derive(Clone)]
pub struct Plan {
    pub change: Change,
    pub label: String,
    pub context: String,
    pub impact: Impact,
}
#[derive(Clone)]
pub enum Control {
    Load(Area),
    MorePractices(u32),
    Prepare(Plan),
    Filter(bool),
    Confirm,
    Revise,
}
pub struct Sheet {
    pub en: bool,
    pub html: String,
    pub actions: Vec<Control>,
}
impl Sheet {
    pub fn new(en: bool) -> Self {
        Self {
            en,
            html: String::new(),
            actions: vec![],
        }
    }
    pub fn button(&mut self, label: &str, task: Control, primary: bool) {
        let index = self.actions.len();
        self.actions.push(task);
        let _ = write!(
            self.html,
            r#"<button type="button" data-control="{index}" class="{}">{}</button>"#,
            if primary { "primary" } else { "" },
            escape(label)
        );
    }
    pub fn goto(&mut self, label: &str, area: Area) {
        self.button(label, Control::Load(area), false)
    }
    pub fn p(&mut self, style: &str, text: &str) {
        let _ = write!(self.html, r#"<p class="{style}">{}</p>"#, escape(text));
    }
    pub fn h(&mut self, text: &str) {
        let _ = write!(self.html, "<h3>{}</h3>", escape(text));
    }
    pub fn link(&mut self, path: &str, label: &str) {
        let _ = write!(
            self.html,
            r#"<a href="{}">{}</a>"#,
            escape(path),
            escape(label)
        );
    }
    pub fn open(&mut self, title: &str) {
        let _ = write!(self.html, "<details><summary>{}</summary>", escape(title));
    }
    pub fn end(&mut self) {
        self.html.push_str("</details>")
    }
    pub fn start(&mut self, title: &str) {
        let _ = write!(
            self.html,
            r#"<form method="dialog" autocomplete="off" aria-label="{}">"#,
            escape(title)
        );
        self.h(title)
    }
    pub fn job(&mut self, label: &str, impact: Impact, op: Op, id: &str, input: V, context: &str) {
        self.button(
            label,
            Control::Prepare(Plan {
                label: label.into(),
                context: context.into(),
                impact,
                change: Change {
                    op,
                    target: id.into(),
                    input,
                },
            }),
            true,
        );
        self.html.push_str("</form>");
    }
    fn quick(&mut self, label: &str, impact: Impact, op: Op, id: &str, input: V, context: &str) {
        self.start(context);
        self.job(label, impact, op, id, input, context);
    }
    fn field(&mut self, k: &str, label: &str, value: &str, max: usize, required: bool) {
        let req = if required { "required" } else { "" };
        let val = escape(value);
        let control = if max > 240 && k != "key" {
            format!(r#"<textarea name="{k}" maxlength="{max}" {req}>{val}</textarea>"#)
        } else {
            let ty = if k == "key" { "password" } else { "text" };
            format!(
                r#"<input name="{k}" type="{ty}" maxlength="{max}" value="{val}" {req} autocomplete="off">"#
            )
        };
        let _ = write!(self.html, "<label>{}{control}</label>", escape(label));
    }
    fn space(&mut self, value: &str, required: bool) {
        let label = tr(self.en, "私密空间", "Private space");
        let hint = tr(
            self.en,
            "使用 1 至 40 位英文字母、数字、下划线或短横线。",
            "Use 1–40 letters (A–Z, a–z), digits, underscores or hyphens.",
        );
        let req = if required { "required" } else { "" };
        let _ = write!(
            self.html,
            r#"<label>{label}<input name="space" type="text" pattern="[a-zA-Z0-9_\-]{{1,40}}" maxlength="40" value="{}" title="{hint}" autocomplete="off" {req}></label>"#,
            escape(value)
        );
        self.p("hint", hint);
    }
    fn num(&mut self, k: &str, label: &str, value: &str, min: &str, max: &str) {
        let step = if min.contains('.') { "any" } else { "1" };
        let _ = write!(
            self.html,
            r#"<label>{}<input name="{k}" type="number" step="{step}" min="{}" max="{}" value="{}" required></label>"#,
            escape(label),
            escape(min),
            escape(max),
            escape(value)
        );
    }
    fn date(&mut self, label: &str) {
        let _ = write!(
            self.html,
            r#"<label>{} (UTC)<input name="expiresAt" type="datetime-local" required></label>"#,
            escape(label)
        );
    }
    fn check(&mut self, k: &str, label: &str, checked: bool) {
        let _ = write!(
            self.html,
            r#"<label><input type="checkbox" name="{k}"{}>{}</label>"#,
            yn(checked),
            escape(label)
        );
    }
    fn flags(&mut self, k: &str, label: &str, opts: &[(&str, &str)], v: &V) {
        let _ = write!(self.html, "<fieldset><legend>{}</legend>", escape(label));
        for (id, name) in opts {
            let _ = write!(
                self.html,
                r#"<label><input type="checkbox" name="{k}" data-array value="{}"{}>{}</label>"#,
                escape(id),
                yn(v.as_array().is_some_and(|a| a.iter().any(|e| e == *id))),
                escape(name)
            );
        }
        self.html.push_str("</fieldset>");
    }
    fn select(
        &mut self,
        k: &str,
        label: &str,
        opts: &[(&str, &str)],
        selected: &str,
        required: bool,
    ) {
        let _ = write!(
            self.html,
            r#"<label>{}<select name="{k}" {}><option value="">—</option>"#,
            escape(label),
            if required { "required" } else { "" }
        );
        for (id, name) in opts {
            let _ = write!(
                self.html,
                r#"<option value="{}"{}>{}</option>"#,
                escape(id),
                if *id == selected { " selected" } else { "" },
                escape(name)
            );
        }
        self.html.push_str("</select></label>");
    }
    pub fn show(&mut self, v: &V) {
        match v {
            V::Array(rows) => {
                for entry in rows {
                    self.show(entry)
                }
            }
            V::Object(map) => {
                for (k, value) in map {
                    if matches!(k.as_str(), "previewId" | "settingsVersion" | "data")
                        || (k == "target" && v["purpose"].is_null())
                        || value.is_null()
                    {
                        continue;
                    }
                    if k == "key" {
                        self.p("hint", tr(self.en, "凭据已隐藏", "Credential hidden"));
                        continue;
                    }
                    if k == "images" {
                        for img in a(v, k) {
                            // The form supplies bounded PNG/JPEG/WebP as base64 only.
                            let _ = write!(
                                self.html,
                                r#"<img src="data:image/png;base64,{}" alt="{}">"#,
                                escape(s(img, "data")),
                                escape(s(img, "caption"))
                            );
                            self.p("line", s(img, "caption"));
                        }
                        continue;
                    }
                    self.p("hint", caption(k, self.en));
                    self.show(value);
                }
            }
            V::String(text) => self.p("line", text),
            _ => self.p("line", &v.to_string()),
        }
    }
}
fn caption(k: &str, en: bool) -> &str {
    if en {
        return k;
    }
    match k {
        "title" => "标题",
        "questions" => "问题",
        "invite" => "讨论邀请",
        "claimId" => "目标知识点",
        "practiceIds" => "引用的公开实践",
        "questionId" => "公开问题",
        "supplementId" => "附带评论",
        "summary" => "摘要",
        "body" => "正文",
        "message" => "内容",
        "links" => "引用",
        "purpose" => "用途",
        "target" => "目标",
        "sourceVersion" => "来源版本",
        "model" => "模型",
        "provider" => "服务商",
        "connectionId" => "连接",
        "monthlyLimit" => "每月上限",
        "enabled" => "启用",
        "unit" => "单位",
        "reservation" => "单次预留",
        "nextRunAt" => "下次执行",
        "expiresAt" => "到期时间",
        "sources" => "将发送的资料",
        "outcome" => "结果",
        "conditions" => "条件",
        "expected" => "预期",
        "control" => "对照",
        "steps" => "步骤",
        "action" => "动作",
        "observation" => "观察",
        "usedVersion" => "尝试版本",
        "reason" => "原因",
        "status" => "状态",
        "scopes" => "权限",
        "space" => "私密空间",
        "revision" => "稿件版本",
        "publicPayload" => "拟公开内容",
        "temporary" => "临时问答",
        "useExperiences" => "检索个人经验",
        "name" => "名称",
        "confirmed" => "明确确认",
        "itemId" => "关联条目",
        "version" => "版本",
        "perCall" => "单次限制",
        "dailyLimit" => "每日上限",
        "days" => "授权天数",
        "roles" => "角色",
        "type" | "types" => "类型",
        _ => k,
    }
}

pub struct Upload {
    pub reader: FileReader,
    pub caption: String,
}
pub fn practice_controls(sheet: &mut Sheet, reports: &[V], selected: &[String], next: Option<u32>) {
    let mut choices = vec![];
    for report in reports {
        let id = s(report, "id");
        if !id.is_empty() {
            choices.push((id, s(&report["entry"], "title")));
        }
    }
    if !choices.is_empty() {
        sheet.flags(
            "practiceIds",
            tr(sheet.en, "引用公开实践", "Cite public practices"),
            &choices,
            &json!(selected),
        );
    }
    sheet.html.push_str("<div id=\"more-practices\">");
    if let Some(offset) = next {
        sheet.button(
            tr(sheet.en, "更多实践", "More practices"),
            Control::MorePractices(offset),
            false,
        );
    }
    sheet.html.push_str("</div>");
}
fn string_field(key: &str, text: &str, o: &mut V) {
    if text.is_empty() && !matches!(key, "conditions" | "control" | "expected" | "body") {
        return;
    }
    match key {
        "expiresAt" => o[key] = json!(format!("{}:00Z", text)),
        "tags" => {
            o[key] = json!(
                text.split([',', '，'])
                    .map(str::trim)
                    .filter(|v| !v.is_empty())
                    .collect::<Vec<_>>()
            )
        }
        "linked" => o["itemIds"] = json!([text]),
        _ => o[key] = json!(text),
    }
}
pub fn values(form: &Element, o: &mut V) -> Result<Vec<Upload>, ()> {
    let f = form.dyn_ref::<web_sys::HtmlFormElement>().ok_or(())?;
    if !f.report_validity() {
        return Err(());
    }
    let fields = f.query_selector_all("[name]").map_err(|_| ())?;
    let mut files = vec![];
    for i in 0..fields.length() {
        let field = fields
            .item(i)
            .ok_or(())?
            .dyn_into::<Element>()
            .map_err(|_| ())?;
        let k = field.get_attribute("name").ok_or(())?;
        let k = k.as_str();
        if let Some(node) = field.dyn_ref::<HtmlInputElement>() {
            match node.type_().as_str() {
                "file" => {
                    let list = node.files().ok_or(())?;
                    if let Some(file) = list.item(0) {
                        if file.size() > 1_572_864.
                            || !matches!(
                                file.type_().as_str(),
                                "image/jpeg" | "image/png" | "image/webp"
                            )
                        {
                            return Err(());
                        }
                        let reader = FileReader::new().map_err(|_| ())?;
                        reader.read_as_data_url(&file).map_err(|_| ())?;
                        files.push(Upload {
                            reader,
                            caption: k.into(),
                        })
                    }
                }
                "checkbox" if node.has_attribute("data-array") => {
                    if o[k].is_null() {
                        o[k] = json!([])
                    }
                    if node.checked() {
                        o[k].as_array_mut().ok_or(())?.push(json!(node.value()));
                    }
                }
                "checkbox" => o[k] = json!(node.checked()),
                "number" => {
                    o[k] = node
                        .value()
                        .parse::<V>()
                        .ok()
                        .filter(V::is_number)
                        .ok_or(())?;
                }
                _ => string_field(k, node.value().trim(), o),
            }
        } else if let Some(node) = field.dyn_ref::<HtmlSelectElement>() {
            string_field(k, &node.value(), o)
        } else if let Some(node) = field.dyn_ref::<HtmlTextAreaElement>() {
            string_field(k, node.value().trim(), o)
        }
    }
    for file in &mut files {
        let n = file.caption.trim_start_matches("file");
        file.caption = s(o, &format!("caption{n}")).to_owned();
    }
    let obj = o.as_object_mut().ok_or(())?;
    for i in 0..4 {
        obj.remove(&format!("caption{i}"));
    }
    let mut steps = vec![];
    for i in 0..8 {
        let action = obj.remove(&format!("step{i}"));
        let obs = obj.remove(&format!("observation{i}"));
        if let Some(action) = action {
            steps.push(json!({"action":action,"observation":obs.unwrap_or(json!(""))}));
        } else if obs.is_some() {
            return Err(());
        }
    }
    if o.get("steps").is_some() || !steps.is_empty() {
        o["steps"] = json!(steps);
    }
    Ok(files)
}
/// Review commands are bound to the exact revision in the snapshot. The
/// browser supplies text only for private edits, never for approval or ignoring.
pub fn prepare(form: &Element, change: &mut Change) -> Result<Vec<Upload>, ()> {
    if change.op != Op::ReviewProposal {
        return values(form, &mut change.input);
    }
    if change.input["action"] == "edit" {
        let mut payload = json!({});
        if !values(form, &mut payload)?.is_empty() {
            return Err(());
        }
        if change.input["publicPayload"].get("questions").is_some() {
            collect_questions(&mut payload)?;
        }
        if let Some(links) = change.input["publicPayload"].get("links") {
            payload["links"] = links.clone();
        }
        change.input["publicPayload"] = payload;
    }
    Ok(vec![])
}
fn collect_questions(o: &mut V) -> Result<(), ()> {
    let mut questions = Vec::new();
    for index in 0..8 {
        if let Some(V::String(body)) = o
            .as_object_mut()
            .ok_or(())?
            .remove(&format!("question{index}"))
        {
            if !body.trim().is_empty() {
                questions.push(body);
            }
        }
    }
    if s(o, "body").is_empty() && questions.is_empty() || a(o, "practiceIds").len() > 12 {
        return Err(());
    }
    if s(o, "title").is_empty() {
        let question = questions.first().ok_or(())?;
        let mut len = 0;
        let title: String = question
            .chars()
            .take_while(|c| {
                len += c.len_utf16();
                len <= 180
            })
            .collect();
        o["title"] = json!(title);
    }
    o["questions"] = json!(questions);
    Ok(())
}
pub fn normalize(c: &mut Change) -> Result<(), ()> {
    let o = &mut c.input;
    if c.op == Op::Create {
        collect_questions(o)?;
        let mut links = vec![];
        let mut seen = std::collections::HashSet::new();
        for (key, purpose) in [("_evidence", "evidence"), ("_reading", "reading")] {
            let options = o
                .as_object_mut()
                .ok_or(())?
                .remove(key)
                .unwrap_or(json!([]));
            for option in options.as_array().ok_or(())? {
                let (id, version) = option.as_str().and_then(|s| s.split_once(':')).ok_or(())?;
                let version = version.parse::<u32>().map_err(|_| ())?;
                if links.len() >= 32 || version == 0 || !seen.insert(id.to_owned()) {
                    return Err(());
                }
                links.push(json!({"target":id,"version":version,"purpose":purpose}));
            }
        }
        if !links.is_empty() {
            o["links"] = json!(links);
        }
    }
    match c.op {
        Op::Ask => {
            let mode = o.as_object_mut().ok_or(())?.remove("_mode").ok_or(())?;
            o["temporary"] = json!(mode == "temporary");
            o["useExperiences"] = json!(mode == "experience");
        }
        Op::Practice => {
            let mut entry = json!({});
            for k in ["title", "summary", "conditions", "outcome"] {
                if let Some(raw) = o.as_object_mut().ok_or(())?.remove(k) {
                    entry[k] = raw;
                }
            }
            o["entry"] = entry;
        }
        Op::Review if s(o, "body").is_empty() => {
            o.as_object_mut().ok_or(())?.remove("body");
        }
        Op::AddToken if a(o, "scopes").is_empty() => return Err(()),
        Op::Record if o["status"] != "recorded" => {
            o.as_object_mut().ok_or(())?.remove("outcome");
        }
        _ => {}
    }
    Ok(())
}
