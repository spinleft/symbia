//! Per-owner reservation, one outbound request, independent settlement, and
//! transaction-scoped finalization. No inference is retried here.
use super::*;
use sha2::{Digest, Sha256};
use std::time::Duration;

static SPEC: LazyLock<V> =
    LazyLock::new(|| serde_json::from_str(include_str!("../model.json")).unwrap());
const PERIOD:&str="created_at>=date_trunc('month',now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC'
    AND created_at<(date_trunc('month',now() AT TIME ZONE 'UTC')+interval '1 month') AT TIME ZONE 'UTC'";
const MAX: i64 = 9_007_199_254_740_991;

pub struct Charge<'a> {
    pub owner: &'a str,
    pub purpose: &'a str,
    pub model: &'a str,
    pub rule: Option<(&'a str, Decimal)>,
    pub key: Option<&'a str>,
}
pub(super) async fn reserve(db: &mut Db, c: &Connection, request: Charge<'_>) -> Result<String> {
    let (unit, reserve) = budget(c);
    debit(db, c, request, unit, reserve).await
}
async fn debit(
    db: &mut Db,
    c: &Connection,
    request: Charge<'_>,
    unit: &str,
    reserve: Decimal,
) -> Result<String> {
    let Charge {
        owner: u,
        purpose,
        model,
        rule,
        key,
    } = request;
    if unit == "tokens" {
        let valid =
            |d: Decimal| d > Decimal::ZERO && d.fract().is_zero() && d <= Decimal::from(MAX);
        check(
            c.monthly_limit.is_some_and(valid) && valid(reserve),
            409,
            "Invalid personal token budget",
        )?;
        check(
            rule.is_none_or(|(_, limit)| valid(limit)),
            409,
            "Invalid automation token budget",
        )?;
    }
    for (field, account, limit) in [
        ("connection_id", c.id.as_str(), c.monthly_limit),
        (
            "automation_rule",
            rule.map(|r| r.0).unwrap_or_default(),
            rule.map(|r| r.1),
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
            .bind(reserve)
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
            cost: decimal(&v["cost"]).ok().filter(|n| *n >= Decimal::ZERO),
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
impl Run {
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
    pub async fn invoke(
        &self,
        pool: &PgPool,
        input: &V,
        action: Option<&str>,
        summarize: bool,
    ) -> Result<V> {
        let (bill, reply) = if self.grant.provider.id == "demo" {
            (
                Bill::zero(),
                Ok(match action {
                    Some(action) => worker::demo(action, &list(&input["sources"])),
                    None => ask::demo(input, summarize),
                }),
            )
        } else {
            self.send(input, action, summarize).await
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
    async fn send(
        &self,
        input: &V,
        action: Option<&str>,
        summarize: bool,
    ) -> (Bill, std::result::Result<V, &'static str>) {
        let (system, schema) = if let Some(action) = action {
            (
                s(&SPEC["automationPrompt"], action).to_owned(),
                &SPEC["draft"],
            )
        } else if summarize {
            (
                format!(
                    "{} {}",
                    s(&SPEC, "privatePrompt"),
                    s(&SPEC, "summaryPrompt")
                ),
                &SPEC["summary"],
            )
        } else {
            (s(&SPEC, "privatePrompt").to_owned(), &SPEC["answer"])
        };
        let p = &self.grant.provider;
        let deep = p.personal_tokens;
        let router = p.id == "openrouter";
        let Some(key) = self.grant.key.as_deref() else {
            return (Bill::zero(), Err("unsent"));
        };
        let messages =
            json!([{"role":"system","content":system},{"role":"user","content":input.to_string()}]);
        if json!([messages, schema]).to_string().len() > if deep { 33480 } else { 90000 } {
            return (Bill::zero(), Err("unsent"));
        }
        let mut body = json!({"model":self.model,"messages":messages,"temperature":0.2,"max_tokens":if deep{3072}else{1500},
            "response_format":{"type":"json_schema","json_schema":{"name":"private_assistant","strict":true,"schema":schema}}});
        if deep {
            body["thinking"] = json!({"type":"disabled"})
        }
        if router {
            body["provider"] = json!({"require_parameters":true,"data_collection":"deny","max_price":{"prompt":0.5,"completion":2,"request":0}})
        }
        let Ok(client) = reqwest::Client::builder()
            .timeout(Duration::from_secs(if deep { 75 } else { 40 }))
            .redirect(reqwest::redirect::Policy::none())
            .retry(reqwest::retry::never())
            .build()
        else {
            return (Bill::zero(), Err("unsent"));
        };
        let mut request = client.post(&p.endpoint).bearer_auth(key).json(&body);
        if router {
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
        let Ok(raw) = response.json::<V>().await else {
            return (
                Bill::default(),
                Err(if ok { "invalid_response" } else { "http" }),
            );
        };
        let bill = Bill::from_usage(&raw["usage"]);
        if !ok {
            return (bill, Err("http"));
        }
        if !bill.accepts_response(&raw, deep)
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
        let fields = if action.is_some() {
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
        if action.is_some() {
            if data.as_object().is_none_or(|o| o.len() != 2) {
                return (bill, Err("invalid_response"));
            }
        } else {
            if !data["needsReview"].is_boolean() {
                return (bill, Err("invalid_response"));
            }
            data.as_object_mut().unwrap().retain(|k, _| {
                matches!(k.as_str(), "answer" | "draft" | "needsReview")
                    || summarize && k == "experience"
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
        monthly_limit: Some(Decimal::from(36864)),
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
    grant.monthly_limit = Some(200_000.into());
    let reserve_rule = |rule: &'static str| {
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
                    rule: Some((rule, 36864.into())),
                    key: None,
                },
            )
            .await?;
            tx.commit().await?;
            Result::Ok(key)
        }
    };
    let unknown = reserve_rule("rule-1").await?;
    Bill::from_usage(&json!({"cost":0.05}))
        .settle(pool, &unknown)
        .await?;
    assert_eq!(row(unknown).await?["status"], "uncertain");
    assert_eq!(
        reserve_rule("rule-1").await.unwrap_err().message,
        "Automation rule budget exhausted"
    );
    let other = reserve_rule("rule-2").await?;
    Bill::zero().settle(pool, &other).await?;
    assert_eq!(row(other).await?["token_amount"], 0);
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn validates_usage_without_double_counting() {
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
