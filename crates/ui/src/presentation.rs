//! Rows and graph links use only the latest public projection and explicit source IDs.
use symbia_client::*;
#[derive(Clone)]
pub enum Action {
    #[cfg(not(target_family = "wasm"))]
    Native(super::native::Edit),
    Map(super::graph::Op),
    #[cfg(target_family = "wasm")]
    Member(super::member::Edit),
    Go(Location),
    Back,
    Refresh,
    Tab(usize),
    Open(String),
    Copy(String),
    Menu,
    Search,
    Language,
    Theme,
    Motion,
}
impl Action {
    pub fn to(r: Route) -> Self {
        Self::Go(Location::new(r))
    }
}
#[derive(Default, Clone, Copy, PartialEq, Eq)]
pub enum Tone {
    #[default]
    Normal,
    Warning,
    Heading,
    Progress,
}
#[derive(Default)]
pub struct Row {
    pub title: String,
    pub meta: String,
    pub body: String,
    pub tone: Tone,
    pub anchor: Option<String>,
    pub links: Vec<(String, Action)>,
    pub primary: Option<Action>,
}
impl Row {
    fn new(title: impl Into<String>) -> Self {
        Self {
            title: title.into(),
            ..Self::default()
        }
    }
    fn meta(mut self, text: impl Into<String>) -> Self {
        self.meta = text.into();
        self
    }
    fn body(mut self, text: impl Into<String>) -> Self {
        self.body = text.into();
        self
    }
    fn tone(mut self, tone: Tone) -> Self {
        self.tone = tone;
        self
    }
    fn anchor(mut self, id: impl Into<String>) -> Self {
        self.anchor = Some(id.into());
        self
    }
    fn link(mut self, name: impl Into<String>, cmd: Action) -> Self {
        self.links.push((name.into(), cmd));
        self
    }
    fn to(mut self, r: Route) -> Self {
        self.primary = Some(Action::to(r));
        self
    }
}

#[derive(Default)]
pub struct Content {
    pub document: Option<gpui::ListState>,
    pub graph: Option<super::graph::Map>,
    pub title: String,
    pub tabs: Vec<(String, Action)>,
    pub rows: Vec<Row>,
    pub virtualize: bool,
    pub aside: Vec<(String, Action)>,
    pub target: Option<usize>,
    pub missing: bool,
}

fn explore(center: &str) -> Route {
    Route::Explore {
        center: Some(center.to_owned()),
        cursor: 0,
    }
}

fn graph_rows(
    c: &mut Content,
    graph: &KnowledgeGraph,
    center: Option<&str>,
    detail: bool,
    en: bool,
) {
    let t = |zh: &'static str, us: &'static str| if en { us } else { zh };
    if !detail {
        for concept in &graph.concepts {
            c.rows.push(
                Row::new(&concept.name)
                    .meta(t("概念", "Concept"))
                    .body(&concept.description)
                    .tone(if center == Some(&concept.id) {
                        Tone::Progress
                    } else {
                        Tone::Normal
                    })
                    .to(explore(&concept.id)),
            );
        }
    }
    for claim in &graph.claims {
        let mut row = Row::new(format!(
            "{} · {} · {}",
            t("AI 提取的知识点", "AI-extracted claim"),
            status(&claim.kind, en),
            status(&claim.status, en)
        ))
        .tone(
            if matches!(claim.status.as_str(), "disputed" | "superseded") {
                Tone::Warning
            } else {
                Tone::Normal
            },
        )
        .anchor(format!("claim-{}", claim.id))
        .body(
            [
                claim.body.clone(),
                claim.conditions.clone(),
                format!("“{}”", claim.excerpt),
            ]
            .into_iter()
            .filter(|s| !s.is_empty())
            .collect::<Vec<_>>()
            .join("\n"),
        )
        .meta(format!(
            "{} · @{} · {} v{} · {} v{}",
            claim.title,
            claim.author,
            t("来源", "Source"),
            claim.source_version,
            t("知识点", "Claim"),
            claim.version
        ))
        .link(t("查看原文", "Read original"), Action::Go(claim.source()));
        if !claim.correction.is_empty() {
            row.body.push_str(&format!(
                "\n{} · {}",
                t("作者对来源的更正", "Author correction to the source"),
                claim.correction
            ));
        }
        for concept in &claim.concepts {
            row = row.link(&concept.name, Action::to(explore(&concept.id)));
        }
        #[cfg(target_family = "wasm")]
        {
            row = row.link(
                t("核对 AI 解读", "Check AI interpretation"),
                Action::Member(super::member::Edit::Correct(claim.id.clone())),
            );
        }
        c.rows.push(row);
    }
    for edge in &graph.relations {
        let label = if edge.disputed {
            t(
                "AI 假设有争议 · 请核对适用条件",
                "Disputed · check conditions",
            )
        } else {
            t("AI 假设 · 待验证", "AI hypothesis · unverified")
        };
        let conditions = if edge.conditions.is_empty() {
            t("适用条件未确定", "Conditions unknown")
        } else {
            &edge.conditions
        };
        c.rows.push(
            Row::new(format!("{label} · {}", status(&edge.kind, en)))
                .tone(if edge.disputed {
                    Tone::Warning
                } else {
                    Tone::Normal
                })
                .meta(format!("{} ↔ {}", edge.left_title, edge.right_title))
                .body(format!(
                    "{}\n{} · {}\n{} · {}",
                    edge.reason,
                    t("条件", "Conditions"),
                    conditions,
                    t("不确定性", "Uncertainty"),
                    edge.uncertainty
                ))
                .link(&edge.left_title, Action::to(explore(&edge.left_claim)))
                .link(&edge.right_title, Action::to(explore(&edge.right_claim))),
        );
    }
    if let Some(cursor) = graph.next_cursor {
        c.rows
            .push(Row::new(t("下一页", "Next page")).to(Route::Explore {
                center: center.map(str::to_owned),
                cursor,
            }));
    }
}
fn item_links(c: &mut Content, detail: &ItemDetail, route: &Route, en: bool) {
    let t = |zh: &'static str, us: &'static str| if en { us } else { zh };
    let current = match route {
        Route::Backlinks { cursor, .. } => Some(cursor.as_str()),
        _ => None,
    };
    let next = detail
        .next_backlink_cursor
        .as_deref()
        .filter(|cursor| !cursor.is_empty() && Some(*cursor) != current);
    let page = |route| {
        Action::Go(Location {
            route,
            anchor: Some("backlinks".into()),
        })
    };
    for (links, heading, inbound) in [
        (&detail.links, t("引用", "References"), false),
        (&detail.backlinks, t("被引用", "Referenced by"), true),
    ] {
        if inbound && (current.is_some() || next.is_some() || !links.is_empty()) {
            let mut row = Row::new(t("引用这篇帖子的内容", "Posts citing this item"))
                .tone(Tone::Heading)
                .anchor("backlinks");
            if current.is_some() {
                row = row.link(
                    t("回到第一页", "First page"),
                    page(Route::Item(detail.item.id.clone())),
                );
                if links.is_empty() {
                    row = row.body(t("本页已无可见引用", "No visible citations on this page"));
                }
            }
            c.rows.push(row);
        }
        for link in links {
            let evidence = link.purpose == "evidence";
            let purpose = if evidence {
                t("依据", "Evidence")
            } else {
                t("延伸阅读", "Further reading")
            };
            let state = match link.status.as_str() {
                "current" => t("版本未变", "Current"),
                "withdrawn" => t("来源已撤回", "Source withdrawn"),
                _ if evidence => t(
                    "依据已变化，保留作者原文",
                    "Evidence changed · original text preserved",
                ),
                _ => t("链接版本已变化", "Linked version changed"),
            };
            let mut row = Row::new(format!("{heading} · {purpose} · {}", link.title))
                .meta(format!(
                    "{state} · v{} → {}",
                    link.version,
                    version(link.current_version)
                ))
                .body(link.note.as_deref().unwrap_or_default());
            if link.status != "current" && evidence {
                row.tone = Tone::Warning;
            }
            if link.status != "withdrawn" && !link.target.is_empty() {
                row = row.to(Route::Item(link.target.clone()));
            }
            c.rows.push(row);
        }
    }
    if let Some(cursor) = next {
        c.rows.push(Row::new(t("更多引用", "More citations")).link(
            t("下一页引用", "Next citations"),
            page(Route::Backlinks {
                id: detail.item.id.clone(),
                cursor: cursor.to_owned(),
            }),
        ));
    }
}

pub(super) fn question_status(value: &str, en: bool) -> &str {
    match (en, value) {
        (false, "partial") => "部分解决",
        (true, "partial") => "Partially resolved",
        (false, "resolved") => "已解决",
        (true, "resolved") => "Resolved",
        (false, _) => "待解",
        (true, _) => "Open",
    }
}
fn question_row(q: &Question, detail: bool, en: bool) -> Row {
    let mut row = Row::new(&q.body).meta(format!(
        "{} · @{} · {} {}",
        question_status(&q.status, en),
        q.author,
        q.demands,
        if en { "following" } else { "人关心" }
    ));
    if detail {
        row = row.anchor(format!("q-{}", q.id));
        #[cfg(target_family = "wasm")]
        {
            row = row.link(
                if en {
                    "Answer this question"
                } else {
                    "回答这个问题"
                },
                Action::Member(super::member::Edit::Questions(
                    q.item_id.clone(),
                    Some(q.id.clone()),
                )),
            );
        }
        #[cfg(not(target_family = "wasm"))]
        {
            row = row.link(
                if en {
                    "Answer this question ↗"
                } else {
                    "回答这个问题 ↗"
                },
                Action::Open(format!("/ask?item={}&question={}", q.item_id, q.id)),
            );
        }
    } else {
        row = row.body(&q.title);
        row.primary = Some(Action::Go(q.location()));
    }
    row
}
fn answer_rows(c: &mut Content, a: &Answer, en: bool) {
    let t = |zh: &'static str, us: &'static str| if en { us } else { zh };
    let mut head = Row::new(t("社区助手 · AI", "Community assistant · AI"))
        .link(
            t("原始问题", "Question"),
            Action::Go(Location {
                route: Route::Item(a.item_id.clone()),
                anchor: Some(format!("q-{}", a.question_id)),
            }),
        )
        .meta(format!("{} · {}", a.question, version(a.version)))
        .tone(Tone::Progress);
    if a.blocks.is_empty() {
        head = head.body(&a.answer);
    }
    c.rows.push(head);
    for (n, block) in a
        .blocks
        .iter()
        .filter(|b| !b.sources.is_empty())
        .enumerate()
    {
        let mut row = Row::new(format!("{} {}", t("结论", "Conclusion"), n + 1))
            .anchor(format!("block-{}", block.id))
            .body(&block.body);
        for cite in &block.sources {
            let label = format!("{} · {}", cite.title, version(cite.version));
            row = row.link(label, Action::Go(source_location(cite)));
            if let Some(claim) = &cite.claim {
                row = row.link(
                    t("对应知识点", "Supporting claim"),
                    Action::to(explore(claim)),
                );
            }
        }
        c.rows.push(row);
    }
    if a.blocks.is_empty() {
        c.rows.extend(a.sources.iter().map(source));
    }
}

fn teaser(entry: &Entry, en: bool) -> Row {
    let mut meta = format!(
        "{}   ·   v{}   ·   {}",
        entry.author,
        entry.version,
        status(&entry.status, en)
    );
    if entry.negatives > 0 {
        meta.push_str(&format!(
            "   ·   {} {}",
            entry.negatives,
            if en { "counterexamples" } else { "条反例" }
        ));
    }
    if !entry.questions.is_empty() {
        meta.push_str(&format!(
            " · {} {}",
            entry.questions.len(),
            if en { "questions" } else { "个问题" }
        ));
    }
    let summary = if !entry.conditions.is_empty() {
        &entry.conditions
    } else if entry.body.is_empty() && !entry.questions.is_empty() {
        &entry.questions[0].body
    } else {
        &entry.body
    };
    let text = if summary.trim().is_empty() {
        entry
            .tags
            .iter()
            .map(|t| format!("#{t}"))
            .collect::<Vec<_>>()
            .join("  ")
    } else {
        plain(summary).lines().next().unwrap_or_default().to_owned()
    };
    Row::new(&entry.title)
        .meta(meta)
        .body(text)
        .anchor(&entry.id)
        .to(Route::Item(entry.id.clone()))
}

pub(super) fn version(v: Option<u32>) -> String {
    v.map_or_else(|| "—".into(), |n| format!("v{n}"))
}
fn source_location(s: &Source) -> Location {
    let anchor = match s.category.as_str() {
        "question" => Some(format!("q-{}", s.id)),
        "comment" => Some(format!("c-{}", s.id)),
        "evidence" => Some(format!("e-{}", s.id)),
        _ => None,
    };
    Location {
        route: s.route(),
        anchor,
    }
}
fn source(s: &Source) -> Row {
    Row::new(&s.title)
        .meta(format!("{}  ·  {}", s.category, version(s.version)))
        .to(s.route())
}

/// Compare consecutive, currently visible snapshots only. A gap is not
/// evidence that a change was introduced in the next available snapshot.
fn changes(old: &Revision, new: &Revision, en: bool) -> Option<String> {
    if old.version.checked_add(1) != Some(new.version) {
        return None;
    }
    let mut fields = Vec::new();
    if old.title != new.title {
        fields.push(if en { "Title" } else { "标题" });
    }
    if old.body != new.body {
        fields.push(if en { "Body" } else { "正文" });
    }
    if old.conditions != new.conditions {
        fields.push(if en { "Conditions" } else { "适用条件" });
    }
    let summary = if fields.is_empty() {
        if en {
            "Text unchanged".to_string()
        } else {
            "文字未变".to_string()
        }
    } else {
        fields.join(if en { ", " } else { "、" })
    };
    Some(format!(
        "v{} → v{}   ·   {summary}",
        old.version, new.version
    ))
}

pub fn build(page: &Page, pos: &Position, en: bool) -> Content {
    let t = |zh: &'static str, us: &'static str| if en { us } else { zh };
    let mut c = Content::default();
    let tab = pos.tab;
    let tabs = |labels: &[&str]| {
        labels
            .iter()
            .enumerate()
            .map(|(i, s)| (s.to_string(), Action::Tab(i)))
            .collect()
    };
    match page {
        Page::List(items) => {
            c.virtualize = true;
            let mut entries: Vec<_> = items.iter().collect();
            c.title = match &pos.location.route {
                Route::Search(q) => format!("{}  /  {q}", t("搜索结果", "Results")),
                Route::Author(id) => format!("@{id}"),
                _ => {
                    c.tabs = tabs(&[
                        t("推荐", "Recommended"),
                        t("热门", "Popular"),
                        t("最新", "Latest"),
                        t("待解", "Open questions"),
                    ]);
                    if matches!(pos.location.route, Route::Home) {
                        #[cfg(target_family = "wasm")]
                        let personal = Action::Member(super::member::Edit::Open(
                            symbia_client::browser::Section::Recommended,
                        ));
                        #[cfg(not(target_family = "wasm"))]
                        let personal = Action::Open("/saved?tab=recommended".into());
                        c.tabs
                            .push((t("按我的兴趣推荐", "Personalize").into(), personal));
                    }
                    entries.retain(|i| {
                        if tab == 3 {
                            i.questions.iter().any(|q| q.status != "resolved")
                        } else {
                            !matches!(i.status.as_str(), "draft" | "withdrawn")
                        }
                    });
                    if tab == 0 {
                        let now = Utc::now().timestamp_millis();
                        entries.sort_by(|a, b| score(b, now).total_cmp(&score(a, now)));
                    }
                    if tab == 1 {
                        entries.sort_by_key(|item| std::cmp::Reverse(item.popular()));
                    }

                    t("社区", "Community").into()
                }
            };
            c.rows
                .extend(entries.into_iter().map(|item| teaser(item, en)));
        }
        Page::Questions(questions, next) => {
            if let Route::Questions {
                status: current, q, ..
            } = &pos.location.route
            {
                c.title = t("社区问题", "Questions").into();
                c.virtualize = true;
                c.tabs = ["", "open", "partial", "resolved"]
                    .into_iter()
                    .map(|s| {
                        let label = if s.is_empty() {
                            t("全部", "All")
                        } else {
                            question_status(s, en)
                        };
                        (
                            label.to_owned(),
                            Action::to(Route::Questions {
                                status: s.into(),
                                q: q.clone(),
                                cursor: 0,
                            }),
                        )
                    })
                    .collect();
                c.rows.extend(
                    questions
                        .iter()
                        .map(|question| question_row(question, false, en)),
                );
                if questions.is_empty() {
                    c.rows
                        .push(Row::new(t("暂无相关问题", "No matching questions")).to(Route::Home));
                }
                if let Some(cursor) = next {
                    c.rows.push(
                        Row::new(t("下一页问题", "More questions")).to(Route::Questions {
                            status: current.clone(),
                            q: q.clone(),
                            cursor: *cursor,
                        }),
                    );
                }
            }
        }
        Page::Graph(graph) if matches!(pos.location.route, Route::Knowledge { .. }) => {
            c.title = t("知识点", "Claims").into();
            c.tabs = tabs(&[
                t("全部", "All"),
                t("候选", "Candidate"),
                t("已审核", "Reviewed"),
                t("争议", "Disputed"),
                t("已替代", "Superseded"),
            ]);
            let filter = ["", "candidate", "reviewed", "disputed", "superseded"][tab.min(4)];
            let page = KnowledgeGraph {
                claims: graph
                    .claims
                    .iter()
                    .filter(|claim| filter.is_empty() || claim.status == filter)
                    .cloned()
                    .collect(),
                ..Default::default()
            };
            graph_rows(&mut c, &page, None, true, en);
            if c.rows.is_empty() {
                c.rows.push(Row::new(t(
                    "本页暂无符合条件的知识点",
                    "No matching claims on this page",
                )));
            }
            if let Some(cursor) = graph.next_cursor {
                c.rows.push(
                    Row::new(t("下一页知识点", "More claims")).to(Route::Knowledge { cursor }),
                );
            }
        }
        Page::Graph(graph) => {
            c.title = t("探索知识图谱", "Explore the knowledge graph").into();
            let center = match &pos.location.route {
                Route::Explore { center, .. } => center.as_deref(),
                _ => None,
            };
            graph_rows(&mut c, graph, center, false, en);
            if c.rows.is_empty() {
                c.rows.push(Row::new(t("暂无公开知识点","No public claims yet")).body(t("公开内容经社区 AI 分析后，概念、知识点和待验证的联系会出现在这里。","Concepts, claims and unverified links appear here once community AI analyzes public content.")).to(Route::Home));
            }
        }
        Page::Tasks(tasks) => {
            c.title = t("社区任务", "Tasks").into();
            c.rows.extend(tasks.iter().map(|task| {
                Row::new(&task.title)
                    .meta(&task.status)
                    .to(Route::Item(task.item_id.clone()))
            }));
        }
        Page::Practices(practices, next) => {
            c.title = t("公开实践", "Practice reports").into();
            c.rows.extend(practices.iter().map(|p| {
                Row::new(&p.entry.title)
                    .meta(format!("{} · {}", p.author, p.entry.outcome))
                    .body(&p.entry.summary)
                    .to(Route::Practice(p.id.clone()))
            }));
            if let (Some(cursor), Route::Practices { q, .. }) = (next, &pos.location.route) {
                c.rows.push(
                    Row::new(t("下一页实践", "More practices")).to(Route::Practices {
                        q: q.clone(),
                        cursor: *cursor,
                    }),
                );
            }
            if practices.is_empty() {
                c.rows
                    .push(Row::new(t("暂无相关实践", "No matching practices")));
            }
        }
        Page::Practice(p) => {
            c.title = t("实践记录", "Practice report").into();
            c.rows.push(
                Row::new(&p.entry.title)
                    .meta(format!("{} · {}", p.author, p.entry.outcome))
                    .body(format!("{}\n{}", p.entry.conditions, p.entry.summary))
                    .tone(Tone::Heading),
            );
            let cite = Action::Open(format!("/new?practice={}", p.id));
            c.rows.push(
                Row::new(t("引用这份实践", "Cite this practice"))
                    .link(t("撰写内容", "Compose"), cite),
            );
            for link in &p.links {
                c.rows.push(source(link).body(format!(
                    "{} {}   ·   {} {}   ·   {} {}",
                    t("试用", "Tried"),
                    version(link.used_version),
                    t("发布关联", "Linked"),
                    version(link.linked_version),
                    t("当前", "Current"),
                    version(link.version)
                )));
            }
        }
        Page::Answer(a) => {
            c.title = t("公开解答", "Public answer").into();
            answer_rows(&mut c, a, en);
        }
        Page::Item(d) => {
            let item = &d.item;
            c.title = t("阅读", "Reader").into();
            c.tabs = tabs(&[
                t("原文与讨论", "Discussion"),
                t("版本对照", "Revisions"),
                t("知识地图", "Map"),
                t("来源列表", "Sources"),
            ]);
            let mut original = Row::new(&item.title)
                .meta(format!(
                    "{} · {} · v{} · {}",
                    t("原文", "Original"),
                    item.author,
                    item.version,
                    status(&item.status, en)
                ))
                .body(
                    [item.conditions.as_str(), &plain(&item.body)]
                        .into_iter()
                        .filter(|s| !s.is_empty())
                        .collect::<Vec<_>>()
                        .join("\n\n"),
                )
                .anchor("original")
                .tone(Tone::Heading)
                .link(t("复制原文", "Copy"), Action::Copy(item.body.clone()))
                .link(
                    t("作者", "Author"),
                    Action::to(Route::Author(item.author.clone())),
                );
            #[cfg(target_family = "wasm")]
            {
                use super::member::Edit;
                use symbia_client::browser::Section;
                original = original
                    .link(
                        t("参与讨论", "Join discussion"),
                        Action::Member(Edit::Open(Section::Participate)),
                    )
                    .link(
                        t("我要试这条", "Try privately"),
                        Action::Member(Edit::Open(Section::Try)),
                    );
            }
            original = original
                .link(
                    t("探索关联", "Explore connections"),
                    Action::to(explore(&item.id)),
                )
                .link(
                    t("阅读原文 ↗", "Read HTML ↗"),
                    Action::Open(format!("/i/{}?view=reader#original", item.id)),
                );
            for (idx, image) in item.images.iter().enumerate() {
                let label = if image.caption.is_empty() {
                    format!("{} {}", t("图片", "Image"), idx + 1)
                } else {
                    image.caption.clone()
                };
                original =
                    original.link(label, Action::Open(format!("/api/v1/images/{}", image.id)));
            }
            c.aside.extend(
                d.related
                    .iter()
                    .take(5)
                    .map(|item| (item.title.clone(), Action::to(Route::Item(item.id.clone())))),
            );
            let citation = |s: &ProgressSource| {
                s.target(&item.id).map(|location| {
                    let name = match s.kind.as_str() {
                        "comment" => t("评论", "Comment"),
                        "question" => t("问题", "Question"),
                        "evidence" => t("反馈", "Feedback"),
                        "practice" => t("实践", "Practice"),
                        _ => t("原文", "Original"),
                    };
                    let text = s.excerpt.chars().take(30).collect::<String>();
                    (format!("{name} · {text}"), Action::Go(location))
                })
            };
            if tab == 1 {
                let mut snapshots: Vec<_> = d.revisions.iter().collect();
                snapshots.sort_by_key(|r| std::cmp::Reverse(r.version));
                let mut timeline = Row::new(t("修订时间轴", "Revision timeline"))
                    .meta(format!(
                        "{} v{}   ·   {} {}",
                        t("当前原文", "Original"),
                        item.version,
                        snapshots.len(),
                        t("个可见版本", "visible revisions")
                    ))
                    .tone(Tone::Heading);
                for r in &snapshots {
                    timeline.links.push((
                        format!("v{}", r.version),
                        Action::Go(Location {
                            route: Route::Item(item.id.clone()),
                            anchor: Some(format!("revision-{}", r.version)),
                        }),
                    ));
                }
                c.rows.push(timeline);
                for (index, r) in snapshots.iter().enumerate() {
                    let mut lines = vec![];
                    if let Some(diff) = snapshots.get(index + 1).and_then(|old| changes(old, r, en))
                    {
                        lines.push(diff);
                    } else if r.version > 1 {
                        lines.push(
                            t("前一版本不可见，无法比较", "Previous revision unavailable")
                                .to_owned(),
                        );
                    }
                    if !r.conditions.is_empty() {
                        lines.push(r.conditions.clone());
                    }
                    lines.push(plain(&r.body));
                    let mut row = Row::new(format!("v{}   {}", r.version, r.title))
                        .body(lines.join("\n\n"))
                        .meta(format!("{} · {}", r.created_at, r.reason))
                        .anchor(format!("revision-{}", r.version));
                    if r.version == item.version {
                        row.tone = Tone::Progress
                    }
                    for e in d
                        .evidence
                        .iter()
                        .filter(|e| e.used_version == Some(r.version))
                    {
                        let label = status(e.outcome.as_deref().unwrap_or("unverified"), en);
                        row.links.push((
                            format!("{} · {label}", e.author),
                            Action::Go(Location {
                                route: Route::Item(item.id.clone()),
                                anchor: Some(format!("e-{}", e.id)),
                            }),
                        ));
                    }
                    for practice in &d.practices {
                        if let Some(link) = practice.links.iter().find(|l| {
                            l.id == item.id
                                && l.used_version == Some(r.version)
                                && l.version.is_none_or(|v| v == item.version)
                        }) {
                            row.links.push((
                                format!(
                                    "{} · {} · {} {}",
                                    t("实践", "Practice"),
                                    status(&practice.entry.outcome, en),
                                    t("关联", "Linked"),
                                    version(link.linked_version)
                                ),
                                Action::to(Route::Practice(practice.id.clone())),
                            ));
                        }
                    }
                    if let Some(progress) = &d.progress {
                        for card in progress
                            .current
                            .iter()
                            .chain(&progress.history)
                            .filter(|card| card.item_version == r.version)
                        {
                            let current = progress.current.as_ref().is_some_and(|p| {
                                p.version == card.version && p.item_version == item.version
                            });
                            let anchor = if current {
                                "progress".into()
                            } else {
                                format!("progress-{}", card.version)
                            };
                            row.links.push((
                                format!(
                                    "{} v{}",
                                    if current {
                                        t("当前进展", "Current update")
                                    } else {
                                        t("历史进展", "Earlier update")
                                    },
                                    card.version
                                ),
                                Action::Go(Location {
                                    route: Route::Item(item.id.clone()),
                                    anchor: Some(anchor),
                                }),
                            ));
                        }
                    }
                    c.rows.push(row);
                }
                // A linked version is a publication-time reference. Never use
                // it to fill in a missing tested revision.
                let unknown = d
                    .evidence
                    .iter()
                    .filter(|e| e.used_version.is_none())
                    .count()
                    + d.practices
                        .iter()
                        .filter(|p| {
                            p.links
                                .iter()
                                .any(|l| l.id == item.id && l.used_version.is_none())
                        })
                        .count();
                if unknown > 0 {
                    c.rows.push(
                        Row::new(format!(
                            "{} · {unknown}",
                            t("试用版本未知", "Unknown tested version")
                        ))
                        .body(t(
                            "这些记录仍可查看，未归入任何修订。",
                            "These visible reports are not assigned to any revision.",
                        ))
                        .link(t("查看来源列表", "View source list"), Action::Tab(3)),
                    );
                }
            } else if tab == 2 || tab == 3 {
                // Both views share the same live data, ordering and filters.
                c.aside.clear();
                let mut graph = super::graph::Map::new(d, en);
                if let Some(key) = pos.focus.as_deref().filter(|key| key.starts_with("map/")) {
                    c.missing = !graph.restore(key);
                }
                c.virtualize = tab == 3;
                c.graph = Some(graph);
            } else {
                c.rows.push(original);
                if !item.invite.is_empty() {
                    c.rows
                        .push(Row::new(t("讨论邀请", "Invitation")).body(&item.invite));
                }
                #[cfg(target_family = "wasm")]
                {
                    c.rows.push(Row::new(t("问题", "Questions")).link(
                        t("补充问题", "Ask a follow-up"),
                        Action::Member(super::member::Edit::Questions(item.id.clone(), None)),
                    ));
                }
                let mut replies = std::collections::HashMap::<&str, Vec<&Discussion>>::new();
                let mut comments = Vec::new();
                for comment in &d.comments {
                    if let Some(id) = comment.question_id.as_deref() {
                        replies.entry(id).or_default().push(comment);
                    } else {
                        comments.push(comment);
                    }
                }
                let comment_row = |entry: &Discussion| {
                    Row::new(&entry.author)
                        .meta(&entry.created_at)
                        .body(plain(&entry.body))
                        .anchor(format!("c-{}", entry.id))
                };
                for q in &item.questions {
                    c.rows.push(question_row(q, true, en));
                    for comment in replies.remove(q.id.as_str()).unwrap_or_default() {
                        c.rows.push(
                            comment_row(comment)
                                .meta(format!(
                                    "{} · {}",
                                    t("成员回答", "Member response"),
                                    comment.created_at
                                ))
                                .link(t("对应问题", "Question"), Action::Go(q.location())),
                        );
                    }
                }
                item_links(&mut c, d, &pos.location.route, en);
                graph_rows(&mut c, &d.graph, Some(&item.id), true, en);
                if let Some(progress) = &d.progress {
                    if progress.current.is_none() {
                        c.rows.push(
                            Row::new(if progress.pending {
                                t("正在整理", "In progress")
                            } else {
                                t("暂无可见进展", "No current progress")
                            })
                            .anchor("progress"),
                        );
                    }
                    for card in progress.current.iter().chain(&progress.history) {
                        let current = progress
                            .current
                            .as_ref()
                            .is_some_and(|latest| card.version == latest.version);
                        let mut r = Row::new(format!(
                            "{} v{}",
                            if current {
                                t("AI 讨论进展", "AI discussion update")
                            } else {
                                t("历史进展", "Earlier update")
                            },
                            card.version
                        ))
                        .meta(format!(
                            "{} v{}",
                            t("整理自原文", "Based on original"),
                            card.item_version
                        ))
                        .tone(Tone::Progress)
                        .body(format!(
                            "{}\n{}\n{}",
                            card.summary, card.conditions, card.question
                        ))
                        .anchor(if current {
                            "progress".to_owned()
                        } else {
                            format!("progress-{}", card.version)
                        });
                        r.links = card.sources.iter().filter_map(citation).collect();
                        c.rows.push(r);
                    }
                } else if d.progress_failed {
                    c.rows.push(
                        Row::new(t("进展加载失败", "Progress unavailable"))
                            .anchor("progress")
                            .tone(Tone::Warning),
                    );
                }
                for a in &d.answers {
                    c.rows.push(
                        Row::new(format!(
                            "{} · {}",
                            t("公开解答", "Public answer"),
                            a.question
                        ))
                        .body(if a.blocks.is_empty() {
                            a.answer.as_str()
                        } else {
                            t(
                                "查看各项结论与依据",
                                "Inspect each conclusion and its sources",
                            )
                        })
                        .to(Route::Answer(a.id.clone())),
                    );
                }
                c.rows.push(
                    Row::new(format!(
                        "{}  ·  {}",
                        t("使用反馈", "Feedback"),
                        d.evidence.len()
                    ))
                    .anchor("feedback"),
                );
                for e in &d.evidence {
                    let outcome = e.outcome.as_deref().unwrap_or("—");
                    let name = status(outcome, en);
                    let mut row = Row::new(format!("{} · {name}", e.author))
                        .meta(format!(
                            "{} {}   ·   {} {}",
                            t("试用", "Tried"),
                            version(e.used_version),
                            t("关联", "Linked"),
                            version(e.linked_version)
                        ))
                        .tone(if matches!(outcome, "failure" | "challenge") {
                            Tone::Warning
                        } else {
                            Tone::Normal
                        })
                        .body(&e.body)
                        .anchor(format!("e-{}", e.id));
                    if let Some(id) = &e.claim_id {
                        row = row.link(t("针对的知识点", "Target claim"), Action::to(explore(id)));
                    }
                    c.rows.push(row);
                }
                c.rows.push(
                    Row::new(format!(
                        "{}  ·  {}",
                        t("公开实践", "Practice reports"),
                        d.practices.len()
                    ))
                    .anchor("practice"),
                );
                for p in &d.practices {
                    c.rows.push(
                        Row::new(&p.entry.title)
                            .body(&p.entry.summary)
                            .meta(&p.entry.outcome)
                            .to(Route::Practice(p.id.clone())),
                    );
                }
                c.rows.push(
                    Row::new(format!("{}  ·  {}", t("评论", "Comments"), comments.len()))
                        .anchor("comments"),
                );
                c.rows.extend(comments.into_iter().map(comment_row));
            }
        }
    }
    if let Some(anchor) = &pos.location.anchor
        && c.graph.is_none()
        && (tab == 0 || (tab == 1 && anchor.starts_with("revision-")))
    {
        c.target = c
            .rows
            .iter()
            .position(|row| row.anchor.as_ref() == Some(anchor));
        c.missing = c.target.is_none();
    }
    // Long discussions have variable row heights. Measure only the visible
    // rows and a small buffer, including when following an evidence anchor.
    if !c.virtualize && c.rows.len() > 80 {
        let state = gpui::ListState::new(c.rows.len(), gpui::ListAlignment::Top, gpui::px(120.));
        let index = c.target.unwrap_or_else(|| pos.offset.max(0.) as usize);
        state.scroll_to(gpui::ListOffset {
            item_ix: index.min(c.rows.len() - 1),
            offset_in_item: gpui::px(0.),
        });
        c.document = Some(state);
    }
    c
}
use chrono::{DateTime, Utc};
use pulldown_cmark::{Event, Options, Parser, Tag, TagEnd};

pub fn plain(markdown: &str) -> String {
    let mut text = String::new();
    for event in Parser::new_ext(
        markdown,
        Options::ENABLE_TABLES | Options::ENABLE_STRIKETHROUGH,
    ) {
        match event {
            Event::Text(s) | Event::Code(s) => text.push_str(&s),
            Event::Start(Tag::Item) => text.push_str("• "),
            Event::End(TagEnd::TableCell) => text.push_str("   "),
            Event::End(
                TagEnd::TableRow | TagEnd::Item | TagEnd::Heading(_) | TagEnd::Paragraph,
            )
            | Event::SoftBreak
            | Event::HardBreak => text.push('\n'),
            _ => {}
        }
    }
    text.trim().to_owned()
}

pub(super) fn status<'a>(value: &'a str, en: bool) -> &'a str {
    if en {
        return value;
    }
    match value {
        "observation" => "观察",
        "fact" => "事实",
        "hypothesis" => "假设",
        "method" => "方法",
        "experience" => "经验",
        "opinion" => "观点",
        "idea" => "想法",
        "equivalent" => "同义",
        "related" => "相关",
        "supports" => "支持",
        "conflicts" => "冲突",
        "similar" => "相似",
        "applies" => "应用",
        "open" => "待解",
        "candidate" => "候选",
        "reviewed" => "已审核",
        "disputed" => "有争议",
        "superseded" => "已被替代",
        "published" => "已发布",
        "failure" => "失败",
        "partial" => "部分有效",
        "success" => "有效",
        "challenge" => "反例",
        "unverified" => "尚未验证",
        _ => value,
    }
}

fn score(entry: &Entry, now: i64) -> f64 {
    let created = entry
        .created_at
        .as_deref()
        .and_then(|s| DateTime::parse_from_rfc3339(s).ok())
        .map_or(0, |t| t.timestamp_millis());
    let age = (now - created).max(0) as f64 / 86_400_000.;
    (entry.popular() as f64).ln_1p() - age.ln_1p()
}

// Only compute the personalized order in the authenticated panel.
#[cfg(any(test, target_family = "wasm"))]
pub(super) fn rank_for_member<'a>(
    items: &mut Vec<Entry>,
    marks: impl Iterator<Item = (&'a str, &'a str)>,
    now: i64,
) {
    use std::collections::HashSet;
    let marked: HashSet<_> = marks.collect();
    let visible = |i: &Entry| !matches!(i.status.as_str(), "draft" | "withdrawn");
    let interests: HashSet<_> = items
        .iter()
        .filter(|i| {
            visible(i)
                && (marked.contains(&("bookmark", i.id.as_str()))
                    || marked.contains(&("like", i.id.as_str())))
        })
        .flat_map(|i| i.tags.iter().cloned())
        .collect();
    items.retain(visible);
    let rank = |i: &Entry| {
        let creator = marked.contains(&("creator", i.author.as_str()));
        let tag = i.tags.iter().any(|id| interests.contains(id));
        score(i, now) + f64::from(u8::from(creator) * 3 + u8::from(tag) * 2)
    };
    items.sort_by(|a, b| {
        rank(b)
            .total_cmp(&rank(a))
            .then_with(|| b.created_at.cmp(&a.created_at))
    });
}

#[cfg(test)]
mod tests {
    use super::plain;
    #[test]
    fn each_answer_block_keeps_its_own_live_citation() {
        use super::*;
        let mut answer = Answer {
            id: "ans".into(),
            question_id: "q".into(),
            question: "Question".into(),
            item_id: "i".into(),
            created_at: None,
            version: Some(1),
            sources: vec![],
            answer: "Do not repeat old combined text".into(),
            blocks: vec![AnswerBlock {
                id: "b".into(),
                body: "Current conclusion".into(),
                sources: vec![Source {
                    id: "comment".into(),
                    item_id: Some("i".into()),
                    title: "Discussion".into(),
                    source_ref: Some("r".into()),
                    claim: Some("claim".into()),
                    category: "comment".into(),
                    version: Some(2),
                    used_version: None,
                    linked_version: None,
                    evidence_id: None,
                }],
            }],
        };
        let mut c = Content::default();
        answer_rows(&mut c, &answer, true);
        assert_eq!(c.rows.len(), 2);
        assert_eq!(c.rows[0].body, "");
        assert!(matches!(&c.rows[0].links[0].1,Action::Go(loc) if loc.path()=="/i/i#q-q"));
        assert_eq!(c.rows[1].body, "Current conclusion");
        assert!(matches!(&c.rows[1].links[0].1,Action::Go(loc) if loc.path()=="/i/i#c-comment"));
        assert!(
            matches!(&c.rows[1].links[1].1,Action::Go(loc) if loc.path()=="/explore?center=claim")
        );
        answer.blocks[0].sources.clear();
        let mut refreshed = Content::default();
        answer_rows(&mut refreshed, &answer, true);
        assert!(
            refreshed
                .rows
                .iter()
                .all(|r| r.body != "Current conclusion")
        );
    }
    #[test]
    fn personal_interests_are_scoped_and_only_count_once() {
        use symbia_client::Entry;
        let post = |id: &str, tags: &[&str]| Entry {
            id: id.into(),
            title: id.into(),
            questions: vec![],
            invite: String::new(),
            author: id.into(),
            version: 1,
            status: "published".into(),
            conditions: String::new(),
            body: String::new(),
            tags: tags.iter().map(|t| t.to_string()).collect(),
            negatives: 0,
            comments: 0,
            likes: 0,
            bookmarks: 0,
            images: vec![],
            progress: None,
            summary: None,
            created_at: Some("2026-01-01T00:00:00Z".into()),
        };
        let source = post("note", &["method", "control"]);
        let mut hidden = post("hidden", &["private"]);
        hidden.status = "withdrawn".into();
        let public = vec![
            post("other", &["private"]),
            post("tags", &["method", "control"]),
            post("author", &[]),
            post("both", &["method"]),
            source,
            hidden,
        ];
        for mark in ["bookmark", "like"] {
            let mut viewed = public.clone();
            super::rank_for_member(
                &mut viewed,
                [
                    ("creator", "author"),
                    ("creator", "both"),
                    (mark, "note"),
                    ("like", "hidden"),
                ]
                .into_iter(),
                0,
            );
            let ids: Vec<_> = viewed.iter().map(|i| i.id.as_str()).collect();
            assert_eq!(ids, ["both", "author", "tags", "note", "other"]);
        }
        let mut anonymous = public.clone();
        super::rank_for_member(&mut anonymous, std::iter::empty(), 0);
        assert_eq!(anonymous[0].id, "other");
        assert_eq!(public.len(), 6);
    }
    #[test]
    fn no_inferences_across_hidden_revisions() {
        let r = symbia_client::Revision {
            title: "方法".into(),
            version: 1,
            body: "正文".into(),
            conditions: "白天".into(),
            reason: String::new(),
            created_at: String::new(),
        };
        let mut next = r.clone();
        next.conditions = "夜晚".into();
        next.version = 3;
        assert!(super::changes(&r, &next, false).is_none());
        next.version = 2;
        assert_eq!(
            super::changes(&r, &next, false).unwrap(),
            "v1 → v2   ·   适用条件"
        );
    }
    #[test]
    fn markdown_does_not_display_raw_markup_or_external_image_urls() {
        let text =
            plain("**记录** <b>现场</b> ![局部](https://remote.example/p) [说明](javascript:bad)");
        assert_eq!(text, "记录 现场 局部 说明");
    }
}
