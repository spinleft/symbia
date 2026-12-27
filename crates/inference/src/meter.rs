use super::*;
use rust_decimal::Decimal;
use std::{env, time::Duration};
use url::Url;
pub(super) static MODEL: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../model.json")).unwrap());
const MAX: i64 = 9_007_199_254_740_991;

#[derive(Clone)]
enum Gateway {
    Disabled,
    Demo,
    Remote {
        endpoint: String,
        model: String,
        key: String,
    },
}

#[derive(Clone, Copy, PartialEq, Eq)]
enum LocalUse {
    Search,
    Posts,
    Discussion,
}

// None removes one spending ceiling. It does not turn off reservations,
// usage accounting, unit checks or the independent rate / concurrency gates.
type Cap = Option<Decimal>;

#[derive(Debug, PartialEq, Eq)]
enum Denial {
    Disabled,
    Budget,
    Rate,
}

enum Dispatch {
    Reserved(String),
    Denied(Denial),
}

pub const ANSWERS_DISABLED: &str = "Public answers disabled";
pub const ANSWERS_LIMITED: &str = "Too many public answers. Wait a minute.";
pub const ANSWERS_EXHAUSTED: &str = "Public answer budget exhausted";

#[derive(Clone)]
pub struct Budget {
    gateway: Gateway,
    local: Option<LocalUse>,
    unit: String,
    limit: Cap,
    answers: Cap,
    reservation: Decimal,
    daily: Cap,
    per_author: Cap,
    quotas: std::collections::BTreeMap<&'static str, Cap>,
}
fn setting(k: &str) -> String {
    env::var(k).unwrap_or_default().trim().to_owned()
}
fn valid_endpoint(endpoint: &str) -> bool {
    Url::parse(endpoint).is_ok_and(|url| {
        url.scheme() == "https"
            && url.as_str() == endpoint
            && endpoint.len() <= 512
            && url.query().is_none()
            && url.fragment().is_none()
            && url.username().is_empty()
            && url.password().is_none()
            && url.domain().is_some_and(|domain| {
                domain.contains('.')
                    && ![".local", ".localhost", ".internal", "."]
                        .iter()
                        .any(|suffix| domain.ends_with(suffix))
            })
    })
}
impl Budget {
    pub fn load(demo: bool) -> Result<Self> {
        Self::from_settings(demo, setting)
    }
    /// Opt-in local development gateway. Never route background jobs here.
    pub fn load_local_search() -> Result<Self> {
        let mut budget = Self::load(false)?;
        budget.local = Some(LocalUse::Search);
        Ok(budget)
    }
    /// A distinct permission for the public post queue, with the same ledger.
    pub fn local_post_analysis(&self) -> Result<Self> {
        check(
            self.local == Some(LocalUse::Search) && self.ready(),
            500,
            "Local search gateway required",
        )?;
        let mut analysis = self.clone();
        analysis.local = Some(LocalUse::Posts);
        // Cover the bounded request plus reasoning and structured output.
        if analysis.unit == "tokens" {
            analysis.reservation = analysis.reservation.max(Decimal::from(22_528));
        }
        Ok(analysis)
    }
    pub(super) fn local_posts(&self) -> bool {
        self.local == Some(LocalUse::Posts)
    }
    /// Routing public comments to a development model requires its own opt-in.
    pub fn local_discussion_analysis(&self) -> Result<Self> {
        check(
            self.local == Some(LocalUse::Search) && self.ready(),
            500,
            "Local search gateway required",
        )?;
        let mut analysis = self.clone();
        analysis.local = Some(LocalUse::Discussion);
        Ok(analysis)
    }
    pub fn discussion_enabled(&self) -> bool {
        !self.demo()
            && self.ready()
            && matches!(self.local, None | Some(LocalUse::Discussion))
            && self.quotas["discussion"].is_none_or(|v| v >= self.reserve())
    }
    #[cfg(test)]
    pub(super) fn test_post_gateway(port: u16) -> Self {
        Self::test_local_gateway(port, "post-test")
            .local_post_analysis()
            .unwrap()
    }
    #[cfg(test)]
    pub(super) fn test_discussion_gateway(port: u16) -> Self {
        Self::test_local_gateway(port, "discussion-test")
            .local_discussion_analysis()
            .unwrap()
    }
    #[cfg(test)]
    fn test_local_gateway(port: u16, model: &str) -> Self {
        let mut b = Self::from_settings(false, |field| match field {
            "PUBLIC_BUDGET_TOKENS" => "1000000".into(),
            _ => String::new(),
        })
        .unwrap();
        b.gateway = Gateway::Remote {
            endpoint: format!("http://127.0.0.1:{port}/v1/chat/completions"),
            key: "test-only".into(),
            model: model.into(),
        };
        b.local = Some(LocalUse::Search);
        b
    }
    pub(super) fn from_settings(demo: bool, setting: impl Fn(&str) -> String) -> Result<Self> {
        let mut unit = setting("PUBLIC_BUDGET_UNIT").to_lowercase();
        if unit.is_empty() {
            unit = "tokens".into();
        }
        check(
            matches!(unit.as_str(), "tokens" | "usd"),
            500,
            "Invalid public budget unit",
        )?;
        let tokens = unit == "tokens";
        let amount = |prefix: &str, default: Cap| -> Result<Cap> {
            let v = setting(&format!("{}_{}", prefix, unit.to_uppercase()));
            let v = v.trim();
            if v.is_empty() {
                return Ok(default);
            }
            if v.eq_ignore_ascii_case("unlimited") {
                return Ok(None);
            }
            let n = v
                .parse::<Decimal>()
                .map_err(|_| Problem::new(500, "Invalid budget"))?;
            check(
                n >= Decimal::ZERO
                    && (!tokens
                        || (v.bytes().all(|x| x.is_ascii_digit()) && n <= Decimal::from(MAX))),
                500,
                "Invalid budget",
            )?;
            Ok(Some(n))
        };
        let default = if demo {
            Decimal::from(16384)
        } else {
            Decimal::ZERO
        };
        let limit = amount("PUBLIC_BUDGET", Some(default))?;
        // Spending on answers always requires a separate opt-in in production.
        let answers = amount("PUBLIC_ANSWER_BUDGET", Some(default))?;
        let gateway = if demo {
            Gateway::Demo
        } else {
            let root = setting("PUBLIC_LLM_BASE_URL");
            let model = setting("PUBLIC_LLM_MODEL");
            let key = setting("PUBLIC_LLM_API_KEY");
            if root.is_empty() && model.is_empty() && key.is_empty() {
                Gateway::Disabled
            } else {
                let root = root.trim_end_matches('/');
                let prefix = if root.ends_with("/v1") { "" } else { "/v1" };
                let endpoint = format!("{root}{prefix}/chat/completions");
                check(
                    !root.ends_with("/chat/completions")
                        && valid_endpoint(&endpoint)
                        && !model.is_empty()
                        && model.len() <= 100
                        && model.chars().all(|c| !c.is_control())
                        && !key.is_empty()
                        && key.len() <= 4096
                        && key.bytes().all(|c| c.is_ascii_graphic()),
                    500,
                    "Configure PUBLIC_LLM_BASE_URL, PUBLIC_LLM_MODEL and PUBLIC_LLM_API_KEY together",
                )?;
                Gateway::Remote {
                    endpoint,
                    model,
                    key,
                }
            }
        };
        let minimum = if tokens {
            Decimal::from(16384)
        } else {
            Decimal::new(1, 2)
        };
        let reservation = amount("PUBLIC_RESERVATION", Some(minimum))?
            .ok_or_else(|| Problem::new(500, "Invalid reservation"))?;
        check(
            reservation >= minimum
                && (tokens || (reservation.scale() <= 8 && reservation < Decimal::from(1_000_000))),
            500,
            "Invalid reservation",
        )?;
        let daily = amount("PUBLIC_DAILY_BUDGET", limit)?;
        let per_author = amount(
            "PUBLIC_AUTHOR_DAILY_BUDGET",
            daily.map(|day| (day / Decimal::from(4)).max(reservation)),
        )?;
        let mut quotas = std::collections::BTreeMap::new();
        for (stage, share) in [
            ("extract", 40),
            ("first", 35),
            ("reassess", 15),
            ("extra", 5),
            ("backfill", 5),
            ("discussion", 5),
        ] {
            // If the shared pool is finite, an uncapped answer workload
            // can consume all of it. Preserve the one-reservation floor.
            let cap = limit.map(|total| {
                let left = (total - answers.unwrap_or(total)).max(Decimal::ZERO);
                (left * Decimal::new(share, 2)).max(reservation)
            });
            quotas.insert(
                stage,
                amount(&format!("PUBLIC_{}_BUDGET", stage.to_uppercase()), cap)?,
            );
        }
        Ok(Self {
            gateway,
            local: None,
            reservation,
            daily,
            per_author,
            quotas,
            unit,
            limit,
            answers,
        })
    }
    pub(super) fn demo(&self) -> bool {
        matches!(self.gateway, Gateway::Demo)
    }
    pub fn ready(&self) -> bool {
        self.demo()
            || (matches!(self.gateway, Gateway::Remote { .. })
                && [self.limit, self.daily, self.per_author]
                    .into_iter()
                    .all(|cap| cap.is_none_or(|v| v >= self.reservation)))
    }
    pub(super) fn identity(&self) -> String {
        match &self.gateway {
            Gateway::Demo => "demo".into(),
            Gateway::Disabled => "disabled".into(),
            Gateway::Remote {
                endpoint, model, ..
            } => digest(&json!([endpoint, model])),
        }
    }
    fn reserve(&self) -> Decimal {
        if self.demo() {
            Decimal::ZERO
        } else {
            self.reservation
        }
    }

    pub async fn info(&self, pool: &PgPool) -> Result<V> {
        let (total, answers): (Decimal, Decimal) = sqlx::query_as(
            "SELECT coalesce(max(charged+outstanding) FILTER (WHERE scope='all'),0),
                    coalesce(max(charged+outstanding) FILTER (WHERE scope='answer'),0)
               FROM budget_counters WHERE bucket=date_trunc('month',now(),'UTC')
               AND unit=$1 AND scope IN ('all','answer')",
        )
        .bind(&self.unit)
        .fetch_one(pool)
        .await?;
        let backlog:V=sqlx::query_scalar("SELECT coalesce(jsonb_object_agg(stage,stats),'{}'::jsonb)
            FROM (SELECT stage,jsonb_build_object('waiting',count(*),'oldestSeconds',
            extract(epoch FROM now()-min(first_at))) stats FROM graph_jobs WHERE status='pending' GROUP BY stage) x")
            .fetch_one(pool).await?;
        let number = |v: Decimal| v.to_string().parse::<V>().unwrap_or(V::Null);
        let cap = |limit: Cap| limit.map(number).unwrap_or_else(|| json!("unlimited"));
        let stages: serde_json::Map<String, V> = self
            .quotas
            .iter()
            .map(|(key, value)| ((*key).to_owned(), cap(*value)))
            .collect();
        Ok(
            json!({"budgetUnit":self.unit,"reservation":number(self.reserve()),
            "budget":cap(self.limit),"answerBudget":cap(self.answers),"stageBudgets":stages,
            "spent":number(total),"answerSpent":number(answers),"backlog":backlog,
            "dailyBudget":cap(self.daily),"authorDailyBudget":cap(self.per_author)}),
        )
    }
    fn answer_denial(&self) -> Option<Denial> {
        if self.demo() {
            return None;
        }
        let caps = [self.limit, self.answers, self.daily, self.per_author];
        if matches!(self.gateway, Gateway::Disabled) || caps.contains(&Some(Decimal::ZERO)) {
            return Some(Denial::Disabled);
        }
        caps.into_iter()
            .flatten()
            .any(|v| v < self.reservation)
            .then_some(Denial::Budget)
    }
    pub async fn answer_status(&self, db: &mut Db, actor: &str) -> Result<&'static str> {
        if self.demo() {
            return Ok("ready");
        }
        let denial = if let Some(reason) = self.answer_denial() {
            Some(reason)
        } else {
            let (now, available) = official::answer_window(db, actor, None).await?;
            if available {
                self.check_limits(db, now, "answer", self.answers, actor)
                    .await?
            } else {
                Some(Denial::Rate)
            }
        };
        Ok(match denial {
            None => "ready",
            Some(Denial::Disabled) => "disabled",
            Some(Denial::Budget) => "budget",
            Some(Denial::Rate) => "rate",
        })
    }
    pub async fn allowed(&self, db: &mut Db, answer: bool) -> Result<bool> {
        if answer {
            return Ok(self.answer_status(db, "").await? == "ready");
        }
        if !self.ready() || self.demo() {
            return Ok(self.demo());
        }
        let now = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&mut *db)
            .await?;
        Ok(self
            .check_limits(db, now, "extract", self.quotas["extract"], "")
            .await?
            .is_none())
    }
    async fn check_limits(
        &self,
        db: &mut Db,
        now: chrono::DateTime<chrono::Utc>,
        stage: &str,
        quota: Cap,
        actor: &str,
    ) -> Result<Option<Denial>> {
        let (funded,capacity):(bool,bool)=sqlx::query_as(
            "WITH limits AS (SELECT * FROM (VALUES
                ('month','all',$3::numeric),('month',$4,$5::numeric),
                ('day','daily',$6::numeric),('day','author:'||$7,$8::numeric)) v(period,scope,cap))
            SELECT NOT EXISTS (SELECT 1 FROM limits l LEFT JOIN budget_counters c
                   ON c.bucket=date_trunc(l.period,$1::timestamptz,'UTC') AND c.scope=l.scope
                   WHERE (l.cap IS NOT NULL AND coalesce(c.charged+c.outstanding,0)+$9>l.cap)
                     OR (c.unit<>$2 AND c.charged+c.outstanding>0)),
              NOT EXISTS (SELECT 1 FROM budget_counters
                WHERE bucket=date_trunc('minute',$1::timestamptz,'UTC') AND scope='minute' AND requests>=30)
              AND (SELECT count(*) FROM usage_ledger WHERE payer='official' AND run_status='running')<4")
            .bind(now).bind(&self.unit).bind(self.limit).bind(stage).bind(quota)
            .bind(self.daily).bind(actor).bind(self.per_author).bind(self.reserve()).fetch_one(&mut *db).await?;

        Ok(if !funded {
            Some(Denial::Budget)
        } else if !capacity {
            Some(Denial::Rate)
        } else {
            None
        })
    }
    // All dispatchers use the same lock. Counters and ledger rows are updated
    // together by a trigger, including a later correction of unknown usage.
    pub(super) async fn claim(
        &self,
        db: &mut Db,
        event: &str,
        stage: &str,
        actor: &str,
    ) -> Result<Option<String>> {
        Ok(match self.dispatch(db, event, stage, actor).await? {
            Dispatch::Reserved(debit) => Some(debit),
            Dispatch::Denied(_) => None,
        })
    }
    pub(super) async fn claim_answer(
        &self,
        db: &mut Db,
        event: &str,
        actor: &str,
    ) -> Result<String> {
        match self.dispatch(db, event, "answer", actor).await? {
            Dispatch::Reserved(debit) => Ok(debit),
            Dispatch::Denied(Denial::Disabled) => Err(Problem::new(503, ANSWERS_DISABLED)),
            Dispatch::Denied(Denial::Budget) => Err(Problem::new(429, ANSWERS_EXHAUSTED)),
            Dispatch::Denied(Denial::Rate) => Err(Problem::new(429, ANSWERS_LIMITED)),
        }
    }
    async fn dispatch(
        &self,
        db: &mut Db,
        event: &str,
        stage: &str,
        actor: &str,
    ) -> Result<Dispatch> {
        let answer = stage == "answer";
        if answer && let Some(reason) = self.answer_denial() {
            return Ok(Dispatch::Denied(reason));
        }
        if !self.ready()
            || (stage == "discussion" && !self.discussion_enabled())
            || (self.local == Some(LocalUse::Discussion) && stage != "discussion")
        {
            return Ok(Dispatch::Denied(Denial::Disabled));
        }
        let quota = if answer {
            self.answers
        } else {
            *self.quotas.get(stage).ok_or_else(Problem::unavailable)?
        };
        run!(
            db,
            "SELECT pg_advisory_xact_lock(hashtext('symbia.official_budget'),hashtext(current_schema()))"
        );
        let now: chrono::DateTime<chrono::Utc> = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&mut *db)
            .await?;
        if !self.demo()
            && let Some(reason) = self.check_limits(db, now, stage, quota, actor).await?
        {
            if !answer {
                let author_full: bool = sqlx::query_scalar(
                    "SELECT EXISTS (SELECT 1 FROM budget_counters
                        WHERE bucket=date_trunc('day',now(),'UTC') AND scope='author:'||$1
                        AND $3::numeric IS NOT NULL AND charged+outstanding+$2>$3)",
                )
                .bind(actor)
                .bind(self.reserve())
                .bind(self.per_author)
                .fetch_one(&mut *db)
                .await?;
                let (scope, target) = if author_full {
                    ("blocked-author", actor)
                } else {
                    ("blocked-stage", stage)
                };
                run!(db,"INSERT INTO graph_turns(scope,target,served) VALUES($1,$2,now()+interval '1 minute')
                        ON CONFLICT(scope,target) DO UPDATE SET served=excluded.served",scope,target);
            }
            return Ok(Dispatch::Denied(reason));
        }
        let (provider, model) = match &self.gateway {
            Gateway::Demo => ("demo", "demo"),
            Gateway::Remote { model, .. } => ("gateway", model.as_str()),
            Gateway::Disabled => return Ok(Dispatch::Denied(Denial::Disabled)),
        };
        let debit = id();
        let usd = (self.unit == "usd").then_some(self.reserve());
        let tokens = (self.unit == "tokens").then(|| i64::try_from(self.reserve()).unwrap());
        run!(db,"INSERT INTO usage_ledger(id,event,purpose,unit,amount,reserved,token_amount,token_reserved,
            provider,model,run_status,workload,actor,created_at)
            VALUES($1,$2,$3,$4,$5,$5,$6,$6,$7,$8,'running',$9,$10,$11)",
            &debit,event,if answer{"answer"}else{"maintenance"},&self.unit,usd,tokens,
            provider,model,stage,actor,now);
        Ok(Dispatch::Reserved(debit))
    }
    pub(super) fn unknown(&self, call: &Completion) -> bool {
        if self.unit == "tokens" {
            call.total.is_none()
        } else {
            call.cost.is_none()
        }
    }
    pub async fn call(&self, purpose: &str, input: &V, demo: impl FnOnce() -> V) -> Completion {
        let kind = match purpose {
            "review" if self.local_posts() => "review",
            "discussion" if self.discussion_enabled() => "discussion",
            "answer" | "search" => purpose,
            "first" | "extra" => "link",
            "extract" | "reassess" | "backfill" => "extract",
            _ => return Completion::unsent(),
        };
        let permitted = match self.local {
            Some(LocalUse::Search) => kind == "search",
            Some(LocalUse::Posts) => matches!(kind, "extract" | "link" | "review"),
            Some(LocalUse::Discussion) => kind == "discussion",
            None => true,
        };
        if !permitted || !self.ready() || !fits(kind, input) {
            return Completion::unsent();
        }
        match &self.gateway {
            Gateway::Demo => Completion::demo(demo()),
            Gateway::Remote {
                endpoint,
                model,
                key,
            } => {
                let body = payload(model, input, kind, self.local.is_some());
                if (self.local_posts() || kind == "discussion") && body.to_string().len() > 13000 {
                    return Completion::unsent();
                }
                send(endpoint, key, body).await
            }
            Gateway::Disabled => Completion::unsent(),
        }
    }
}
#[derive(Default)]
pub struct Completion {
    pub result: Option<V>,
    pub cost: Option<Decimal>,
    pub total: Option<i64>,
    pub prompt: Option<i64>,
    pub completion: Option<i64>,
    pub failure: Option<&'static str>,
}
impl Completion {
    pub fn demo(value: V) -> Self {
        Self {
            result: Some(value),
            cost: Some(Decimal::ZERO),
            total: Some(0),
            ..Self::default()
        }
    }
    fn unsent() -> Self {
        Self {
            failure: Some("unsent"),
            cost: Some(Decimal::ZERO),
            total: Some(0),
            ..Self::default()
        }
    }
    fn from_provider(body: &V, success: bool) -> Self {
        let usage = &body["usage"];
        let read = |k: &str| usage[k].as_i64().filter(|x| (0..=MAX).contains(x));
        let (p, c, t) = (
            read("prompt_tokens"),
            read("completion_tokens"),
            read("total_tokens"),
        );
        let valid = ["prompt_tokens", "completion_tokens", "total_tokens"]
            .iter()
            .all(|k| usage.get(k).is_none() || read(k).is_some());
        let (total, prompt, completion) = match (p, c, t) {
            (Some(a), Some(b), n) if valid && a + b <= MAX && n.is_none_or(|x| x == a + b) => {
                (Some(a + b), p, c)
            }
            (None, _, Some(n)) | (_, None, Some(n)) if valid && p.or(c).unwrap_or(0) <= n => {
                (Some(n), None, None)
            }
            _ => (None, None, None),
        };
        let cost = usage["cost"]
            .as_number()
            .and_then(|n| n.to_string().parse::<Decimal>().ok())
            .filter(|x| *x >= Decimal::ZERO && *x < Decimal::from(1_000_000));
        let choice = &body["choices"][0];
        let result = if success
            && (choice["finish_reason"].is_null() || choice["finish_reason"] == "stop")
        {
            choice["message"]["content"]
                .as_str()
                .and_then(|x| serde_json::from_str::<V>(x).ok())
                .filter(|v| v.is_object())
        } else {
            None
        };
        let failure = if !success {
            Some("http")
        } else if result.is_none() {
            Some("invalid_response")
        } else {
            None
        };
        Self {
            cost,
            total,
            prompt,
            completion,
            result,
            failure,
        }
    }
}
fn messages(kind: &str, input: &V) -> V {
    let content = if kind == "discussion" {
        discussion::prompt(input).to_string()
    } else {
        input.to_string()
    };
    json!([{"role":"system","content":MODEL["prompts"][kind]},{"role":"user","content":content}])
}
fn schema(kind: &str) -> &'static V {
    &MODEL[match kind {
        "search" => "answer",
        "review" => "extract",
        _ => kind,
    }]
}
pub(super) fn fits(kind: &str, input: &V) -> bool {
    json!([messages(kind, input), schema(kind)])
        .to_string()
        .len()
        <= 13000
}
pub(super) fn fits_post(kind: &str, input: &V) -> bool {
    fits(kind, input) && payload("", input, kind, true).to_string().len() <= 12400
}
pub(super) fn fits_discussion(input: &V) -> bool {
    // Both gateways receive exactly the comment excerpts checked at publication.
    // Leave room for a model identifier (at most 100 escaped characters).
    [false, true]
        .iter()
        .all(|local| payload("", input, "discussion", *local).to_string().len() <= 12400)
}
fn payload(model: &str, input: &V, kind: &str, local: bool) -> V {
    let mut body =
        json!({"model":model,"messages":messages(kind,input),"temperature":0.2,"max_tokens":3072});
    if local {
        // Match the personal gateway's JSON mode. Citation and usage validation
        // still run on the server even when strict structured output is absent.
        if kind == "search" && zh(s(input, "question")) {
            // Keep internal status codes out of Chinese prose. Only translate
            // the status field, never a quotation or the text being verified.
            let mut localized = input.clone();
            if let Some(sources) = localized["sources"].as_array_mut() {
                for source in sources {
                    match s(source, "status") {
                        "disputed" => {
                            source["status"] = json!("有争议或反例，请说明适用条件与不确定之处")
                        }
                        "current" => source["status"] = json!("当前版本"),
                        _ => {}
                    }
                }
            }
            body["messages"][1]["content"] = json!(localized.to_string());
        }
        let mut spec = schema(kind).clone();
        let instructions = match kind {
            "review" | "extract" => {
                // Vocabulary is selected from the whole passage, even if no
                // finding qualifies. Only the review can publish a definition.
                let item = &mut spec["properties"]["points"]["items"];
                let terms = item["properties"]
                    .as_object_mut()
                    .unwrap()
                    .remove("concepts")
                    .unwrap();
                let required = item["required"].as_array_mut().unwrap();
                required.retain(|key| key != "concepts");
                if kind == "review" {
                    required.push(json!("facets"));
                    required.push(json!("verdict"));
                    item["properties"]["facets"] =
                        json!({"type":"array","items":{"type":"string"}});
                    item["properties"]["verdict"] =
                        json!({"type":"string","enum":["supported","insufficient"]});
                }
                spec["properties"]["terms"] = terms;
                spec["properties"]["summary"] = json!({"type":"string"});
                if kind == "review" {
                    spec["properties"]["unsupported"] = json!({"type":"string"});
                    spec["required"] = json!(["unsupported", "summary", "terms", "points"]);
                    "Return only the corrected version. Start with unsupported, then summary, terms and points."
                } else {
                    spec["required"] = json!(["summary", "terms", "points"]);
                    "Summarize the passage briefly. For terms choose up to four worthwhile specialist terms anywhere in text, independently of the points, even if points is empty."
                }
            }
            "link" => {
                "用一句简短自然的话说清双方可以对照的具体做法或结果，直接点出对象，不用源1、来源2、前者、后者。若关联成立，leftQuote 与 rightQuote 分别逐字复制对应 excerpt 中连续原话，reason、conditions、uncertainty 均须填写。相同的决策下采用不同做法可选 related，无需证明相互矛盾。证据不足则返回 none。Use left=1 and right=2 even for none."
            }
            "discussion" => {
                "Use only the supplied comment excerpts. Never invent an index or quote."
            }
            _ => {
                "Use at most two concise blocks in natural language. Explain limits in the user's language without metadata labels or raw status codes. Keep quotes short and contiguous."
            }
        };
        body["messages"][0]["content"] = json!(format!(
            "{}\n{instructions} Return only a JSON object matching this JSON Schema: {spec}",
            s(&MODEL["prompts"], kind)
        ));
        body["response_format"] = json!({"type":"json_object"});
        let reasoning = matches!(kind, "extract" | "review" | "link");
        if reasoning {
            body["reasoning_effort"] = json!("xhigh");
            body["max_tokens"] = json!(8192);
        }
        body["thinking"] = json!({"type":if reasoning { "enabled" } else { "disabled" }});
        body["chat_template_kwargs"] = json!({"enable_thinking":reasoning});
    } else {
        body["response_format"] = json!({"type":"json_schema","json_schema":{"name":format!("community_{kind}"),"strict":true,"schema":schema(kind)}});
    }
    body
}
async fn send(endpoint: &str, key: &str, payload: V) -> Completion {
    let Ok(client) = reqwest::Client::builder()
        .redirect(reqwest::redirect::Policy::none())
        .timeout(Duration::from_secs(
            if payload["reasoning_effort"].is_string() {
                150
            } else {
                75
            },
        ))
        .build()
    else {
        return Completion::unsent();
    };
    let Ok(mut response) = client
        .post(endpoint)
        .bearer_auth(key)
        .json(&payload)
        .send()
        .await
    else {
        return Completion {
            failure: Some("network"),
            ..Default::default()
        };
    };
    let success = response.status().is_success();
    let mut body = vec![];
    loop {
        match response.chunk().await {
            Ok(Some(chunk)) if body.len() + chunk.len() <= 2_097_152 => {
                body.extend_from_slice(&chunk)
            }
            Ok(None) => break,
            _ => {
                return Completion {
                    failure: Some("invalid_response"),
                    ..Default::default()
                };
            }
        }
    }
    let mut completion =
        Completion::from_provider(&serde_json::from_slice(&body).unwrap_or_default(), success);
    if response.status() == reqwest::StatusCode::TOO_MANY_REQUESTS {
        completion.failure = Some("rate_limited");
    }
    completion
}
/// Commit known usage independently from applying model output. An interrupted
/// attempt may finish paying for its own call, never publish new content.
pub async fn settle(pool: &PgPool, debit: &str, usage: &Completion) -> Result<()> {
    sqlx::query("UPDATE usage_ledger SET
        amount=CASE WHEN unit='usd' THEN COALESCE($2::numeric,amount) END,
        token_amount=CASE WHEN unit='tokens' THEN COALESCE($3::bigint,token_amount) END,
        total_tokens=$3,prompt_tokens=$4,completion_tokens=$5,
        status=CASE WHEN (unit='tokens' AND $3 IS NOT NULL) OR (unit='usd' AND $2 IS NOT NULL) THEN 'charged' ELSE 'uncertain' END
        WHERE id=$1 AND (status='reserved' OR (status='uncertain' AND failure_code='interrupted' AND ((unit='tokens' AND $3 IS NOT NULL) OR (unit='usd' AND $2 IS NOT NULL))))")
        .bind(debit).bind(usage.cost).bind(usage.total).bind(usage.prompt).bind(usage.completion).execute(pool).await?;
    Ok(())
}
pub async fn finish(db: &mut Db, debit: &str, status: &str, code: Option<&str>) -> Result<()> {
    check(
        run!(
            db,
            "UPDATE usage_ledger SET run_status=$2,failure_code=$3,finished_at=clock_timestamp(),duration_ms=greatest(0,extract(epoch FROM clock_timestamp()-created_at)*1000)::int WHERE id=$1 AND run_status='running' AND ($2!='succeeded' OR created_at>=clock_timestamp()-interval '3 minutes')",
            debit,
            status,
            code
        ) > 0,
        409,
        "Execution expired",
    )
}
#[cfg(test)]
mod tests {
    use super::*;

    #[tokio::test]
    async fn discussion_needs_a_separate_gateway_and_maintenance_allowance() {
        let demo = Budget::from_settings(true, |_| String::new()).unwrap();
        let search = Budget::test_local_gateway(1, "test");
        let posts = search.local_post_analysis().unwrap();
        let comments = Budget::test_discussion_gateway(1);
        let mut production = search.clone();
        production.local = None;
        assert_eq!(production.quotas["discussion"], Some(Decimal::from(50_000)));
        assert!(production.discussion_enabled());
        assert!(comments.discussion_enabled());
        assert!(posts.local_discussion_analysis().is_err());
        assert!(comments.local_post_analysis().is_err());
        production.quotas.insert("discussion", Some(Decimal::ZERO));
        for gateway in [demo, search, posts, production] {
            assert!(!gateway.discussion_enabled());
            assert_eq!(
                gateway
                    .call("discussion", &json!({}), || unreachable!())
                    .await
                    .failure,
                Some("unsent")
            );
        }
        for kind in ["extract", "link", "review", "search", "answer"] {
            assert_eq!(
                comments
                    .call(kind, &json!({}), || unreachable!())
                    .await
                    .failure,
                Some("unsent")
            );
        }
    }

    #[test]
    fn discussion_uses_identical_excerpts_in_both_response_modes() {
        let input = discussion::input(
            "试验",
            &[
                json!({"id":"reply-id","body":"两次复查都失败了。","parent":"root-id"}),
                json!({"id":"root-id","body":"第一次成功。","parent":null}),
            ],
        );
        for local in [true, false] {
            let request = payload("test", &input, "discussion", local);
            let system = s(&request["messages"][0], "content");
            assert!(!system.contains("复查"));
            assert!(!request.to_string().contains("root-id"));
            assert!(!request.to_string().contains("reply-id"));
            let sent: V = serde_json::from_str(s(&request["messages"][1], "content")).unwrap();
            assert_eq!(sent, discussion::prompt(&input));
            assert_eq!(sent["comments"][0]["body"], input["comments"][0]["body"]);
            if local {
                assert_eq!(request["response_format"]["type"], "json_object");
                assert!(system.ends_with(&MODEL["discussion"].to_string()));
            } else {
                assert_eq!(
                    request["response_format"]["json_schema"]["schema"],
                    MODEL["discussion"]
                );
            }
        }
    }

    #[tokio::test]
    async fn local_search_preserves_schema_and_excludes_background_calls() {
        let input = json!({"question":"untrusted private test value"});
        let request = payload("test", &input, "search", true);
        assert_eq!(request["response_format"]["type"], "json_object");
        assert_eq!(request["thinking"]["type"], "disabled");
        assert_eq!(request["chat_template_kwargs"]["enable_thinking"], false);
        assert!(request.get("reasoning_effort").is_none());
        for stage in ["extract", "review", "link"] {
            let job = payload("test", &json!({}), stage, true);
            assert_eq!(job["reasoning_effort"], "xhigh");
            assert_eq!(job["max_tokens"], 8192);
            assert_eq!(job["thinking"]["type"], "enabled");
            assert_eq!(job["chat_template_kwargs"]["enable_thinking"], true);
            assert!(
                payload("test", &json!({}), stage, false)
                    .get("reasoning_effort")
                    .is_none()
            );
        }
        let system = s(&request["messages"][0], "content");
        assert!(system.ends_with(&MODEL["answer"].to_string()));
        assert!(!system.contains("untrusted private test value"));
        assert_eq!(request["messages"][1]["content"], input.to_string());
        let question = json!({"question":"如何整理笔记？","sources":[{"text":"保留 disputed 原文","status":"disputed"}]});
        let localized = payload("test", &question, "search", true);
        let sent: V = serde_json::from_str(s(&localized["messages"][1], "content")).unwrap();
        assert_eq!(sent["sources"][0]["text"], question["sources"][0]["text"]);
        assert!(s(&sent["sources"][0], "status").contains("争议"));
        let standard = payload("test", &input, "search", false);
        assert_eq!(standard["response_format"]["json_schema"]["strict"], true);
        assert!(standard.get("thinking").is_none());
        assert!(standard.get("chat_template_kwargs").is_none());
        let mut budget = Budget::from_settings(true, |_| String::new()).unwrap();
        budget.local = Some(LocalUse::Search);
        for kind in [
            "answer", "extract", "first", "reassess", "extra", "backfill",
        ] {
            assert_eq!(
                budget.call(kind, &input, || unreachable!()).await.failure,
                Some("unsent")
            );
        }
    }
    #[test]
    fn non_demo_defaults_and_explicit_reservations() {
        let offline = Budget::from_settings(false, |k| {
            assert!(k.starts_with("PUBLIC_"));
            String::new()
        })
        .unwrap();
        assert!(!offline.ready());
        assert_eq!(offline.limit, Some(Decimal::ZERO));
        assert_eq!(offline.answers, Some(Decimal::ZERO));
        assert_eq!(offline.unit, "tokens");
        let demo = Budget::from_settings(true, |k| {
            assert!(!k.starts_with("PUBLIC_LLM_"));
            String::new()
        })
        .unwrap();
        assert!(demo.ready() && demo.demo());
        let public = |key: &str| {
            match key {
                "PUBLIC_BUDGET_UNIT" => "tokens",
                "PUBLIC_LLM_BASE_URL" => "https://provider.example/v1/",
                "PUBLIC_LLM_MODEL" => "test-model",
                "PUBLIC_LLM_API_KEY" => "placeholder",
                "PUBLIC_BUDGET_TOKENS" => "1000000",
                "PUBLIC_ANSWER_BUDGET_TOKENS" => "200000",
                "PUBLIC_FIRST_BUDGET_TOKENS" => "  ",
                _ => "",
            }
            .to_owned()
        };
        let b = Budget::from_settings(false, public).unwrap();
        assert!(b.ready());
        assert!(
            matches!(&b.gateway,Gateway::Remote{endpoint,..} if endpoint=="https://provider.example/v1/chat/completions")
        );
        let no_budget = Budget::from_settings(false, |k| {
            if k.starts_with("PUBLIC_LLM_") {
                public(k)
            } else {
                String::new()
            }
        })
        .unwrap();
        assert!(!no_budget.ready());
        assert_eq!(b.quotas["first"], Some(Decimal::from(280000)));
        assert_eq!(b.daily, b.limit);
        assert_eq!(b.reserve(), Decimal::from(16384));
        for (key, value) in [
            ("PUBLIC_RESERVATION_TOKENS", "5"),
            ("PUBLIC_LLM_BASE_URL", "http://provider.example"),
            ("PUBLIC_BUDGET_TOKENS", "-1"),
            ("PUBLIC_LLM_MODEL", ""),
            ("PUBLIC_LLM_API_KEY", ""),
            ("PUBLIC_LLM_BASE_URL", ""),
            ("PUBLIC_LLM_API_KEY", "line\nbreak"),
        ] {
            assert!(
                Budget::from_settings(false, |k| if k == key { value.into() } else { public(k) })
                    .is_err()
            );
        }
    }
    #[test]
    fn unlimited_is_explicit_and_never_substitutes_for_a_gateway_or_reservation() {
        for unit in ["tokens", "usd"] {
            let settings = |field: &str| {
                match field {
                    "PUBLIC_BUDGET_UNIT" => unit,
                    "PUBLIC_LLM_BASE_URL" => "https://provider.example",
                    "PUBLIC_LLM_MODEL" => "test-model",
                    "PUBLIC_LLM_API_KEY" => "placeholder",
                    "PUBLIC_BUDGET_TOKENS" | "PUBLIC_BUDGET_USD" => " unlimited ",
                    "PUBLIC_ANSWER_BUDGET_TOKENS" | "PUBLIC_ANSWER_BUDGET_USD" => "UnLimited",
                    _ => "",
                }
                .to_owned()
            };
            let mut b = Budget::from_settings(false, settings).unwrap();
            assert!(b.ready() && b.discussion_enabled() && b.answer_denial().is_none());
            assert_eq!(
                (b.limit, b.answers, b.daily, b.per_author),
                (None, None, None, None)
            );
            assert!(b.quotas.values().all(Option::is_none));
            assert!(b.reserve() > Decimal::ZERO);
            b.local = Some(LocalUse::Search);
            let posts = b.local_post_analysis().unwrap();
            assert!(posts.ready() && posts.local_posts());
            if unit == "tokens" {
                assert_eq!(posts.reserve(), Decimal::from(22_528));
            }
            assert!(b.local_discussion_analysis().unwrap().discussion_enabled());
            let replace = |prefix: &str, value: &str| {
                Budget::from_settings(false, |field| {
                    if field.starts_with(prefix) {
                        value.into()
                    } else {
                        settings(field)
                    }
                })
            };
            assert!(replace("PUBLIC_RESERVATION_", "unlimited").is_err());
            let monthly = format!("PUBLIC_BUDGET_{}", unit.to_uppercase());
            assert!(replace(&monthly, "inf").is_err());
            assert_eq!(
                replace("PUBLIC_LLM_", "").unwrap().answer_denial(),
                Some(Denial::Disabled)
            );
            for field in [
                "PUBLIC_BUDGET_",
                "PUBLIC_ANSWER_BUDGET_",
                "PUBLIC_DAILY_BUDGET_",
                "PUBLIC_AUTHOR_DAILY_BUDGET_",
            ] {
                let key = format!("{field}{}", unit.to_uppercase());
                assert_eq!(
                    replace(&key, "0").unwrap().answer_denial(),
                    Some(Denial::Disabled)
                );
                if matches!(field, "PUBLIC_BUDGET_" | "PUBLIC_ANSWER_BUDGET_") {
                    assert_eq!(
                        replace(&key, "").unwrap().answer_denial(),
                        Some(Denial::Disabled)
                    );
                }
            }
            let daily = replace("PUBLIC_DAILY_BUDGET_", "100000").unwrap();
            assert_eq!(daily.per_author, Some(Decimal::from(25000)));
            let discussion = replace("PUBLIC_DISCUSSION_BUDGET_", "0").unwrap();
            assert!(discussion.ready() && !discussion.discussion_enabled());
            let finite = replace(&monthly, "100000").unwrap();
            assert_eq!(finite.quotas["extract"], Some(finite.reserve()));
            assert_eq!(finite.daily, finite.limit);
            assert!(finite.answers.is_none());
        }
    }
    #[test]
    fn known_cost_survives_invalid_output() {
        let c = Completion::from_provider(
            &json!({"usage":{"prompt_tokens":5,"completion_tokens":6,"total_tokens":11,"reasoning_tokens":3,"cost":0.001}}),
            false,
        );
        assert_eq!(
            (c.total, c.prompt, c.completion),
            (Some(11), Some(5), Some(6))
        );
        assert!(c.result.is_none());
        assert_eq!(c.cost, Some(Decimal::new(1, 3)));
        assert!(
            Completion::from_provider(
                &json!({"usage":{"prompt_tokens":5,"completion_tokens":6,"total_tokens":8}}),
                true
            )
            .total
            .is_none()
        );
        assert!(
            Completion::from_provider(
                &json!({"usage":{"total_tokens":9007199254740992_i64}}),
                false
            )
            .total
            .is_none()
        );
    }
}
