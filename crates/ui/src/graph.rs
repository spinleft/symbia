//! The map and its list are two projections of one authorized ItemDetail.
//! All titles, geometry, citation edges and dates die with Content. History
//! carries only a typed version key. Commands never carry copies of nodes.
use super::presentation::{plain, status, version};
use super::{Command, Reader, Row, Tone};
use chrono::{DateTime, Utc};
use std::{
    cell::Cell,
    collections::{HashMap, HashSet},
    rc::Rc,
};
use symbia_client::{Entry, ItemDetail, Location, Route};

#[cfg(any(test, feature = "graph-stress"))]
mod fixtures;
mod paint;
#[cfg(all(feature = "graph-stress", not(target_family = "wasm")))]
pub(crate) mod stress;
#[cfg(test)]
mod tests;
mod view;

type Id = usize;
type Grid = (i32, i32);
type XY = (f32, f32);
const GAP: XY = (218., 102.);
const CARD: XY = (178., 66.);

fn label(en: bool, zh: &'static str, us: &'static str) -> &'static str {
    if en { us } else { zh }
}
fn day(at: Option<i64>, en: bool) -> String {
    at.and_then(DateTime::<Utc>::from_timestamp_millis)
        .map(|t| t.format("%Y-%m-%d %H:%M UTC").to_string())
        .unwrap_or_else(|| label(en, "时间未知", "Date unknown").into())
}
fn stamp(date: Option<&str>) -> Option<i64> {
    DateTime::parse_from_rfc3339(date?)
        .ok()
        .map(|d| d.timestamp_millis())
}
fn short(text: &str, n: usize) -> String {
    let clean = text.split_whitespace().collect::<Vec<_>>().join(" ");
    let mut it = clean.chars();
    let mut s = it.by_ref().take(n).collect::<String>();
    if it.next().is_some() {
        s.push('…')
    }
    s
}

/// The type prevents collisions between a practice, a report and an item
/// sharing an ID. A cited version is separate from the live target version.
#[derive(Clone, Copy, Debug, Eq, Hash, PartialEq, Ord, PartialOrd)]
enum Kind {
    Item,
    Question,
    Practice,
    Evidence,
    Comment,
    Progress,
    Answer,
    Claim,
    Concept,
}
impl Kind {
    fn title(self, en: bool) -> &'static str {
        match self {
            Self::Item => label(en, "条目", "Item"),
            Self::Question => label(en, "问题", "Question"),
            Self::Practice => label(en, "实践", "Practice"),
            Self::Evidence => label(en, "反馈", "Report"),
            Self::Comment => label(en, "评论", "Comment"),
            Self::Progress => label(en, "进展", "Update"),
            Self::Answer => label(en, "公开解答", "Answer"),
            Self::Claim => label(en, "AI 知识点", "AI claim"),
            Self::Concept => label(en, "概念", "Concept"),
        }
    }
}
#[derive(Debug, Hash, Eq, PartialEq)]
struct Key(Kind, String, Option<u32>);
impl Key {
    fn text(&self) -> String {
        format!("map/{:?}/{}/{}", self.0, self.1, version(self.2))
    }
}

struct Node {
    key: Key,
    title: String,
    meta: String,
    at: Option<i64>,
    location: Location,
    warning: bool,
}
impl Node {
    fn item(item: &Entry, en: bool) -> Self {
        let kind = Kind::Item.title(en);
        Self {
            key: Key(Kind::Item, item.id.clone(), Some(item.version)),
            title: short(&item.title, 120),
            meta: format!("{} v{} · {}", kind, item.version, status(&item.status, en)),
            at: stamp(item.created_at.as_deref()),
            location: Location::new(Route::Item(item.id.clone())),
            warning: false,
        }
    }
}

struct Edge {
    from: Id,
    to: Id,
    why: String,
}
impl Edge {
    fn other(&self, id: Id) -> Id {
        if self.from == id { self.to } else { self.from }
    }
}

#[derive(Default)]
struct Model {
    nodes: Vec<Node>,
    edges: Vec<Edge>,
    links: Vec<Vec<Id>>,
    dates: Vec<i64>,
}
impl Model {
    fn insert(&mut self, node: Node) -> Id {
        let id = self.nodes.len();
        self.nodes.push(node);
        self.links.push(vec![]);
        id
    }
    fn connect(&mut self, from: Id, to: Id, why: String) {
        if from == to {
            return;
        }
        let i = self.edges.len();
        self.edges.push(Edge { from, to, why });
        self.links[from].push(i);
        self.links[to].push(i);
    }
    fn build(d: &ItemDetail, en: bool) -> Self {
        let t = |zh, us| label(en, zh, us);
        let root = &d.item;
        let anchor = |a: String| Location {
            route: Route::Item(root.id.clone()),
            anchor: Some(a),
        };
        let mut m = Model::default();
        let mut central = Node::item(root, en);
        central.location = anchor("original".into());
        m.insert(central);
        let mut items = HashMap::from([(root.id.as_str(), 0)]);
        // Recommendations and shared tags do not imply a citation.
        for (links, inbound) in [(&d.links, false), (&d.backlinks, true)] {
            for link in links {
                if link.target.is_empty() || link.status == "withdrawn" || link.target == root.id {
                    continue;
                }
                let entry = *items.entry(link.target.as_str()).or_insert_with(|| {
                    m.insert(Node {
                        key: Key(
                            Kind::Item,
                            link.target.clone(),
                            if inbound { None } else { link.current_version },
                        ),
                        title: short(&link.title, 120),
                        meta: Kind::Item.title(en).into(),
                        at: None,
                        location: Location::new(Route::Item(link.target.clone())),
                        warning: false,
                    })
                });
                let evidence = link.purpose == "evidence";
                let purpose = if evidence {
                    t("作为依据", "Evidence")
                } else {
                    t("延伸阅读", "Further reading")
                };
                let changed = link.status != "current";
                m.nodes[entry].warning |= evidence && changed;
                let state = if changed {
                    t("版本已变化", "Version changed")
                } else {
                    ""
                };
                let (from, to) = if inbound { (entry, 0) } else { (0, entry) };
                m.connect(from, to, format!("{purpose} v{} {state}", link.version));
            }
        }
        let mut questions = HashMap::new();
        for q in root.questions.iter().filter(|q| q.item_id == root.id) {
            let id = m.insert(Node {
                key: Key(Kind::Question, q.id.clone(), Some(q.revision)),
                title: short(&q.body, 120),
                meta: format!(
                    "{} · {} · @{}",
                    Kind::Question.title(en),
                    super::presentation::question_status(&q.status, en),
                    q.author
                ),
                at: None,
                location: q.location(),
                warning: false,
            });
            questions.insert(q.id.as_str(), id);
            m.connect(0, id, t("提出问题", "Raises question").into());
        }
        let mut concepts = HashMap::new();
        let mut claims = HashMap::new();
        for claim in &d.graph.claims {
            if claim.item.as_deref() == Some(root.id.as_str())
                && claim.source_kind == "item"
                && claim.source_version != root.version
            {
                continue;
            }
            if claims.contains_key(claim.id.as_str()) {
                continue;
            }
            let id = m.insert(Node {
                key: Key(Kind::Claim, claim.id.clone(), Some(claim.version)),
                title: short(&claim.body, 120),
                meta: format!(
                    "{} · {} · {} · v{}",
                    Kind::Claim.title(en),
                    status(&claim.kind, en),
                    status(&claim.status, en),
                    claim.version
                ),
                at: None,
                location: Location {
                    route: Route::Item(root.id.clone()),
                    anchor: Some(format!("claim-{}", claim.id)),
                },
                warning: matches!(claim.status.as_str(), "disputed" | "superseded"),
            });
            claims.insert(claim.id.as_str(), id);
            let parent = if claim.source_kind == "question" {
                questions.get(claim.source_id.as_str())
            } else {
                claim.item.as_ref().and_then(|id| items.get(id.as_str()))
            };
            if let Some(item) = parent {
                m.connect(
                    id,
                    *item,
                    format!(
                        "{} v{}",
                        t("提取自", "Extracted from"),
                        claim.source_version
                    ),
                );
            }
            for concept in &claim.concepts {
                let target = *concepts.entry(concept.id.as_str()).or_insert_with(|| {
                    m.insert(Node {
                        key: Key(Kind::Concept, concept.id.clone(), None),
                        title: short(&concept.name, 120),
                        meta: Kind::Concept.title(en).into(),
                        at: None,
                        location: Location::new(Route::Explore {
                            center: Some(concept.id.clone()),
                            cursor: 0,
                        }),
                        warning: false,
                    })
                });
                m.connect(id, target, t("涉及概念", "Mentions concept").into());
            }
        }
        for relation in &d.graph.relations {
            // The graph endpoint returns edges to live claims on other pages.
            // Preserve the returned IDs and titles only; fetch the claim on navigation.
            let left = relation.left_claim.as_str();
            let right = relation.right_claim.as_str();
            if !claims.contains_key(left) && !claims.contains_key(right) {
                continue;
            }
            for (id, title, item) in [
                (left, &relation.left_title, &relation.left_item),
                (right, &relation.right_title, &relation.right_item),
            ] {
                if item.as_ref() == Some(&root.id) {
                    continue;
                }
                claims.entry(id).or_insert_with(|| {
                    m.insert(Node {
                        key: Key(Kind::Claim, id.into(), None),
                        title: short(title, 120),
                        meta: Kind::Claim.title(en).into(),
                        at: None,
                        location: Location::new(Route::Explore {
                            center: Some(id.into()),
                            cursor: 0,
                        }),
                        warning: false,
                    })
                });
            }
            let (Some(&from), Some(&to)) = (claims.get(left), claims.get(right)) else {
                continue;
            };
            let label = if relation.disputed {
                m.nodes[from].warning = true;
                m.nodes[to].warning = true;
                t("争议假设", "Disputed hypothesis")
            } else {
                t("待验证假设", "Unverified hypothesis")
            };
            m.connect(
                from,
                to,
                format!(
                    "{label} · {} · {} · {} · {}",
                    status(&relation.kind, en),
                    relation.reason,
                    relation.conditions,
                    relation.uncertainty
                ),
            );
        }
        let mut evidence = HashMap::new();
        for e in &d.evidence {
            if evidence.contains_key(e.id.as_str()) {
                continue;
            }
            let outcome = e.outcome.as_deref().unwrap_or("unverified");
            let i = m.insert(Node {
                key: Key(Kind::Evidence, e.id.clone(), None),
                title: short(&e.body, 120),
                meta: format!(
                    "{} · {} · {}",
                    Kind::Evidence.title(en),
                    status(outcome, en),
                    e.author
                ),
                at: stamp(Some(&e.created_at)),
                location: anchor(format!("e-{}", e.id)),
                warning: matches!(outcome, "challenge" | "failure"),
            });
            evidence.insert(e.id.as_str(), i);
            if let Some(&target) = e.claim_id.as_deref().and_then(|id| claims.get(id)) {
                m.connect(i, target, t("针对知识点", "Feedback on claim").into());
            }
            m.connect(
                i,
                0,
                format!(
                    "{} {} · {} {}",
                    t("试用", "Tried"),
                    version(e.used_version),
                    t("关联", "Linked"),
                    version(e.linked_version)
                ),
            );
        }
        let mut practices = HashMap::new();
        for p in &d.practices {
            let Some(link) = p
                .links
                .iter()
                .find(|l| l.id == root.id && l.version.is_none_or(|v| v == root.version))
            else {
                continue;
            };
            if practices.contains_key(p.id.as_str()) {
                continue;
            }
            let i = m.insert(Node {
                key: Key(Kind::Practice, p.id.clone(), None),
                title: short(&p.entry.title, 120),
                meta: format!(
                    "{} · {}",
                    Kind::Practice.title(en),
                    status(&p.entry.outcome, en)
                ),
                at: stamp(p.created_at.as_deref()),
                location: Location::new(Route::Practice(p.id.clone())),
                warning: matches!(p.entry.outcome.as_str(), "challenge" | "failure"),
            });
            practices.insert(p.id.as_str(), i);
            if let Some(&target) = link.claim.as_deref().and_then(|id| claims.get(id)) {
                m.connect(i, target, t("检验知识点", "Tests claim").into());
            }
            m.connect(
                i,
                0,
                format!(
                    "{} {} · {} {}",
                    t("试用", "Tried"),
                    version(link.used_version),
                    t("发布关联", "Linked at"),
                    version(link.linked_version)
                ),
            );
            if let Some(eid) = link.evidence_id.as_deref().and_then(|k| evidence.get(k)) {
                m.connect(i, *eid, t("对应反馈", "Linked report").to_owned());
            }
        }
        let mut comments = HashMap::new();
        let comment_index: HashMap<_, _> = d.comments.iter().map(|c| (c.id.as_str(), c)).collect();
        for comment in &d.comments {
            let Some(&question) = comment
                .question_id
                .as_deref()
                .and_then(|id| questions.get(id))
            else {
                continue;
            };
            let id = m.insert(Node {
                key: Key(Kind::Comment, comment.id.clone(), None),
                title: short(&plain(&comment.body), 120),
                meta: format!("{} · {}", t("成员回答", "Member response"), comment.author),
                at: stamp(Some(&comment.created_at)),
                location: anchor(format!("c-{}", comment.id)),
                warning: false,
            });
            comments.insert(comment.id.as_str(), id);
            m.connect(id, question, t("回答问题", "Answers question").into());
        }
        let mut versions = HashSet::new();
        if let Some(progress) = &d.progress {
            for (card, current) in progress
                .current
                .iter()
                .map(|c| (c, true))
                .chain(progress.history.iter().map(|c| (c, false)))
            {
                // Progress and detail come from separate reads. If any input
                // vanished in between, omit the entire dependent projection.
                if (current && card.item_version != root.version)
                    || (!current
                        && card.item_version != root.version
                        && !d.revisions.iter().any(|r| r.version == card.item_version))
                    || card.sources.is_empty()
                    || !card.sources.iter().all(|s| match s.kind.as_str() {
                        "item" => s.id == root.id,
                        "comment" => comment_index.contains_key(s.id.as_str()),
                        "question" => questions.contains_key(s.id.as_str()),
                        "practice" => practices.contains_key(s.id.as_str()),
                        "evidence" => evidence.contains_key(s.id.as_str()),
                        _ => false,
                    })
                    || !versions.insert(card.version)
                {
                    continue;
                }
                let i = m.insert(Node {
                    key: Key(Kind::Progress, root.id.clone(), Some(card.version)),
                    title: short(&card.summary, 120),
                    meta: format!(
                        "{} v{} · {} v{}",
                        if current {
                            Kind::Progress.title(en)
                        } else {
                            t("历史进展", "History")
                        },
                        card.version,
                        t("原文", "Item"),
                        card.item_version
                    ),
                    at: stamp(card.created_at.as_deref()),
                    location: anchor(if current {
                        "progress".into()
                    } else {
                        format!("progress-{}", card.version)
                    }),
                    warning: false,
                });
                let mut cited = HashSet::new();
                for (n, s) in card.sources.iter().enumerate() {
                    let target = match s.kind.as_str() {
                        "item" => 0,
                        "comment" => *comments.entry(s.id.as_str()).or_insert_with(|| {
                            let c = comment_index[s.id.as_str()];
                            m.insert(Node {
                                key: Key(Kind::Comment, s.id.clone(), None),
                                title: short(&plain(&c.body), 120),
                                meta: format!("{} · {}", Kind::Comment.title(en), c.author),
                                at: stamp(Some(&c.created_at)),
                                location: anchor(format!("c-{}", s.id)),
                                warning: false,
                            })
                        }),
                        "practice" => practices[s.id.as_str()],
                        "question" => questions[s.id.as_str()],
                        "evidence" => evidence[s.id.as_str()],
                        _ => continue,
                    };
                    if cited.insert(target) {
                        let v = if target == 0 {
                            format!(" v{}", card.item_version)
                        } else {
                            String::new()
                        };
                        m.connect(
                            i,
                            target,
                            format!("{} [S{}]{v}", t("进展引用", "Update cites"), n + 1),
                        );
                    }
                }
            }
        }
        for a in &d.answers {
            let Some(&question) = questions.get(a.question_id.as_str()) else {
                continue;
            };
            if a.item_id != root.id || a.version.is_some_and(|v| v != root.version) {
                continue;
            }
            let i = m.insert(Node {
                key: Key(Kind::Answer, a.id.clone(), None),
                title: short(&plain(&a.answer), 120),
                meta: Kind::Answer.title(en).to_owned(),
                at: stamp(a.created_at.as_deref()),
                location: Location::new(Route::Answer(a.id.clone())),
                warning: false,
            });
            m.connect(
                i,
                question,
                format!(
                    "{} {}",
                    t("回答问题", "Answers question"),
                    version(a.version)
                ),
            );
            for (n, s) in a.sources.iter().enumerate() {
                let id = if s.category == "practice" {
                    practices.get(s.id.as_str())
                } else {
                    items.get(s.id.as_str())
                };
                if let Some(&id) = id
                    && id != 0
                    && m.nodes[id].key.2 == s.version
                {
                    m.connect(
                        i,
                        id,
                        format!("{} [{}]", t("解答引用", "Answer cites"), n + 1),
                    );
                }
            }
        }
        m.dates = m.nodes.iter().skip(1).filter_map(|n| n.at).collect();
        m.dates.sort_unstable();
        m.dates.dedup();
        m
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Filter {
    All,
    Citations,
    Trials,
    Negative,
}
impl Filter {
    fn next(self) -> Self {
        match self {
            Self::All => Self::Citations,
            Self::Citations => Self::Trials,
            Self::Trials => Self::Negative,
            Self::Negative => Self::All,
        }
    }
    fn name(self, en: bool) -> &'static str {
        match self {
            Self::All => label(en, "全部关系", "All links"),
            Self::Citations => label(en, "引用", "Citations"),
            Self::Trials => label(en, "实践与反馈", "Trials"),
            Self::Negative => label(en, "反例", "Failures"),
        }
    }
    fn accepts(self, n: &Node) -> bool {
        match self {
            Self::All => true,
            Self::Citations => matches!(
                n.key.0,
                Kind::Item
                    | Kind::Question
                    | Kind::Progress
                    | Kind::Answer
                    | Kind::Comment
                    | Kind::Concept
                    | Kind::Claim
            ),
            Self::Trials => matches!(n.key.0, Kind::Practice | Kind::Evidence),
            Self::Negative => n.warning,
        }
    }
}
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
enum Time {
    All,
    Until(usize),
    Unknown,
}

/// Stable rectangular rings leave the central item at (0,0). No force
/// simulation runs in a frame. Empty cells are skipped by the spatial index.
#[derive(Default)]
struct Layout {
    order: Vec<Id>,
    cells: HashMap<Grid, Id>,
    positions: Vec<Option<Grid>>,
}
impl Layout {
    fn build(model: &Model, filter: Filter, time: Time) -> Self {
        let mut order = vec![0];
        order.extend((1..model.nodes.len()).filter(|&i| {
            let node = &model.nodes[i];
            filter.accepts(node)
                && match time {
                    Time::All => true,
                    Time::Until(i) => node.at.is_some_and(|t| t <= model.dates[i]),
                    Time::Unknown => node.at.is_none(),
                }
        }));
        order[1..].sort_by_key(|&i| {
            let n = &model.nodes[i];
            (n.key.0, std::cmp::Reverse(n.at), i)
        });
        let mut cells = HashMap::with_capacity(order.len());
        let mut positions = vec![None; model.nodes.len()];
        let mut add = |p: Grid| {
            let Some(&id) = order.get(cells.len()) else {
                return;
            };
            cells.insert(p, id);
            positions[id] = Some(p);
        };
        add((0, 0));
        let mut r = 1;
        while (2 * r - 1) * (2 * r - 1) < order.len() as i32 {
            for y in 0..r {
                for sign in [-1, 1] {
                    add((sign * r, y));
                    add((-y, sign * r));
                    if y != 0 {
                        add((sign * r, -y));
                        add((y, sign * r));
                    }
                }
            }
            for x in [-r, r] {
                for y in [-r, r] {
                    add((x, y));
                }
            }
            r += 1;
        }
        Self {
            order,
            cells,
            positions,
        }
    }
    fn point(&self, id: Id) -> XY {
        let (x, y) = self.positions[id].unwrap_or_default();
        (x as f32 * GAP.0, y as f32 * GAP.1)
    }
    fn visible(&self, cam: Camera, size: XY) -> Vec<Id> {
        let min = cam.world((-size.0 / 2., -size.1 / 2.));
        let max = cam.world((size.0 / 2., size.1 / 2.));
        let range = |a: f32, b: f32, gap: f32, side: f32| {
            ((a - side / 2.) / gap).ceil() as i32..=((b + side / 2.) / gap).floor() as i32
        };
        let mut ids = Vec::new();
        for x in range(min.0, max.0, GAP.0, CARD.0) {
            for y in range(min.1, max.1, GAP.1, CARD.1) {
                if let Some(&id) = self.cells.get(&(x, y)) {
                    ids.push(id);
                }
            }
        }
        ids
    }
}
#[derive(Clone, Copy)]
struct Camera {
    pan: XY,
    scale: f32,
}
impl Default for Camera {
    fn default() -> Self {
        Self {
            pan: (0., 0.),
            scale: 1.,
        }
    }
}
impl Camera {
    fn world(self, p: XY) -> XY {
        (
            (p.0 - self.pan.0) / self.scale,
            (p.1 - self.pan.1) / self.scale,
        )
    }
    fn screen(self, p: XY) -> XY {
        (p.0 * self.scale + self.pan.0, p.1 * self.scale + self.pan.1)
    }
    fn zoom(&mut self, at: XY, factor: f32) {
        let pivot = self.world(at);
        self.scale = (self.scale * factor).clamp(0.20, 2.0);
        self.pan = (at.0 - pivot.0 * self.scale, at.1 - pivot.1 * self.scale);
    }
}

#[derive(Clone, Copy)]
pub(crate) enum Op {
    Locate,
    Home,
    Zoom(f32),
    Pan(XY),
    Next(i32),
    Pick(Id),
    Nearest(Grid),
    Open,
    Earlier,
    Later,
    AllTime,
    Filter,
    Unknown,
    LowPower,
    NextLink,
    Follow,
}

/// Numeric view state only. Never retain an edge, node or its text while
/// waiting for a new authorization decision.
#[derive(Clone, Copy)]
pub(super) struct Viewport {
    scale: f32,
    offset: XY,
    filter: Filter,
    dated_cutoff: Option<i64>,
    undated: bool,
    lite: bool,
}
pub(super) struct Map {
    model: Rc<Model>,
    layout: Rc<Layout>,
    camera: Camera,
    selected: Id,
    link: usize,
    filter: Filter,
    time: Time,
    low_power: bool,
    surface: Rc<Cell<gpui::Bounds<gpui::Pixels>>>,
    drag: Option<(XY, XY, bool)>,
    painted: Rc<Cell<paint::Stats>>,
}
impl Map {
    pub(super) fn new(d: &ItemDetail, en: bool) -> Self {
        let model = Rc::new(Model::build(d, en));
        let layout = Rc::new(Layout::build(&model, Filter::All, Time::All));
        Self {
            model,
            layout,
            camera: Camera::default(),
            selected: 0,
            link: 0,
            filter: Filter::All,
            time: Time::All,
            low_power: super::host::read_setting("symbia-map-lite").as_deref() == Some("true"),
            surface: Default::default(),
            drag: None,
            painted: Default::default(),
        }
    }
    pub(super) fn len(&self) -> usize {
        self.layout.order.len()
    }
    pub(super) fn bookmark(&self) -> String {
        self.model.nodes[self.selected].key.text()
    }
    pub(super) fn viewport(&self) -> Viewport {
        Viewport {
            scale: self.camera.scale,
            offset: self.camera.screen(self.layout.point(self.selected)),
            filter: self.filter,
            dated_cutoff: match self.time {
                Time::Until(i) => Some(self.model.dates[i]),
                _ => None,
            },
            undated: self.time == Time::Unknown,
            lite: self.low_power,
        }
    }
    pub(super) fn resume(&mut self, v: Viewport) {
        self.camera.scale = v.scale;
        self.filter = v.filter;
        self.low_power = v.lite;
        self.time = if v.undated {
            Time::Unknown
        } else if let Some(t) = v.dated_cutoff {
            self.model
                .dates
                .partition_point(|d| *d <= t)
                .checked_sub(1)
                .map(Time::Until)
                .unwrap_or(Time::All)
        } else {
            Time::All
        };
        let prior = self.selected;
        self.filter();
        if prior == self.selected {
            self.camera.pan.0 += v.offset.0;
            self.camera.pan.1 += v.offset.1;
        }
    }
    pub(super) fn restore(&mut self, key: &str) -> bool {
        if let Some(i) = self.model.nodes.iter().position(|n| n.key.text() == key) {
            self.pick(i);
            true
        } else {
            false
        }
    }
    fn current_edge(&self) -> Option<&Edge> {
        self.model.links[self.selected]
            .iter()
            .map(|&i| &self.model.edges[i])
            .filter(|e| self.layout.positions[e.other(self.selected)].is_some())
            .nth(self.link)
    }
    fn center(&mut self) {
        let (x, y) = self.layout.point(self.selected);
        self.camera.pan = (-x * self.camera.scale, -y * self.camera.scale);
    }
    fn pick(&mut self, id: Id) {
        if self.layout.positions.get(id).is_some_and(Option::is_some) {
            self.selected = id;
            self.link = 0;
            self.center();
        }
    }
    fn pick_next(&mut self, step: i32) {
        let slot = self.slot() as i32;
        self.pick(self.layout.order[(slot + step).rem_euclid(self.len() as i32) as usize]);
    }
    fn slot(&self) -> usize {
        self.layout
            .order
            .iter()
            .position(|&n| n == self.selected)
            .unwrap_or_default()
    }
    fn pick_nearest(&mut self, (dx, dy): Grid) {
        let (x, y) = self.layout.positions[self.selected].unwrap();
        let best = self
            .layout
            .order
            .iter()
            .copied()
            .filter_map(|id| {
                let (a, b) = self.layout.positions[id]?;
                let along = (a - x) * dx + (b - y) * dy;
                let cross = ((a - x) * dy - (b - y) * dx).abs();
                (along > 0).then_some((along + cross * 3, id))
            })
            .min();
        if let Some((_, id)) = best {
            self.pick(id)
        }
    }
    fn filter(&mut self) {
        self.layout = Rc::new(Layout::build(&self.model, self.filter, self.time));
        self.pick(if self.layout.positions[self.selected].is_some() {
            self.selected
        } else {
            0
        });
    }
    fn apply(&mut self, op: Op) -> Option<Location> {
        self.drag = None;
        let count = self.model.dates.len();
        match op {
            Op::Locate => self.center(),
            Op::Home => {
                self.camera = Camera::default();
                self.pick(0);
            }
            Op::Zoom(factor) => self.camera.zoom((0., 0.), factor),
            Op::Pan((x, y)) => {
                self.camera.pan.0 += x;
                self.camera.pan.1 += y;
            }
            Op::Next(step) => self.pick_next(step),
            Op::Pick(id) => self.pick(id),
            Op::Nearest(dir) => self.pick_nearest(dir),
            Op::Open => return Some(self.model.nodes[self.selected].location.clone()),
            Op::Earlier if count > 0 => {
                self.time = Time::Until(match self.time {
                    Time::Until(i) => i.saturating_sub(1),
                    _ => count - 1,
                });
                self.filter();
            }
            Op::Later => {
                self.time = match self.time {
                    Time::Until(i) if i + 1 < count => Time::Until(i + 1),
                    _ => Time::All,
                };
                self.filter();
            }
            Op::AllTime => {
                self.time = Time::All;
                self.filter();
            }
            Op::Unknown => {
                self.time = if self.time == Time::Unknown {
                    Time::All
                } else {
                    Time::Unknown
                };
                self.filter();
            }
            Op::Filter => {
                self.filter = self.filter.next();
                self.filter();
            }
            Op::LowPower => {
                self.low_power = !self.low_power;
                super::host::save_setting(
                    "symbia-map-lite",
                    if self.low_power { "true" } else { "false" },
                );
            }
            Op::NextLink => {
                self.link += 1;
                if self.current_edge().is_none() {
                    self.link = 0
                }
            }
            Op::Follow => {
                if let Some(e) = self.current_edge() {
                    self.pick(e.other(self.selected));
                }
            }
            _ => {}
        }
        None
    }
    fn hit(&self, screen: XY) -> Option<Id> {
        let (x, y) = self.camera.world(screen);
        let cell = ((x / GAP.0).round() as i32, (y / GAP.1).round() as i32);
        let &i = self.layout.cells.get(&cell)?;
        let p = self.layout.point(i);
        ((p.0 - x).abs() <= CARD.0 / 2. && (p.1 - y).abs() <= CARD.1 / 2.).then_some(i)
    }
}
