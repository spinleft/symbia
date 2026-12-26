//! Same-origin forms. Browser inputs never specify a URL, HTTP method,
//! expected account or request ID. Those come from the reviewed command.
use super::{Decision, Endpoint, decode, safe_id, send};
pub use serde_json::{Value as V, json};
#[derive(Clone, Debug, Default)]
pub struct Compose {
    pub evidence: std::collections::HashSet<String>,
    pub practices: Vec<String>,
}
#[derive(Clone, Debug)]
pub enum Area {
    Models,
    Keys,
    Proposals(String),
    EditProposal(String, u64),
    Privacy,
    Ask,
    Create(Compose),
    PublicQuestion(String),
    PublicAnswer(String, Option<String>),
    Automation,
    Attempts(String, u32),
    Experiences(String, u32, String),
    Alerts(String),
    Discussion(String),
    Interpret(String),
    Tasks,
    Moderation,
    Practice(u32),
}

impl Area {
    /// Links may prefill a form or select existing public data. They never
    /// supply permissions, private prompts, credentials or a submit action.
    pub fn direct(path: &str, search: &str, hash: &str) -> Option<Self> {
        let param = |key: &str| {
            url::form_urlencoded::parse(search.trim_start_matches('?').as_bytes())
                .find(|(name, _)| name == key)
                .map(|(_, v)| v.into_owned())
                .unwrap_or_default()
        };
        let id = |key: &str| {
            let id = param(key);
            if safe_id(&id) { id } else { String::new() }
        };
        Some(match path {
            "new" => Self::Create(Compose {
                practices: url::form_urlencoded::parse(search.trim_start_matches('?').as_bytes())
                    .filter(|(key, value)| key == "practice" && safe_id(value))
                    .take(12)
                    .map(|(_, v)| v.into_owned())
                    .collect(),
                evidence: url::form_urlencoded::parse(search.trim_start_matches('?').as_bytes())
                    .filter(|(key, value)| key == "evidence" && safe_id(value))
                    .take(32)
                    .map(|(_, value)| value.into_owned())
                    .collect(),
            }),
            "ask" if !param("item").is_empty() => {
                Self::PublicAnswer(id("item"), Some(id("question")).filter(|s| !s.is_empty()))
            }
            "ask" => Self::PublicQuestion(param("q").chars().take(500).collect()),
            "settings" if hash == "#experience-mode" => Self::Privacy,
            "settings" if hash == "#mcp-tokens" => Self::Keys,
            "settings" => Self::Models,
            "connect" => Self::Keys,
            "proposals" => Self::Proposals(id("id")),
            "agent" => Self::Ask,
            _ => return None,
        })
    }
}

pub struct Snapshot {
    pub state: V,
    pub data: V,
}

macro_rules! operations {
    ($($name:ident : $kind:ident $path:literal),+ $(,)?)=>{
        #[derive(Clone,Copy,Debug,PartialEq,Eq)]
        pub enum Operation{$($name),+}
        impl Operation{
            fn route(self)->(&'static str,&'static str){match self{$(Self::$name=>(stringify!($kind),$path)),+}}
        }
    };
}
operations! {
    AddConnection:POST "connections", Budget:POST "connections/personal-deepseek/budget",
    Disconnect:POST "connections/{id}/disconnect", AddToken:POST "tokens", RevokeToken:DELETE "tokens/{id}",
    Logout:POST "logout", ReviewProposal:POST "proposals/{id}/review", Mode:POST "experiences/mode", Ask:POST "ask",
    Create:POST "items", Comment:POST "items/{id}/comments", Review:POST "items/{id}/review",
    Like:POST "marks", Report:POST "reports", Feedback:POST "outcomes",
    AddQuestion:POST "items/{id}/questions", FollowQuestion:POST "questions/{id}/follow", QuestionStatus:POST "questions/{id}/status", ReviewClaim:POST "claims/{id}/review",
    PublicAnswer:POST "public-answers", WithdrawAnswer:POST "public-answers/{id}/withdraw",
    AddNote:POST "experiences", EditNote:POST "experiences/{id}/edit", RemoveNote:DELETE "experiences/{id}",
    Practice:POST "practices",WithdrawPractice:POST "practices/{id}/withdraw",
    Try:POST "attempts", Record:POST "attempts/{id}/record", Track:POST "attempts/{id}/tracking",RemoveAttempt:DELETE "attempts/{id}",
    AddProject:POST "projects", AddSource:POST "projects/{id}/sources", RemoveProject:DELETE "projects/{id}",
    RemoveSource:DELETE "project-sources/{id}",Preview:POST "rules/preview", CreateRule:POST "rules",
    Pause:POST "rules/{id}/pause",Retry:POST "automation-jobs/{id}/retry", ReviewDraft:POST "drafts/{id}/review",
    RemoveRule:DELETE "rules/{id}",RemoveDraft:DELETE "drafts/{id}",
    Claim:POST "tasks/{id}/claim",Release:POST "tasks/{id}/release",SubmitTask:POST "tasks/{id}/submit",
    ReviewTask:POST "tasks/{id}/review", Moderate:POST "admin",Split:POST "concepts/{id}/split",CorrectClaim:POST "claims/{id}/corrections",
}

#[derive(Clone)]
pub struct Change {
    pub op: Operation,
    pub target: String,
    pub input: V,
}
fn checked(id: &str) -> Result<&str, Decision> {
    if safe_id(id) {
        Ok(id)
    } else {
        Err(Decision::Rejected)
    }
}
impl Endpoint {
    async fn form_read(&self, owner: &str, path: &str, body: Option<V>) -> Result<V, Decision> {
        let url = self
            .absolute(&format!("/api/v1/{path}"))
            .ok_or(Decision::Rejected)?;
        let request = if let Some(data) = body {
            self.http.post(url).json(&data)
        } else {
            self.http.get(url)
        };
        decode(send(request, Some(owner), false).await?).await
    }
    async fn form_state(&self, owner: &str) -> Result<V, Decision> {
        let v = self.form_read(owner, "state", None).await?;
        self.check_instance(v["instanceId"].as_str().unwrap_or_default())?;
        if v["user"]["banned"] != false {
            return Err(Decision::SignedOut);
        }
        if owner.is_empty() || v["user"]["id"] != owner {
            return Err(Decision::Changed);
        }
        Ok(v)
    }
    pub async fn workspace(&self, owner: &str, area: &Area) -> Result<Snapshot, Decision> {
        let state = self.form_state(owner).await?;
        if matches!(area, Area::Moderation) && state["user"]["role"] != "admin" {
            return Err(Decision::SignedOut);
        }
        let mut payload = None;
        let path = match area {
            Area::Automation => "automations".into(),
            Area::Proposals(_) | Area::EditProposal(..) => "proposals".into(),
            Area::Create(_) => {
                payload = Some(json!({}));
                "practices/search".into()
            }
            Area::Practice(offset) => {
                payload = Some(json!({"author":owner,"offset":offset}));
                "practices/search".into()
            }
            Area::Attempts(q, off) => {
                payload = Some(json!({"query":q,"offset":off}));
                "attempts/search".into()
            }
            Area::Experiences(q, off, space) => {
                let mut query = json!({"query":q,"offset":off});
                if !space.is_empty() {
                    query["space"] = json!(space);
                }
                payload = Some(query);
                "experiences/search".into()
            }
            Area::Alerts(after) if !after.is_empty() => {
                format!("attempts/alerts?after={}", checked(after)?)
            }
            Area::Alerts(_) => "attempts/alerts".into(),
            Area::Interpret(id) => format!("graph?center={}", checked(id)?),
            Area::Discussion(id) | Area::PublicAnswer(id, _) => format!("items/{}", checked(id)?),
            Area::Moderation => "admin".into(),
            _ => {
                return Ok(Snapshot {
                    state,
                    data: V::Null,
                });
            }
        };
        let mut data = self.form_read(owner, &path, payload).await?;
        if let Area::Create(options) = area {
            for id in &options.practices {
                if data["practices"]
                    .as_array()
                    .is_some_and(|list| list.iter().any(|p| p["id"] == *id))
                {
                    continue;
                }
                let path = format!("practices/{}", checked(id)?);
                let selected = self.form_read(owner, &path, None).await?;
                if selected["practice"]["id"] == *id
                    && let Some(list) = data["practices"].as_array_mut()
                {
                    list.push(selected["practice"].clone());
                }
            }
        }
        self.session(Some(owner)).await?;
        Ok(Snapshot { state, data })
    }
    pub async fn more_practices(&self, owner: &str, offset: u32) -> Result<V, Decision> {
        self.form_state(owner).await?;
        let data = self
            .form_read(owner, "practices/search", Some(json!({"offset":offset})))
            .await?;
        self.session(Some(owner)).await?;
        Ok(data)
    }
    pub async fn apply_change(&self, owner: &str, c: &Change, key: &str) -> Result<V, Decision> {
        let state = self.form_state(owner).await?;
        let (method, route) = c.op.route();
        let path = if route.contains("{id}") {
            route.replace("{id}", checked(&c.target)?)
        } else {
            route.to_owned()
        };
        use Operation::*;
        if matches!(c.op, Moderate | ReviewTask | Split | ReviewClaim)
            && state["user"]["role"] != "admin"
        {
            return Err(Decision::SignedOut);
        }
        if matches!(c.op, Ask | Preview | CreateRule)
            && !state["connections"].as_array().is_some_and(|list| {
                list.iter().any(|a| {
                    a["id"] == c.input["connectionId"]
                        && a["ready"] == true
                        && a["models"]
                            .as_array()
                            .is_some_and(|m| m.contains(&c.input["model"]))
                        && (c.op != Ask || a["settingsVersion"] == c.input["settingsVersion"])
                })
            })
        {
            return Err(Decision::DraftStale);
        }
        let url = self
            .absolute(&format!("/api/v1/{path}"))
            .ok_or(Decision::Rejected)?;
        let request = if method == "DELETE" {
            self.http.delete(url)
        } else {
            self.http.post(url).json(&c.input)
        };
        let owner_header = (!matches!(c.op, Logout)).then_some(owner);
        let response = send(request.header("Idempotency-Key", key), owner_header, true).await?;
        let data: V = response.json().await.map_err(|_| Decision::Unknown)?;
        if !matches!(c.op, Logout) {
            self.session(Some(owner)).await.map_err(|e| {
                if matches!(e, Decision::Changed | Decision::SignedOut) {
                    e
                } else {
                    Decision::Unknown
                }
            })?;
        }
        if c.op == ReviewProposal {
            let revision = c.input["revision"].as_u64().ok_or(Decision::DraftUnknown)?;
            let expected = match c.input["action"].as_str() {
                Some("edit") => ("pending", revision.checked_add(1)),
                Some("approve") => ("approved", Some(revision)),
                Some("ignore") => ("ignored", Some(revision)),
                _ => return Err(Decision::DraftUnknown),
            };
            if data["ok"] != true
                || data["status"] != expected.0
                || data["revision"].as_u64() != expected.1
            {
                return Err(Decision::DraftUnknown);
            }
        }
        Ok(data)
    }
}
