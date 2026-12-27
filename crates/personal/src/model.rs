//! Per-owner reservation, one outbound request, independent settlement, and
//! transaction-scoped finalization. No inference is retried here.
use super::*;
use sha2::{Digest, Sha256};

mod transport;

static SPEC: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../model.json")).unwrap());
const PERIOD:&str="created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND created_at<(date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC'";
const MAX: i64 = 9_007_199_254_740_991;

pub(super) fn valid_token_limit(amount: Decimal) -> bool {
    amount > Decimal::ZERO && amount.fract().is_zero() && amount <= Decimal::from(MAX)
}

pub struct Charge<'a> {
    pub owner: &'a str,
    pub purpose: &'a str,
    pub model: &'a str,
    pub rule: Option<(&'a str, MonthlyLimit)>,
    pub key: Option<&'a str>,
}
// The caller holds the owner's lock. Before a reservation, include the new
// debit. On delivery, the settled debit is already part of this month's sum.
pub(super) async fn check_budget(
    db: &mut Db,
    u: &str,
    c: &Connection,
    rule: Option<(&str, MonthlyLimit)>,
    additional: Decimal,
) -> Result<()> {
    let (unit, reserve) = budget(c);
    if let Some((_, limit)) = rule {
        check(
            limit != MonthlyLimit::Unspecified
                && (limit != MonthlyLimit::Unlimited || permits_unlimited_rule(c)),
            409,
            "Set a monthly budget covering at least one model request",
        )?;
    }
    if unit == "tokens" {
        let valid_limit = |limit| match limit {
            MonthlyLimit::Limited(n) => valid_token_limit(n),
            MonthlyLimit::Unlimited => true,
            MonthlyLimit::Unspecified => false,
        };
        check(
            valid_limit(c.monthly_limit) && valid_token_limit(reserve),
            409,
            "Invalid personal token budget",
        )?;
        check(
            rule.is_none_or(|(_, limit)| valid_limit(limit)),
            409,
            "Invalid automation token budget",
        )?;
    }
    for (field, account, limit) in [
        ("connection_id", c.id.as_str(), c.monthly_limit.finite()),
        (
            "automation_rule",
            rule.map(|r| r.0).unwrap_or_default(),
            rule.and_then(|r| r.1.finite()),
        ),
    ] {
        if let Some(limit) = limit {
            let available = sqlx::query_scalar::<_, bool>(&format!(
                "SELECT COALESCE(sum(COALESCE(token_amount,amount)),0)+$4::numeric <= $5::numeric
                FROM usage_ledger WHERE payer=$1 AND {field}=$2 AND unit=$3 AND {PERIOD}"
            ))
            .bind(u)
            .bind(account)
            .bind(unit)
            .bind(additional)
            .bind(limit)
            .fetch_one(&mut *db)
            .await?;
            check(
                available,
                409,
                if field == "connection_id" {
                    "Personal connection budget exhausted"
                } else {
                    "Automation rule budget exhausted"
                },
            )?;
        }
    }
    Ok(())
}

pub(super) async fn reserve(db: &mut Db, c: &Connection, request: Charge<'_>) -> Result<String> {
    let (unit, reserve) = budget(c);
    let Charge {
        owner: u,
        purpose,
        model,
        rule,
        key,
    } = request;
    check_budget(db, u, c, rule, reserve).await?;
    let event = key
        .map(|k| hex::encode(Sha256::digest(k)))
        .unwrap_or_else(id);
    let debit = id();
    let usd = (unit == "usd").then_some(reserve);
    let tokens = if unit == "tokens" {
        reserve.to_i64()
    } else {
        None
    };
    let inserted = run!(
        db,
        "INSERT INTO usage_ledger(id,event,payer,connection_id,purpose,automation_rule,unit,
        amount,reserved,token_amount,token_reserved,provider,model,run_status)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$8,$9,$9,$10,$11,'running') ON CONFLICT DO NOTHING",
        &debit,
        event,
        u,
        &c.id,
        purpose,
        rule.map(|r| r.0),
        unit,
        usd,
        tokens,
        &c.provider.id,
        model
    );
    check(inserted == 1, 409, "Personal request already submitted")?;
    Ok(debit)
}

#[derive(Default)]
struct Bill {
    cost: Option<Decimal>,
    total: Option<i64>,
    prompt: Option<i64>,
    completion: Option<i64>,
}
impl Bill {
    fn from_usage(v: &V) -> Self {
        let mut bill = Self {
            // Reject out-of-range provider values before writing numeric(14,8).
            cost: decimal(&v["cost"])
                .ok()
                .filter(|n| *n >= Decimal::ZERO && *n <= Decimal::new(99_999_999_999_999, 8)),
            ..Default::default()
        };
        let count = |k: &str| {
            decimal(&v[k])
                .ok()
                .filter(|n| n.fract().is_zero())
                .and_then(|n| n.to_i64())
                .filter(|x| (0..=MAX).contains(x))
        };
        for k in ["total_tokens", "prompt_tokens", "completion_tokens"] {
            if v.get(k).is_some() && count(k).is_none() {
                return bill;
            }
        }
        let (total, prompt, completion) = (
            count("total_tokens"),
            count("prompt_tokens"),
            count("completion_tokens"),
        );
        if let (Some(p), Some(c)) = (prompt, completion) {
            if p + c <= MAX && total.is_none_or(|t| t == p + c) {
                bill.total = Some(p + c);
                bill.prompt = Some(p);
                bill.completion = Some(c);
            }
        } else if total.is_some_and(|n| prompt.or(completion).unwrap_or_default() <= n) {
            bill.total = total
        }
        bill
    }
    fn accepts_response(&self, raw: &V, meter_tokens: bool) -> bool {
        // The adapter validates both units independently. A provider can omit
        // usage entirely, but malformed USD usage requires a valid metered token count.
        let valid_cost = raw.get("usage").is_none_or(|usage| {
            usage.is_object() && (usage.get("cost").is_none() || self.cost.is_some())
        });
        valid_cost || (meter_tokens && self.total.is_some())
    }
    fn zero() -> Self {
        Self {
            cost: Some(Decimal::ZERO),
            total: Some(0),
            ..Default::default()
        }
    }
    async fn settle(&self, pool: &PgPool, key: &str) -> Result<()> {
        sqlx::query("UPDATE usage_ledger SET
            amount=CASE WHEN unit='usd' THEN COALESCE($2::numeric,amount) END,
            token_amount=CASE WHEN unit='tokens' THEN COALESCE($3::bigint,token_amount) END,
            total_tokens=CASE WHEN unit='tokens' THEN $3::bigint END,
            prompt_tokens=CASE WHEN unit='tokens' THEN $4::bigint END,
            completion_tokens=CASE WHEN unit='tokens' THEN $5::bigint END,
            status=CASE WHEN (unit='tokens' AND $3::bigint IS NOT NULL) OR (unit='usd' AND $2::numeric IS NOT NULL)
                THEN 'charged' ELSE 'uncertain' END
            WHERE id=$1 AND payer!='official' AND (status='reserved' OR
                (status='uncertain' AND failure_code='interrupted' AND
                ((unit='tokens' AND $3::bigint IS NOT NULL) OR (unit='usd' AND $2::numeric IS NOT NULL))))")
            .bind(key).bind(self.cost).bind(self.total).bind(self.prompt).bind(self.completion).execute(pool).await?;
        Ok(())
    }
}

pub(super) struct Run {
    pub debit: String,
    pub grant: Connection,
    pub model: String,
    pub start: Instant,
}

#[derive(Clone, Copy)]
pub(super) enum Task<'a> {
    Ask { summarize: bool },
    Draft(&'a str),
    Knowledge,
}

impl Run {
    // Long multibyte conversations can otherwise exceed a provider's byte
    // limit even under the per-message bound. Drop only whole older turns.
    // If the latest exchange cannot fit, fail before sending any request.
    pub(super) fn fit_history(&self, input: &mut V, summarize: bool) {
        if self.grant.provider.id == "demo" {
            return;
        }
        while input["history"].as_array().is_some_and(|h| h.len() > 2)
            && self.payload(input, Task::Ask { summarize }).is_none()
        {
            input["history"].as_array_mut().unwrap().drain(..2);
        }
    }

    pub async fn finish(&self, db: &mut Db, status: &str, reason: Option<&str>) -> Result<()> {
        let updated = run!(
            db,
            "UPDATE usage_ledger SET run_status=$2,failure_code=$3,finished_at=clock_timestamp(),
            duration_ms=$4 WHERE id=$1 AND run_status='running'",
            &self.debit,
            status,
            reason,
            i32::try_from(self.start.elapsed().as_millis()).unwrap_or(i32::MAX)
        );
        check(
            updated > 0 || status != "succeeded",
            409,
            "Execution expired",
        )
    }
    pub async fn discard(&self, pool: &PgPool, err: &Problem) -> Result<()> {
        let (status, code) = match err.status {
            500 => ("failed", "write"),
            502 => ("discarded", "invalid_output"),
            403 => ("discarded", "revoked"),
            _ => ("discarded", "stale"),
        };
        self.finish(&mut *pool.acquire().await?, status, Some(code))
            .await
    }
    pub async fn invoke(&self, pool: &PgPool, input: &V, task: Task<'_>) -> Result<V> {
        let (bill, reply) = if self.grant.provider.id == "demo" {
            (
                Bill::zero(),
                Ok(match task {
                    Task::Draft(action) => worker::demo(action, &list(&input["sources"])),
                    Task::Ask { summarize } => ask::demo(input, summarize),
                    Task::Knowledge => knowledge::demo(input),
                }),
            )
        } else {
            self.send(input, task).await
        };
        bill.settle(pool, &self.debit).await?;
        match reply {
            Ok(mut data) => {
                if let Some(cost) = bill.cost {
                    data["cost"] = amount(cost)
                }
                if self.grant.provider.personal_tokens
                    && let Some(total) = bill.total
                {
                    data["tokens"] = json!({"total":total});
                    if let Some(prompt) = bill.prompt {
                        data["tokens"]["prompt"] = json!(prompt);
                        data["tokens"]["completion"] = json!(bill.completion);
                    }
                }
                Ok(data)
            }
            Err(code) => {
                self.finish(&mut *pool.acquire().await?, "failed", Some(code))
                    .await?;
                Err(if code == "unsent" {
                    Problem::new(400, "Model request too large")
                } else {
                    Problem::new(502, "Model unavailable. Check authorization and credits.")
                })
            }
        }
    }
    fn payload(&self, input: &V, task: Task<'_>) -> Option<V> {
        let (mut system, schema) = match task {
            Task::Knowledge => (s(&SPEC, "knowledgePrompt").to_owned(), &SPEC["knowledge"]),
            Task::Draft(action) => (
                s(&SPEC["automationPrompt"], action).to_owned(),
                &SPEC["draft"],
            ),
            Task::Ask { summarize: true } => (
                format!(
                    "{} {}",
                    s(&SPEC, "privatePrompt"),
                    s(&SPEC, "summaryPrompt")
                ),
                &SPEC["summary"],
            ),
            Task::Ask { summarize: false } => {
                (s(&SPEC, "privatePrompt").to_owned(), &SPEC["answer"])
            }
        };
        let p = &self.grant.provider;
        let deep = p.personal_tokens;
        let local = deep && p.id == symbia_identity::LOCAL_INTERACTIVE;
        if local && !matches!(task, Task::Ask { summarize: false }) {
            return None;
        }
        // Compatible providers often support JSON objects but not strict
        // structured outputs. Keep the schema in the trusted message and
        // apply the same local reply checks to both formats.
        let format = if p.is_custom() || local {
            system.push_str("\nReturn only a JSON object matching this JSON Schema: ");
            system.push_str(&schema.to_string());
            json!({"type":"json_object"})
        } else {
            json!({"type":"json_schema","json_schema":{"name":"private_assistant","strict":true,"schema":schema}})
        };
        let messages =
            json!([{"role":"system","content":system},{"role":"user","content":input.to_string()}]);
        if !p.is_custom()
            && json!([messages, schema]).to_string().len() > if deep { 33480 } else { 90000 }
        {
            return None;
        }
        let max_tokens = if deep || matches!(task, Task::Knowledge) {
            3072
        } else {
            1500
        };
        let mut body = json!({"model":self.model,"messages":messages,"temperature":0.2,"max_tokens":max_tokens,
            "response_format":format});
        if p.is_custom() && body.to_string().len() > 90000 {
            return None;
        }
        if deep {
            body["thinking"] = json!({"type":"disabled"})
        }
        if local {
            body["chat_template_kwargs"] = json!({"enable_thinking":false});
        }
        if p.id == "openrouter" {
            body["provider"] = json!({"require_parameters":true,"data_collection":"deny","max_price":{"prompt":0.5,"completion":2,"request":0}})
        }
        Some(body)
    }
    async fn send(
        &self,
        input: &V,
        task: Task<'_>,
    ) -> (Bill, std::result::Result<V, &'static str>) {
        let p = &self.grant.provider;
        let Some(key) = self.grant.key.as_deref() else {
            return (Bill::zero(), Err("unsent"));
        };
        let Some(body) = self.payload(input, task) else {
            return (Bill::zero(), Err("unsent"));
        };
        let Some(post) = transport::post(p).await else {
            // No request was sent when validation or the DNS preflight fails.
            return (Bill::zero(), Err("network"));
        };
        let mut request = post.bearer_auth(key).json(&body);
        if p.id == "openrouter" {
            request = request.header("X-OpenRouter-Title", "Symbia")
        }
        let response = match request.send().await {
            Ok(r) => r,
            Err(err) => {
                return (
                    Bill::default(),
                    Err(if err.is_timeout() {
                        "timeout"
                    } else {
                        "network"
                    }),
                );
            }
        };
        let ok = response.status().is_success();
        let Some(raw) = transport::read(response).await else {
            return (
                Bill::default(),
                Err(if ok { "invalid_response" } else { "http" }),
            );
        };
        let bill = Bill::from_usage(&raw["usage"]);
        if !ok {
            return (bill, Err("http"));
        }
        if !bill.accepts_response(&raw, p.personal_tokens)
            || raw["choices"].as_array().is_none_or(|choices| {
                choices.is_empty()
                    || choices.iter().any(|item| {
                        !item["message"]["content"].is_string()
                            || !(item["finish_reason"].is_null()
                                || item["finish_reason"].is_string())
                    })
            })
        {
            return (bill, Err("invalid_response"));
        }
        let reply = &raw["choices"][0];
        if reply
            .get("finish_reason")
            .is_some_and(|v| !v.is_null() && v != "" && v != "stop")
        {
            return (bill, Err("invalid_response"));
        }
        let Ok(mut data) = serde_json::from_str::<V>(s(&reply["message"], "content")) else {
            return (bill, Err("invalid_response"));
        };
        if matches!(task, Task::Knowledge) {
            // Evidence is checked against the exact submitted excerpts after
            // settlement, in the same path for simulated and external models.
            return if data["groups"].is_array() {
                (bill, Ok(data))
            } else {
                (bill, Err("invalid_response"))
            };
        }
        let fields = if matches!(task, Task::Draft(_)) {
            [("title", 1, 140), ("body", 1, 2000)]
        } else {
            [("answer", 1, 5000), ("draft", 0, 240)]
        };
        for (k, min, max) in fields {
            if !data[k].is_string() || !(min..=max).contains(&len(s(&data, k).trim())) {
                return (bill, Err("invalid_response"));
            }
            data[k] = json!(s(&data, k).trim());
        }
        if matches!(task, Task::Draft(_)) {
            if data.as_object().is_none_or(|o| o.len() != 2) {
                return (bill, Err("invalid_response"));
            }
        } else {
            if !data["needsReview"].is_boolean() {
                return (bill, Err("invalid_response"));
            }
            data.as_object_mut().unwrap().retain(|k, _| {
                matches!(k.as_str(), "answer" | "draft" | "needsReview")
                    || matches!(task, Task::Ask { summarize: true }) && k == "experience"
            });
        }
        (bill, Ok(data))
    }
}

#[cfg(test)]
pub(super) async fn exercise_billing(pool: &PgPool) -> Result<()> {
    let provider = symbia_identity::Provider {
        id: "personal-deepseek".into(),
        name: "DeepSeek".into(),
        endpoint: "".into(),
        models: vec!["fixture".into()],
        max_cost: Decimal::ZERO,
        personal_tokens: true,
    };
    let mut grant = Connection {
        id: provider.id.clone(),
        provider,
        key: None,
        monthly_limit: MonthlyLimit::Limited(Decimal::from(36864)),
        revision: "test".into(),
        credential_version: None,
        settings_version: None,
    };
    let race = |key: &'static str| {
        let grant = grant.clone();
        async move {
            let mut tx = pool.begin().await?;
            owner(&mut tx, "alice").await?;
            let debit = reserve(
                &mut tx,
                &grant,
                Charge {
                    owner: "alice",
                    purpose: "interactive",
                    model: "fixture",
                    rule: None,
                    key: Some(key),
                },
            )
            .await?;
            tx.commit().await?;
            Result::Ok(debit)
        }
    };
    let (a, b) = tokio::join!(race("first"), race("second"));
    let (debit, rejected) = match (a, b) {
        (Ok(id), Err(err)) | (Err(err), Ok(id)) => (id, err),
        _ => panic!("exactly one competing reservation must succeed"),
    };
    assert_eq!(rejected.status, 409);
    let row = |key: String| async move {
        let mut db = pool.acquire().await?;
        Result::Ok(one!(
            db,
            "SELECT status,run_status,token_amount,token_reserved,amount,total_tokens FROM usage_ledger WHERE id=$1",
            key
        ))
    };
    let mut db = pool.acquire().await?;
    run!(
        db,
        "UPDATE usage_ledger SET created_at=now()-interval '10 minutes' WHERE id=$1",
        &debit
    );
    drop(db);
    worker::sweep(pool, false).await?;
    let lost = row(debit.clone()).await?;
    assert_eq!(lost["status"], "uncertain");
    assert_eq!(lost["token_amount"], 36864);
    assert_eq!(lost["run_status"], "failed");
    Bill::from_usage(&json!({"total_tokens":1013,"cost":2}))
        .settle(pool, &debit)
        .await?;
    Bill::from_usage(&json!({"total_tokens":1234}))
        .settle(pool, &debit)
        .await?;
    let final_row = row(debit).await?;
    assert_eq!(final_row["token_amount"], 1013);
    assert_eq!(final_row["token_reserved"], 36864);
    assert!(final_row["amount"].is_null());
    assert_eq!(final_row["status"], "charged");
    assert_eq!(final_row["run_status"], "failed");
    let reserve_rule = |grant: &Connection, rule: &'static str, limit: MonthlyLimit| {
        let grant = grant.clone();
        async move {
            let mut tx = pool.begin().await?;
            owner(&mut tx, "alice").await?;
            let key = reserve(
                &mut tx,
                &grant,
                Charge {
                    owner: "alice",
                    purpose: "automation",
                    model: "fixture",
                    rule: Some((rule, limit)),
                    key: None,
                },
            )
            .await?;
            tx.commit().await?;
            Result::Ok(key)
        }
    };
    assert_eq!(
        reserve_rule(&grant, "rule-1", MonthlyLimit::Unlimited)
            .await
            .unwrap_err()
            .message,
        "Personal connection budget exhausted"
    );
    grant.monthly_limit = MonthlyLimit::Unlimited;
    let cap = MonthlyLimit::Limited(36864.into());
    let unknown = reserve_rule(&grant, "rule-1", cap).await?;
    Bill::from_usage(&json!({"cost":0.05}))
        .settle(pool, &unknown)
        .await?;
    assert_eq!(row(unknown).await?["status"], "uncertain");
    assert_eq!(
        reserve_rule(&grant, "rule-1", cap)
            .await
            .unwrap_err()
            .message,
        "Automation rule budget exhausted"
    );
    let other = reserve_rule(&grant, "rule-2", cap).await?;
    Bill::zero().settle(pool, &other).await?;
    assert_eq!(row(other).await?["token_amount"], 0);
    let debit = reserve_rule(&grant, "rule-1", MonthlyLimit::Unlimited).await?;
    assert_eq!(row(debit.clone()).await?["token_reserved"], 36864);
    Bill::from_usage(&json!({"total_tokens":123}))
        .settle(pool, &debit)
        .await?;
    assert_eq!(row(debit).await?["token_amount"], 123);
    assert_eq!(
        reserve_rule(&grant, "rule-1", cap)
            .await
            .unwrap_err()
            .message,
        "Automation rule budget exhausted"
    );
    grant.id = "openrouter".into();
    grant.provider.id = "openrouter".into();
    grant.provider.personal_tokens = false;
    grant.provider.max_cost = Decimal::new(5, 2);
    grant.monthly_limit = MonthlyLimit::Unspecified;
    assert_eq!(
        reserve_rule(&grant, "usd", MonthlyLimit::Unlimited)
            .await
            .unwrap_err()
            .status,
        409
    );
    grant.id = "manual".into();
    grant.monthly_limit = MonthlyLimit::Unlimited;
    let debit = reserve_rule(&grant, "usd", MonthlyLimit::Unlimited).await?;
    assert_eq!(row(debit.clone()).await?["amount"], 0.05);
    Bill::from_usage(&json!({"cost":0.02}))
        .settle(pool, &debit)
        .await?;
    assert_eq!(row(debit).await?["amount"], 0.02);
    grant.monthly_limit = MonthlyLimit::Limited(grant.provider.max_cost);
    assert_eq!(
        reserve_rule(&grant, "usd", MonthlyLimit::Unlimited)
            .await
            .unwrap_err()
            .message,
        "Personal connection budget exhausted"
    );
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn custom_run() -> Run {
        Run {
            debit: "test".into(),
            start: Instant::now(),
            model: "example-model".into(),
            grant: Connection {
                id: "test-connection".into(),
                provider: symbia_identity::Provider {
                    id: "custom:url".into(),
                    name: "Test".into(),
                    endpoint: "https://example.org/v1/chat/completions".into(),
                    models: vec!["example-model".into()],
                    max_cost: Decimal::new(5, 2),
                    personal_tokens: false,
                },
                key: Some("fixture-secret".into()),
                monthly_limit: MonthlyLimit::Limited(Decimal::ONE),
                revision: "test".into(),
                credential_version: None,
                settings_version: None,
            },
        }
    }

    #[test]
    fn interactive_local_model_only_accepts_manual_temporary_requests() {
        let mut run = custom_run();
        run.grant.provider.id = symbia_identity::LOCAL_INTERACTIVE.into();
        run.grant.provider.personal_tokens = true;
        let input = json!({"message":"hi"});
        let task = Task::Ask { summarize: false };
        let payload = run.payload(&input, task).unwrap();
        assert_eq!(payload["response_format"]["type"], "json_object");
        assert!(
            payload["messages"][0]["content"]
                .as_str()
                .unwrap()
                .contains(&SPEC["answer"].to_string())
        );
        assert_eq!(payload["thinking"]["type"], "disabled");
        assert_eq!(payload["chat_template_kwargs"]["enable_thinking"], false);
        assert_eq!(payload["max_tokens"], 3072);
        assert!(
            run.payload(&json!({"message":"x".repeat(33480)}), task)
                .is_none()
        );
        for blocked in [
            Task::Ask { summarize: true },
            Task::Draft("post"),
            Task::Knowledge,
        ] {
            assert!(run.payload(&input, blocked).is_none());
        }
    }

    #[test]
    fn managed_byte_limit_retains_the_most_recent_complete_turn() {
        let mut run = custom_run();
        run.grant.provider.id = symbia_identity::LOCAL_INTERACTIVE.into();
        run.grant.provider.personal_tokens = true;
        let rows = (0..3)
            .flat_map(|i| {
                [
                    json!({"role":"user","content":format!("{i}{}","问".repeat(1199))}),
                    json!({"role":"assistant","content":format!("{i}{}","答".repeat(1199))}),
                ]
            })
            .collect::<Vec<_>>();
        let mut input = json!({"message":"问".repeat(4000),"history":rows});
        let task = Task::Ask { summarize: false };
        assert!(run.payload(&input, task).is_none());
        run.fit_history(&mut input, false);
        let sent = input["history"].as_array().unwrap();
        assert!(matches!(sent.len(), 2 | 4));
        assert_eq!(sent, &rows[rows.len() - sent.len()..]);
        let payload = run.payload(&input, task).unwrap();
        assert_eq!(payload["messages"].as_array().unwrap().len(), 2);
        assert_eq!(payload["messages"][1]["content"], input.to_string());
        input["message"] = json!("问".repeat(13000));
        run.fit_history(&mut input, false);
        assert_eq!(input["history"], json!(rows[4..]));
        assert!(run.payload(&input, task).is_none());
    }

    #[test]
    fn knowledge_input_fits_managed_reservation_and_uses_its_own_schema() {
        let mut run = custom_run();
        run.grant.provider.id = "personal-deepseek".into();
        run.grant.provider.personal_tokens = true;
        let input = json!({"sources":[{"index":1,"text":"x".repeat(27900)}]});
        let body = run.payload(&input, Task::Knowledge).unwrap();
        assert_eq!(
            body["response_format"]["json_schema"]["schema"],
            SPEC["knowledge"]
        );
        assert_eq!(body["messages"][0]["content"], SPEC["knowledgePrompt"]);
        assert_eq!(body["max_tokens"], 3072);
        assert!(body.get("chat_template_kwargs").is_none());
        assert!(
            run.payload(&json!({"sources":["x".repeat(33480)]}), Task::Knowledge)
                .is_none()
        );
    }

    #[test]
    fn personal_and_automation_requests_use_their_own_schema_in_json_mode() {
        let mut run = custom_run();
        for (task, schema) in [
            (Task::Ask { summarize: false }, "answer"),
            (Task::Ask { summarize: true }, "summary"),
            (Task::Draft("weekly"), "draft"),
            (Task::Knowledge, "knowledge"),
        ] {
            let input = json!({"message":"untrusted message"});
            let payload = run.payload(&input, task).unwrap();
            assert_eq!(payload["model"], "example-model");
            assert_eq!(payload["response_format"], json!({"type":"json_object"}));
            let system = s(&payload["messages"][0], "content");
            assert!(system.ends_with(&SPEC[schema].to_string()));
            assert!(!system.contains("untrusted message"));
            assert_eq!(payload["messages"][1]["content"], input.to_string());
            assert!(payload.get("provider").is_none());
            assert!(!payload.to_string().contains("fixture-secret"));
        }
        assert!(
            run.payload(
                &json!({"message":"x".repeat(90_000)}),
                Task::Ask { summarize: false }
            )
            .is_none()
        );
        run.grant.provider.id = "openrouter".into();
        let original = run
            .payload(&json!({}), Task::Ask { summarize: false })
            .unwrap();
        assert_eq!(original["response_format"]["type"], "json_schema");
        assert_eq!(original["provider"]["data_collection"], "deny");
    }

    #[tokio::test]
    async fn invalid_custom_endpoint_is_never_dispatched_or_billed() {
        let mut run = custom_run();
        run.grant.provider.endpoint = "http://127.0.0.1/v1/chat/completions".into();
        let (bill, result) = run.send(&json!({}), Task::Ask { summarize: false }).await;
        assert_eq!(result.unwrap_err(), "network");
        assert_eq!(bill.cost, Some(Decimal::ZERO));
    }

    #[test]
    fn validates_usage_without_double_counting() {
        let missing_cost = json!({"usage":{"total_tokens":5}});
        let unpriced = Bill::from_usage(&missing_cost["usage"]);
        assert!(unpriced.accepts_response(&missing_cost, false));
        assert_eq!(unpriced.cost, None);
        assert_eq!(Bill::from_usage(&json!({"cost":1_000_000})).cost, None);
        let raw = json!({"usage":{"cost":"unknown","total_tokens":35.0}});
        let bill = Bill::from_usage(&raw["usage"]);
        assert!(!bill.accepts_response(&raw, false));
        assert!(bill.accepts_response(&raw, true));
        assert!(!Bill::default().accepts_response(&json!({"usage":null}), true));
        assert!(Bill::default().accepts_response(&json!({}), false));
        let usage = Bill::from_usage(
            &json!({"prompt_tokens":120,"completion_tokens":30,"prompt_cache_hit_tokens":100,"reasoning_tokens":22}),
        );
        assert_eq!(usage.total, Some(150));
        for invalid in [
            json!({"total_tokens":20,"prompt_tokens":18,"completion_tokens":10}),
            json!({"total_tokens":10,"prompt_tokens":15}),
            json!({"total_tokens":-1}),
            json!({"total_tokens":8.5}),
            json!({"prompt_tokens":9007199254740991i64,"completion_tokens":1}),
            json!({"total_tokens":null,"cost":0.05}),
        ] {
            assert_eq!(Bill::from_usage(&invalid).total, None)
        }
        assert_eq!(
            Bill::from_usage(&json!({"cost":0.05,"total_tokens":-1})).cost,
            Some(Decimal::new(5, 2))
        );
        assert_eq!(
            Bill::from_usage(&json!({"total_tokens":35,"reasoning_tokens":12})).total,
            Some(35)
        );
    }
}
