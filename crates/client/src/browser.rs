//! Browser-only, same-origin session API. The response projections intentionally
//! omit secrets, external URLs, project sources and original draft bodies.
//! None of these types can enter the public page cache or browser history.
use super::*;
use serde_json::{Number, Value, json};
pub mod workspace;

#[derive(Deserialize)]
pub struct Member {
    pub id: String,
    pub name: String,
    pub banned: bool,
    #[serde(default)]
    pub role: String,
}
#[derive(Deserialize)]
pub struct Mark {
    pub kind: String,
    pub target: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Notice {
    pub item_id: String,
    pub title: String,
    pub text: String,
    pub comment_id: Option<String>,
    pub question_id: Option<String>,
    pub read: bool,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Session {
    pub user: Member,
    pub instance_id: String,
    pub marks: Vec<Mark>,
    pub items: Vec<Entry>,
    pub notifications: Vec<Notice>,
    #[serde(default)]
    pub connections: Vec<Connection>,
    #[serde(default)]
    pub proposal_count: u32,
    pub experience_mode: Option<String>,
}
impl Session {
    pub fn can_review(&self) -> bool {
        matches!(self.experience_mode.as_deref(), Some("manual" | "private"))
    }
    pub fn marked(&self, kind: Kind, target: &str) -> bool {
        self.marks
            .iter()
            .any(|m| m.kind == kind.as_str() && m.target == target)
    }
}

#[derive(Deserialize)]
pub struct Experience {
    pub space: String,
    #[serde(flatten)]
    pub entry: Report,
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub name: String,
    pub provider: String,
    pub ready: bool,
    pub unit: Option<String>,
    pub monthly_limit: Option<Number>,
    pub spent: Number,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Run {
    pub purpose: String,
    pub provider: Option<String>,
    pub model: Option<String>,
    pub unit: Option<String>,
    pub run_status: String,
    pub billing: String,
    pub amount: Option<Number>,
    pub reserved: Option<Number>,
    pub created_at: String,
    pub failure_code: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Rule {
    pub id: String,
    pub project_id: String,
    pub action: String,
    pub model: String,
    pub paused: bool,
    pub spent: Number,
    pub monthly_limit: Number,
    pub unit: String,
    pub reason: Option<String>,
    pub next_run_at: Option<String>,
    pub expires_at: String,
}
#[derive(Deserialize)]
pub struct Project {
    pub id: String,
    pub name: String,
}
#[derive(Deserialize)]
pub struct Job {
    pub status: String,
    pub trigger: String,
}
#[derive(Deserialize)]
pub struct Draft {
    pub id: String,
    pub action: String,
    pub revision: u32,
    pub body: String,
    pub title: String,
    pub status: String,
}
impl Draft {
    pub fn reviewable(&self) -> bool {
        self.action == "post" && self.status == "pending" && self.revision > 0 && safe_id(&self.id)
    }
}
#[derive(Deserialize)]
pub struct Automation {
    pub enabled: bool,
    pub worker: String,
    pub projects: Vec<Project>,
    pub rules: Vec<Rule>,
    pub jobs: Vec<Job>,
    pub drafts: Vec<Draft>,
}
#[derive(Deserialize)]
pub struct Queue {
    pub status: String,
    pub count: u32,
}
#[derive(Deserialize)]
pub struct Issue {
    pub reason: String,
    pub status: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Audit {
    pub action: String,
    pub created_at: String,
}
#[derive(Deserialize)]
pub struct Administration {
    pub queue: Vec<Queue>,
    pub reports: Vec<Issue>,
    pub audit: Vec<Audit>,
    pub runs: Vec<Run>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub title: String,
    pub used_version: u32,
    pub current_version: Option<u32>,
    pub status: String,
    pub conditions: String,
    pub expected: String,
    pub tracking: bool,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Alert {
    pub title: String,
    pub used_version: u32,
    pub current_version: Option<u32>,
    pub action: String,
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Section {
    Saved,
    Following,
    Recommended,
    Attempts,
    Experiences,
    Alerts,
    Inbox,
    Compose,
    Participate,
    Try,
    Settings,
    Ledger,
    Automations,
    Admin,
}
pub enum PrivateView {
    Session,
    Attempts(Vec<Attempt>),
    Experiences(Vec<Experience>),
    Alerts(Vec<Alert>),
    Ledger(Vec<Run>),
    Automations(Automation),
    Admin(Administration),
}

#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Kind {
    Bookmark,
    Subscribe,
    Creator,
}
impl Kind {
    fn as_str(self) -> &'static str {
        match self {
            Self::Bookmark => "bookmark",
            Self::Subscribe => "subscribe",
            Self::Creator => "creator",
        }
    }
}
#[derive(Clone, Copy, PartialEq, Eq)]
pub enum Pause {
    Rule,
}

#[derive(Clone)]
pub enum Submission {
    DraftEdit {
        id: String,
        revision: u32,
        title: String,
        body: String,
    },
    DraftPost {
        id: String,
        revision: u32,
        // Kept for the confirmation view only. Approval transmits a revision
        // and confirmation, never private text or project metadata.
        title: String,
        body: String,
    },
    Comment {
        item: String,
        body: String,
    },
    Mark {
        kind: Kind,
        target: String,
        enabled: bool,
    },
    ReadAll,
    Pause {
        kind: Pause,
        id: String,
        label: String,
    },
    Try {
        item: String,
        version: u32,
        conditions: String,
        expected: String,
    },
}

#[derive(PartialEq, Eq, Copy, Clone)]
pub enum Decision {
    SignedOut,
    Changed,
    Rejected,
    Unknown,
    DraftStale,
    DraftUnknown,
}

async fn send(
    request: reqwest::RequestBuilder,
    owner: Option<&str>,
    write: bool,
) -> Result<reqwest::Response, Decision> {
    let mut request = request
        .fetch_credentials_same_origin()
        // Providers may take up to 75s. Aborting a write earlier could hide
        // a successful, billable operation without stopping the provider.
        .timeout(std::time::Duration::from_secs(if write { 95 } else { 15 }));
    if let Some(owner) = owner.filter(|id| !id.is_empty()) {
        request = request.header("X-Symbia-Account", owner);
    }
    let uncertain = if write {
        Decision::Unknown
    } else {
        Decision::Rejected
    };
    let response = request.send().await.map_err(|_| uncertain)?;
    let review = response.url().path().starts_with("/api/v1/drafts/")
        || response.url().path().starts_with("/api/v1/proposals/");
    match response.status().as_u16() {
        200..=299 => Ok(response),
        401 | 403 => Err(Decision::SignedOut),
        404 | 410 if review => Err(Decision::DraftStale),
        409 if owner.is_some() => {
            let changed = response
                .json::<Value>()
                .await
                .is_ok_and(|v| v["error"] == "Account changed");
            Err(if changed {
                Decision::Changed
            } else if review {
                Decision::DraftStale
            } else {
                Decision::Rejected
            })
        }
        400..=499 => Err(Decision::Rejected),
        _ => Err(uncertain),
    }
}
async fn decode<T: serde::de::DeserializeOwned>(
    response: reqwest::Response,
) -> Result<T, Decision> {
    response.json().await.map_err(|_| Decision::Rejected)
}
impl Endpoint {
    pub fn for_instance(&self, instance: Option<&str>) -> Self {
        let mut scoped = self.clone();
        scoped.instance_id = instance.map(str::to_owned);
        scoped
    }
    fn check_instance(&self, id: &str) -> Result<(), Decision> {
        if id.is_empty()
            || self
                .instance_id
                .as_deref()
                .is_some_and(|expected| expected != id)
        {
            Err(Decision::Changed)
        } else {
            Ok(())
        }
    }
    async fn session(&self, owner: Option<&str>) -> Result<Session, Decision> {
        let url = self.absolute("/api/v1/state").ok_or(Decision::SignedOut)?;
        let response = send(self.http.get(url), owner, false).await?;
        let data = decode::<Value>(response).await?;
        if data["user"].is_null() {
            return Err(Decision::SignedOut);
        }
        let session: Session = serde_json::from_value(data).map_err(|_| Decision::Rejected)?;
        self.check_instance(&session.instance_id)?;
        if session.user.banned || session.user.id.is_empty() {
            return Err(Decision::SignedOut);
        }
        if owner.is_some_and(|o| o != session.user.id) {
            return Err(Decision::Changed);
        }
        Ok(session)
    }
    pub async fn member(
        &self,
        section: Section,
        owner: Option<&str>,
    ) -> Result<(Session, PrivateView), Decision> {
        let session = self.session(owner).await?;
        let path = match section {
            Section::Attempts => "/api/v1/attempts/search",
            Section::Experiences => "/api/v1/experiences/search",
            Section::Alerts => "/api/v1/attempts/alerts",
            Section::Ledger => "/api/v1/model-runs",
            Section::Automations => "/api/v1/automations",
            Section::Admin if session.user.role != "admin" => {
                return Err(Decision::Rejected);
            }
            Section::Admin => "/api/v1/admin",
            _ => return Ok((session, PrivateView::Session)),
        };
        let url = self.absolute(path).ok_or(Decision::Rejected)?;
        let request = if matches!(section, Section::Attempts | Section::Experiences) {
            self.http.post(url).json(&json!({}))
        } else {
            self.http.get(url)
        };
        let owner = Some(session.user.id.as_str());
        let response = send(request, owner, false).await?;
        #[derive(Deserialize)]
        struct Attempts {
            attempts: Vec<Attempt>,
        }
        #[derive(Deserialize)]
        struct Reports {
            experiences: Vec<Experience>,
        }
        #[derive(Deserialize)]
        struct Alerts {
            alerts: Vec<Alert>,
        }
        #[derive(Deserialize)]
        struct Ledger {
            runs: Vec<Run>,
        }
        let data = match section {
            Section::Attempts => {
                PrivateView::Attempts(decode::<Attempts>(response).await?.attempts)
            }
            Section::Experiences => {
                PrivateView::Experiences(decode::<Reports>(response).await?.experiences)
            }
            Section::Alerts => PrivateView::Alerts(decode::<Alerts>(response).await?.alerts),
            Section::Ledger => PrivateView::Ledger(decode::<Ledger>(response).await?.runs),
            Section::Automations => PrivateView::Automations(decode(response).await?),
            Section::Admin => PrivateView::Admin(decode(response).await?),
            _ => unreachable!(),
        };
        self.for_instance(Some(&session.instance_id))
            .session(owner)
            .await?;
        Ok((session, data))
    }
    pub async fn submit(
        &self,
        owner: &str,
        data: &Submission,
        key: &str,
    ) -> Result<Option<String>, Decision> {
        let session = self.session(Some(owner)).await?;
        if matches!(
            data,
            Submission::DraftPost { .. } | Submission::DraftEdit { .. }
        ) && !session.can_review()
        {
            return Err(Decision::SignedOut);
        }
        let (path, data) = match data {
            Submission::DraftEdit {
                id,
                revision,
                title,
                body,
            } if safe_id(id) && *revision > 0 => (
                format!("/api/v1/drafts/{id}/review"),
                json!({"action":"edit","revision":revision,"title":title,"body":body}),
            ),
            Submission::DraftPost { id, revision, .. } if safe_id(id) && *revision > 0 => (
                format!("/api/v1/drafts/{id}/review"),
                json!({"action":"approve","revision":revision,"confirmed":true}),
            ),
            Submission::DraftEdit { .. } | Submission::DraftPost { .. } => {
                return Err(Decision::DraftStale);
            }
            Submission::Comment { item, body } if safe_id(item) => (
                format!("/api/v1/items/{item}/comments"),
                json!({"body":body}),
            ),
            Submission::Mark {
                kind,
                target,
                enabled,
            } => (
                "/api/v1/marks".into(),
                json!({"kind":kind.as_str(),"target":target,"enabled":enabled}),
            ),
            Submission::ReadAll => ("/api/v1/notifications/read".into(), json!({})),
            Submission::Pause { kind, id, .. } if safe_id(id) => match kind {
                Pause::Rule => (format!("/api/v1/rules/{id}/pause"), json!({"paused":true})),
            },
            Submission::Try {
                item,
                version,
                conditions,
                expected,
            } => (
                "/api/v1/attempts".into(),
                json!({"itemId":item,"usedVersion":version,"conditions":conditions,"expected":expected}),
            ),
            _ => return Err(Decision::Rejected),
        };
        let url = self.absolute(&path).ok_or(Decision::Rejected)?;
        let request = self
            .http
            .post(url)
            .json(&data)
            .header("Idempotency-Key", key);
        let reply = send(request, Some(owner), true)
            .await?
            .json::<Value>()
            .await
            .map_err(|_| Decision::Unknown)?;
        if path.starts_with("/api/v1/drafts/") {
            let id = reply["id"].as_str().ok_or(Decision::DraftUnknown)?;
            if !safe_id(id) || path != format!("/api/v1/drafts/{id}/review") {
                return Err(Decision::DraftUnknown);
            }
            if data["action"] == "edit"
                && reply["status"] == "pending"
                && reply["revision"].as_u64() == data["revision"].as_u64().map(|n| n + 1)
            {
                return Ok(None);
            }
            if data["action"] == "approve"
                && reply["status"] == "approved"
                && reply["revision"] == data["revision"]
            {
                return reply["itemId"]
                    .as_str()
                    .filter(|id| safe_id(id))
                    .map(|id| Some(id.to_owned()))
                    .ok_or(Decision::DraftUnknown);
            }
            return Err(Decision::DraftUnknown);
        }
        Ok(reply["item"]["id"]
            .as_str()
            .filter(|id| safe_id(id))
            .map(str::to_owned))
    }
}
