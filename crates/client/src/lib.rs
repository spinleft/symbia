//! Public reader shared between GPUI hosts. Only the public wire projection lives
//! here. Session cookies, browser tokens and model connections are never imported.
use serde::{Deserialize, de::DeserializeOwned};
use std::collections::HashSet;
use url::{Url, form_urlencoded::Serializer};

#[derive(Debug, Clone, PartialEq, Eq)]
pub enum Route {
    Home,
    Search(String),
    Knowledge {
        cursor: u64,
    },
    Questions {
        status: String,
        q: String,
        cursor: u32,
    },
    Explore {
        center: Option<String>,
        cursor: u64,
    },
    Item(String),
    Backlinks {
        id: String,
        cursor: String,
    },
    Practice(String),
    Practices {
        q: String,
        cursor: u32,
    },
    Answer(String),
    Author(String),
    Tasks,
}

fn query(value: &str) -> String {
    Serializer::new(String::new())
        .append_pair("q", value)
        .finish()
}

fn safe_id(value: &str) -> bool {
    (1..=100).contains(&value.len())
        && value
            .bytes()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, b'_' | b'-'))
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct Location {
    pub route: Route,
    pub anchor: Option<String>,
}
impl Location {
    pub fn discussion(item: &str, comment: Option<&str>, question: Option<&str>) -> Self {
        let anchor = comment
            .filter(|id| safe_id(id))
            .map(|id| format!("c-{id}"))
            .or_else(|| {
                question
                    .filter(|id| safe_id(id))
                    .map(|id| format!("q-{id}"))
            });
        Self {
            route: Route::Item(item.into()),
            anchor,
        }
    }
    pub fn new(route: Route) -> Self {
        Self {
            route,
            anchor: None,
        }
    }
    pub fn path(&self) -> String {
        let mut path = self.route.path();
        if let Some(anchor) = &self.anchor {
            path.push('#');
            path.push_str(anchor);
        }
        path
    }
    pub fn parse(url: &Url) -> Option<Self> {
        let path = url.path().trim_end_matches('/');
        let parts: Vec<_> = path.split('/').skip(1).collect();
        let param = |key: &str| {
            url.query_pairs()
                .find(|(k, _)| k == key)
                .map(|(_, v)| v.into_owned())
        };
        let route = match parts.as_slice() {
            [] => Route::Home,
            ["i", id] if safe_id(id) => match param("backlinkCursor") {
                None => Route::Item(id.to_string()),
                Some(cursor)
                    if !cursor.is_empty()
                        && cursor.len() <= 1024
                        && !cursor.contains(char::is_control) =>
                {
                    Route::Backlinks {
                        id: id.to_string(),
                        cursor,
                    }
                }
                Some(_) => return None,
            },
            ["answers", id] if safe_id(id) => Route::Answer(id.to_string()),
            ["p", id] if safe_id(id) => Route::Practice(id.to_string()),
            ["u", id] if safe_id(id) => Route::Author(id.to_string()),
            ["search"] => {
                let term = param("q").unwrap_or_default();
                if term.encode_utf16().count() > 240 {
                    return None;
                }
                Route::Search(term)
            }
            ["knowledge"] => Route::Knowledge {
                cursor: param("cursor").map_or(Some(0), |v| v.parse().ok())?,
            },
            ["questions"] | ["practices"] => {
                let q = param("q").unwrap_or_default();
                if q.encode_utf16().count() > 240 || q.contains('\0') {
                    return None;
                }
                let cursor = param("cursor").map_or(Some(0), |v| v.parse().ok())?;
                if path == "/practices" {
                    Route::Practices { q, cursor }
                } else {
                    let status = param("status").unwrap_or_default();
                    if !matches!(status.as_str(), "" | "open" | "partial" | "resolved") {
                        return None;
                    }
                    Route::Questions { status, q, cursor }
                }
            }
            ["tasks"] => Route::Tasks,
            ["explore"] => {
                let center = param("center");
                if center.as_deref().is_some_and(|id| !safe_id(id)) {
                    return None;
                }
                let cursor = param("cursor").map_or(Some(0), |v| v.parse::<u64>().ok())?;
                Route::Explore { center, cursor }
            }
            _ => return None,
        };
        let anchor = url.fragment().map(str::to_owned);
        if anchor.as_deref().is_some_and(|s| !safe_id(s)) {
            return None;
        }
        Some(Self { route, anchor })
    }
}

impl Route {
    pub fn search(&self, q: String) -> Self {
        match self {
            Self::Questions { status, .. } => Self::Questions {
                status: status.clone(),
                q,
                cursor: 0,
            },
            Self::Practices { .. } => Self::Practices { q, cursor: 0 },
            _ => Self::Search(q),
        }
    }
    pub fn item_id(&self) -> Option<&str> {
        match self {
            Self::Item(id) | Self::Backlinks { id, .. } => Some(id),
            _ => None,
        }
    }

    pub fn path(&self) -> String {
        match self {
            Self::Home => "/".into(),
            Self::Search(term) => format!("/search?{}", query(term)),
            Self::Knowledge { cursor: 0 } => "/knowledge".into(),
            Self::Knowledge { cursor } => format!("/knowledge?cursor={cursor}"),
            Self::Questions { q, cursor, .. } | Self::Practices { q, cursor } => {
                let mut params = Serializer::new(String::new());
                let path = if let Self::Questions { status, .. } = self {
                    if !status.is_empty() {
                        params.append_pair("status", status);
                    }
                    "/questions"
                } else {
                    "/practices"
                };
                if !q.is_empty() {
                    params.append_pair("q", q);
                }
                if *cursor != 0 {
                    params.append_pair("cursor", &cursor.to_string());
                }
                let query = params.finish();
                if query.is_empty() {
                    path.into()
                } else {
                    format!("{path}?{query}")
                }
            }
            Self::Explore { center, cursor } => {
                let mut path = "/explore".to_owned();
                if let Some(id) = center {
                    path.push_str(&format!("?center={id}"));
                }
                if *cursor > 0 {
                    path.push(if center.is_some() { '&' } else { '?' });
                    path.push_str(&format!("cursor={cursor}"));
                }
                path
            }
            Self::Item(id) => format!("/i/{id}"),
            Self::Backlinks { id, cursor } => {
                let query = Serializer::new(String::new())
                    .append_pair("backlinkCursor", cursor)
                    .finish();
                format!("/i/{id}?{query}")
            }
            Self::Practice(id) => format!("/p/{id}"),
            Self::Answer(id) => format!("/answers/{id}"),
            Self::Author(id) => format!("/u/{id}"),
            Self::Tasks => "/tasks".into(),
        }
    }
}

#[derive(Clone, Deserialize, Debug)]
pub struct Concept {
    pub id: String,
    pub name: String,
    #[serde(default)]
    pub description: String,
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Claim {
    pub id: String,
    pub status: String,
    pub item: Option<String>,
    pub source_id: String,
    pub source_kind: String,
    #[serde(default)]
    pub correction: String,
    pub title: String,
    pub author: String,
    pub kind: String,
    pub body: String,
    pub conditions: String,
    pub excerpt: String,
    pub version: u32,
    pub source_ref: String,
    pub source_version: u32,
    pub concepts: Vec<Concept>,
}
impl Claim {
    pub fn source(&self) -> Location {
        if self.source_kind == "practice" {
            return Location::new(Route::Practice(self.source_id.clone()));
        }
        let anchor = match self.source_kind.as_str() {
            "comment" => format!("c-{}", self.source_id),
            "question" => format!("q-{}", self.source_id),
            "evidence" => format!("e-{}", self.source_id),
            _ => "original".into(),
        };
        Location {
            route: Route::Item(self.item.clone().unwrap_or_else(|| self.source_id.clone())),
            anchor: Some(anchor),
        }
    }
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Relation {
    pub id: String,
    pub left_claim: String,
    pub right_claim: String,
    pub kind: String,
    pub reason: String,
    pub conditions: String,
    pub uncertainty: String,
    pub disputed: bool,
    pub left_item: Option<String>,
    pub right_item: Option<String>,
    pub left_title: String,
    pub right_title: String,
}

#[derive(Clone, Default, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct KnowledgeGraph {
    pub concepts: Vec<Concept>,
    pub claims: Vec<Claim>,
    pub relations: Vec<Relation>,
    pub next_cursor: Option<u64>,
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct ItemLink {
    pub target: String,
    pub title: String,
    pub version: u32,
    pub current_version: Option<u32>,
    pub purpose: String,
    pub status: String,
    pub note: Option<String>,
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Task {
    pub id: String,
    pub title: String,
    #[serde(alias = "item")]
    pub item_id: String,
    #[serde(default)]
    pub status: String,
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Question {
    pub id: String,
    pub item_id: String,
    pub author: String,
    pub body: String,
    pub status: String,
    pub revision: u32,
    pub demands: u32,
    #[serde(default)]
    pub title: String,
}
impl Question {
    pub fn location(&self) -> Location {
        Location::discussion(&self.item_id, None, Some(&self.id))
    }
}

#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Entry {
    pub id: String,
    pub title: String,
    #[serde(default)]
    pub questions: Vec<Question>,
    #[serde(default)]
    pub invite: String,
    pub version: u32,
    pub status: String,
    pub conditions: String,
    pub tags: Vec<String>,
    #[serde(default)]
    pub author: String,
    #[serde(default)]
    pub body: String,
    #[serde(default)]
    pub negatives: u32,
    #[serde(default)]
    pub comments: u32,
    #[serde(default)]
    pub likes: u32,
    #[serde(default)]
    pub bookmarks: u32,
    #[serde(default)]
    pub images: Vec<Image>,
    pub progress: Option<u32>,
    pub summary: Option<String>,
    pub created_at: Option<String>,
}
impl Entry {
    pub fn progress_eligible(&self) -> bool {
        self.status == "published"
    }
    pub fn popular(&self) -> u64 {
        u64::from(self.comments) * 2
            + u64::from(self.likes)
            + u64::from(self.bookmarks)
            + self
                .questions
                .iter()
                .map(|q| u64::from(q.demands))
                .sum::<u64>()
    }
}
#[derive(Clone, Deserialize, Debug)]
pub struct Image {
    pub id: String,
    pub caption: String,
}
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Discussion {
    pub id: String,
    pub question_id: Option<String>,
    pub claim_id: Option<String>,
    pub author: String,
    pub body: String,
    pub used_version: Option<u32>,
    pub linked_version: Option<u32>,
    pub outcome: Option<String>,
    pub created_at: String,
}
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Revision {
    pub title: String,
    pub body: String,
    pub conditions: String,
    pub reason: String,
    pub version: u32,
    pub created_at: String,
}
#[derive(Clone, Deserialize, Debug)]
pub struct Practice {
    pub id: String,
    pub author: String,
    pub entry: Report,
    pub links: Vec<Source>,
    #[serde(rename = "createdAt")]
    pub created_at: Option<String>,
}
#[derive(Clone, Deserialize, Debug)]
pub struct Report {
    pub title: String,
    pub summary: String,
    pub outcome: String,
    pub conditions: String,
}
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Source {
    pub id: String,
    pub item_id: Option<String>,
    pub source_ref: Option<String>,
    #[serde(alias = "claimId")]
    pub claim: Option<String>,
    #[serde(default)]
    pub title: String,
    #[serde(rename = "type", default = "item_source")]
    pub category: String,
    pub version: Option<u32>,
    pub used_version: Option<u32>,
    pub linked_version: Option<u32>,
    pub evidence_id: Option<String>,
}
fn item_source() -> String {
    "item".into()
}
impl Source {
    pub fn route(&self) -> Route {
        if self.category == "practice" {
            Route::Practice(self.id.clone())
        } else {
            Route::Item(self.item_id.clone().unwrap_or_else(|| self.id.clone()))
        }
    }
}
#[derive(Clone, Deserialize, Debug)]
pub struct AnswerBlock {
    pub id: String,
    pub body: String,
    pub sources: Vec<Source>,
}
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Answer {
    pub id: String,
    pub item_id: String,
    pub question: String,
    pub question_id: String,
    pub answer: String,
    pub sources: Vec<Source>,
    #[serde(default)]
    pub blocks: Vec<AnswerBlock>,
    pub created_at: Option<String>,
    pub version: Option<u32>,
}
#[derive(Clone, Deserialize, Debug)]
pub struct ProgressSource {
    pub id: String,
    pub kind: String,
    pub excerpt: String,
    pub outcome: Option<String>,
}
impl ProgressSource {
    pub fn target(&self, id: &str) -> Option<Location> {
        let anchor = match self.kind.as_str() {
            "item" if self.id == id => "original".to_string(),
            "comment" => format!("c-{}", self.id),
            "question" => format!("q-{}", self.id),
            "evidence" => format!("e-{}", self.id),
            "practice" => return Some(Location::new(Route::Practice(self.id.clone()))),
            _ => return None,
        };
        Some(Location {
            route: Route::Item(id.to_owned()),
            anchor: Some(anchor),
        })
    }
}
#[derive(Clone, Deserialize, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Card {
    pub version: u32,
    pub item_version: u32,
    pub conditions: String,
    pub summary: String,
    pub question: String,
    pub sources: Vec<ProgressSource>,
    pub created_at: Option<String>,
}
#[derive(Clone, Deserialize, Debug)]
pub struct Progress {
    pub current: Option<Card>,
    pub history: Vec<Card>,
    pub pending: bool,
}
#[derive(Clone, Deserialize, Debug)]
pub struct ItemDetail {
    pub item: Entry,
    #[serde(default)]
    pub graph: KnowledgeGraph,
    #[serde(default)]
    pub links: Vec<ItemLink>,
    #[serde(default)]
    pub backlinks: Vec<ItemLink>,
    #[serde(rename = "nextBacklinkCursor", default)]
    pub next_backlink_cursor: Option<String>,
    pub comments: Vec<Discussion>,
    pub evidence: Vec<Discussion>,
    pub practices: Vec<Practice>,
    pub answers: Vec<Answer>,
    pub revisions: Vec<Revision>,
    pub related: Vec<Entry>,
    #[serde(skip)]
    pub progress: Option<Progress>,
    #[serde(skip)]
    pub progress_failed: bool,
}

#[derive(Clone, Debug)]
pub enum Page {
    Graph(KnowledgeGraph),
    Questions(Vec<Question>, Option<u32>),
    List(Vec<Entry>),
    Item(Box<ItemDetail>),
    Practice(Practice),
    Practices(Vec<Practice>, Option<u32>),
    Answer(Answer),
    Tasks(Vec<Task>),
}
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum Failure {
    Unavailable,
    Network,
    Invalid,
    RateLimit,
}

#[derive(Clone, Debug)]
pub struct Endpoint {
    origin: Url,
    http: reqwest::Client,
    #[cfg(target_family = "wasm")]
    instance_id: Option<String>,
}
impl Endpoint {
    pub fn parse(s: &str) -> Option<(Self, Location)> {
        let url = Url::parse(s).ok()?;
        let local = matches!(url.host_str(), Some("localhost" | "127.0.0.1" | "[::1]"));
        if !(url.scheme() == "https" || local && url.scheme() == "http")
            || url.username() != ""
            || url.password().is_some()
        {
            return None;
        }
        let loc = Location::parse(&url)?;
        let origin = url.join("/").ok()?;
        let builder = reqwest::Client::builder();
        #[cfg(not(target_family = "wasm"))]
        let builder = builder
            .redirect(reqwest::redirect::Policy::none())
            .timeout(std::time::Duration::from_secs(15));
        Some((
            Self {
                origin,
                #[cfg(target_family = "wasm")]
                instance_id: None,
                http: builder.build().ok()?,
            },
            loc,
        ))
    }

    pub fn absolute(&self, path: &str) -> Option<String> {
        let link = self.origin.join(path).ok()?;
        (link.origin() == self.origin.origin()
            && link.username().is_empty()
            && link.password().is_none())
        .then(|| link.to_string())
    }
    async fn read<T: DeserializeOwned>(&self, path: &str) -> Result<T, Failure> {
        self.read_public(path, None).await
    }
    async fn read_public<T: DeserializeOwned>(
        &self,
        path: &str,
        body: Option<serde_json::Value>,
    ) -> Result<T, Failure> {
        let url = self
            .absolute(&format!("/api/v1/{path}"))
            .ok_or(Failure::Invalid)?;
        let req = if let Some(body) = body {
            self.http.post(url).json(&body)
        } else {
            self.http.get(url)
        };
        #[cfg(target_family = "wasm")]
        let req = req
            .fetch_credentials_omit()
            .timeout(std::time::Duration::from_secs(15));
        let response = req.send().await.map_err(|_| Failure::Network)?;
        match response.status().as_u16() {
            200 => response.json().await.map_err(|_| Failure::Invalid),
            401 | 403 | 404 | 410 => Err(Failure::Unavailable),
            429 => Err(Failure::RateLimit),
            _ => Err(Failure::Network),
        }
    }
    pub async fn changes(
        &self,
        cursor: &str,
        instance: Option<&str>,
    ) -> Result<ChangePage, Failure> {
        number(cursor)?;
        let mut path = format!("changes?cursor={cursor}&limit=50");
        if let Some(id) = instance {
            path.push('&');
            path.push_str(
                &Serializer::new(String::new())
                    .append_pair("instanceId", id)
                    .finish(),
            );
        }
        self.read(&path).await
    }

    pub async fn fetch(&self, route: &Route) -> Result<Page, Failure> {
        #[derive(Deserialize)]
        struct Items {
            items: Vec<Entry>,
        }
        #[derive(Deserialize)]
        struct Practices {
            practices: Vec<Practice>,
            #[serde(rename = "nextOffset")]
            next_offset: Option<u32>,
        }
        #[derive(Deserialize)]
        struct Questions {
            questions: Vec<Question>,
            #[serde(rename = "nextCursor")]
            next_cursor: Option<u32>,
        }
        #[derive(Deserialize)]
        struct SinglePractice {
            practice: Practice,
        }
        #[derive(Deserialize)]
        struct SingleAnswer {
            answer: Answer,
        }
        #[derive(Deserialize)]
        struct Tasks {
            tasks: Vec<Task>,
        }

        if Location::parse(
            &self
                .origin
                .join(&route.path())
                .map_err(|_| Failure::Invalid)?,
        )
        .is_none_or(|checked| checked.route != *route)
        {
            return Err(Failure::Invalid);
        }
        match route {
            Route::Item(id) | Route::Backlinks { id, .. } => {
                let mut detail: ItemDetail = self
                    .read(&route.path().replacen("/i/", "items/", 1))
                    .await?;
                if detail.item.id != *id {
                    return Err(Failure::Invalid);
                }
                if detail.item.progress_eligible() {
                    match self.read::<Progress>(&format!("items/{id}/progress")).await {
                        Ok(mut p) => {
                            if p.current
                                .as_ref()
                                .is_some_and(|c| c.item_version != detail.item.version)
                            {
                                p.current = None;
                            }
                            detail.progress = Some(p);
                        }
                        Err(Failure::Unavailable) => return Err(Failure::Unavailable),
                        Err(_) => detail.progress_failed = true,
                    }
                }
                Ok(Page::Item(Box::new(detail)))
            }
            Route::Knowledge { .. } => self
                .read(&route.path().replacen("/knowledge", "graph", 1))
                .await
                .map(Page::Graph),
            Route::Explore { .. } => self
                .read(&route.path().replacen("/explore", "graph", 1))
                .await
                .map(Page::Graph),
            Route::Tasks => Ok(Page::Tasks(self.read::<Tasks>("tasks").await?.tasks)),
            Route::Questions { .. } => {
                let data: Questions = self.read(route.path().trim_start_matches('/')).await?;
                Ok(Page::Questions(data.questions, data.next_cursor))
            }
            Route::Practices { q, cursor } => {
                let data: Practices = self
                    .read_public(
                        "practices/search",
                        Some(serde_json::json!({"query":q,"offset":cursor})),
                    )
                    .await?;
                Ok(Page::Practices(data.practices, data.next_offset))
            }
            Route::Practice(id) => Ok(Page::Practice(
                self.read::<SinglePractice>(&format!("practices/{id}"))
                    .await?
                    .practice,
            )),
            Route::Answer(id) => Ok(Page::Answer(
                self.read::<SingleAnswer>(&format!("public-answers/{id}"))
                    .await?
                    .answer,
            )),
            _ => {
                let path = match route {
                    Route::Search(term) => format!("search?{}", query(term)),
                    _ => "items".to_owned(),
                };
                let mut items = self.read::<Items>(&path).await?.items;
                let mut seen = HashSet::new();
                items.retain(|item| {
                    seen.insert(item.id.clone())
                        && match route {
                            Route::Author(id) => item.author == *id,
                            _ => true,
                        }
                });
                Ok(Page::List(items))
            }
        }
    }
}

#[cfg(not(target_family = "wasm"))]
pub mod native;
mod state;
pub use state::*;

#[cfg(target_family = "wasm")]
pub mod browser;
