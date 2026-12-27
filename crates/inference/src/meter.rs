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
}

#[derive(Clone)]
pub struct Budget {
    gateway: Gateway,
    local: Option<LocalUse>,
    unit: String,
    limit: Decimal,
    answers: Decimal,
    reservation: Decimal,
    daily: Decimal,
    per_author: Decimal,
    quotas: std::collections::BTreeMap<&'static str, Decimal>,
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
    #[cfg(test)]
    pub(super) fn test_post_gateway(port: u16) -> Self {
        let mut b = Self::from_settings(false, |field| match field {
            "PUBLIC_BUDGET_TOKENS" => "1000000".into(),
            _ => String::new(),
        })
        .unwrap();
        b.gateway = Gateway::Remote {
            endpoint: format!("http://127.0.0.1:{port}/v1/chat/completions"),
            key: "test-only".into(),
            model: "post-test".into(),
        };
        b.local = Some(LocalUse::Search);
        b.local_post_analysis().unwrap()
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
        let amount = |prefix: &str, default: Decimal| -> Result<Decimal> {
            let v = setting(&format!("{}_{}", prefix, unit.to_uppercase()));
            let v = v.trim();
            if v.is_empty() {
                return Ok(default);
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
            Ok(n)
        };
        let default = if demo {
            Decimal::from(16384)
        } else {
            Decimal::ZERO
        };
        let limit = amount("PUBLIC_BUDGET", default)?;
        let answers = amount("PUBLIC_ANSWER_BUDGET", default)?;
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
        let reservation = amount("PUBLIC_RESERVATION", minimum)?;
        check(
            reservation >= minimum
                && (tokens || (reservation.scale() <= 8 && reservation < Decimal::from(1_000_000))),
            500,
            "Invalid reservation",
        )?;
        let daily = amount("PUBLIC_DAILY_BUDGET", limit)?;
        let per_author = amount(
            "PUBLIC_AUTHOR_DAILY_BUDGET",
            (daily / Decimal::from(4)).max(reservation),
        )?;
        let mut quotas = std::collections::BTreeMap::new();
        for (stage, share) in [
            ("extract", 40),
            ("first", 35),
            ("reassess", 15),
            ("extra", 5),
            ("backfill", 5),
        ] {
            let cap = (limit - answers).max(Decimal::ZERO) * Decimal::new(share, 2);
            quotas.insert(
                stage,
                amount(
                    &format!("PUBLIC_{}_BUDGET", stage.to_uppercase()),
                    cap.max(reservation),
                )?,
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
                && self.limit >= self.reservation
                && self.daily >= self.reservation
                && self.per_author >= self.reservation)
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
        Ok(
            json!({"budgetUnit":self.unit,"reservation":number(self.reserve()),
            "budget":number(self.limit),"answerBudget":number(self.answers),
            "spent":number(total),"answerSpent":number(answers),"backlog":backlog,
            "dailyBudget":number(self.daily),"authorDailyBudget":number(self.per_author)}),
        )
    }
    pub async fn allowed(&self, db: &mut Db, answer: bool) -> Result<bool> {
        if !self.ready() || self.demo() {
            return Ok(self.demo());
        }
        let now = sqlx::query_scalar("SELECT clock_timestamp()")
            .fetch_one(&mut *db)
            .await?;
        let (stage, quota) = if answer {
            ("answer", self.answers)
        } else {
            ("extract", self.quotas["extract"])
        };
        self.check_limits(db, now, stage, quota, "").await
    }
    async fn check_limits(
        &self,
        db: &mut Db,
        now: chrono::DateTime<chrono::Utc>,
        stage: &str,
        quota: Decimal,
        actor: &str,
    ) -> Result<bool> {
        let fits:bool=sqlx::query_scalar(
            "WITH limits AS (SELECT * FROM (VALUES
                ('month','all',$3::numeric),('month',$4,$5::numeric),
                ('day','daily',$6::numeric),('day','author:'||$7,$8::numeric)) v(period,scope,cap))
            SELECT NOT EXISTS (SELECT 1 FROM limits l LEFT JOIN budget_counters c
                   ON c.bucket=date_trunc(l.period,$1::timestamptz,'UTC') AND c.scope=l.scope
                   WHERE coalesce(c.charged+c.outstanding,0)+$9>l.cap
                     OR (c.unit<>$2 AND c.charged+c.outstanding>0))
              AND NOT EXISTS (SELECT 1 FROM budget_counters
                WHERE bucket=date_trunc('minute',$1::timestamptz,'UTC') AND scope='minute' AND requests>=30)
              AND (SELECT count(*) FROM usage_ledger WHERE payer='official' AND run_status='running')<4")
            .bind(now).bind(&self.unit).bind(self.limit).bind(stage).bind(quota)
            .bind(self.daily).bind(actor).bind(self.per_author).bind(self.reserve()).fetch_one(&mut *db).await?;

        Ok(fits)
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
        if !self.ready() {
            return Ok(None);
        }
        let answer = stage == "answer";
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
        if !self.demo() {
            let fits = self.check_limits(db, now, stage, quota, actor).await?;
            if !fits {
                if !answer {
                    let author_full: bool = sqlx::query_scalar(
                        "SELECT EXISTS (SELECT 1 FROM budget_counters
                        WHERE bucket=date_trunc('day',now(),'UTC') AND scope='author:'||$1
                        AND charged+outstanding+$2>$3)",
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
                return Ok(None);
            }
        }
        let (provider, model) = match &self.gateway {
            Gateway::Demo => ("demo", "demo"),
            Gateway::Remote { model, .. } => ("gateway", model.as_str()),
            Gateway::Disabled => return Ok(None),
        };
        let debit = id();
        let usd = (self.unit == "usd").then_some(self.reserve());
        let tokens = (self.unit == "tokens").then(|| i64::try_from(self.reserve()).unwrap());
        run!(db,"INSERT INTO usage_ledger(id,event,purpose,unit,amount,reserved,token_amount,token_reserved,
            provider,model,run_status,workload,actor,created_at)
            VALUES($1,$2,$3,$4,$5,$5,$6,$6,$7,$8,'running',$9,$10,$11)",
            &debit,event,if answer{"answer"}else{"maintenance"},&self.unit,usd,tokens,
            provider,model,stage,actor,now);
        Ok(Some(debit))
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
            "answer" | "search" => purpose,
            "first" | "extra" => "link",
            "extract" | "reassess" | "backfill" => "extract",
            _ => return Completion::unsent(),
        };
        let permitted = match self.local {
            Some(LocalUse::Search) => kind == "search",
            Some(LocalUse::Posts) => matches!(kind, "extract" | "link" | "review"),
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
                if self.local_posts() && body.to_string().len() > 13000 {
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
    json!([{"role":"system","content":MODEL["prompts"][kind]},{"role":"user","content":input.to_string()}])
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
    Completion::from_provider(&serde_json::from_slice(&body).unwrap_or_default(), success)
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
        assert_eq!(offline.limit, Decimal::ZERO);
        assert_eq!(offline.answers, Decimal::ZERO);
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
        assert_eq!(b.quotas["first"], Decimal::from(280000));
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
