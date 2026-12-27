use regex::Regex;
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{collections::HashSet, sync::LazyLock};
use symbia_contracts::{Problem, Result, SPEC};
use unicode_normalization::UnicodeNormalization;
use url::Url;

pub fn digest(data: &Value) -> String {
    hex::encode(Sha256::digest(data.to_string().as_bytes()))
}
pub fn check(ok: bool, status: u16, msg: &str) -> Result<()> {
    if ok {
        Ok(())
    } else {
        Err(Problem::new(status, msg))
    }
}
/// Rebuild objects in schema order, including defaults, before deriving retry signatures.
/// JS string limits count UTF-16 code units, even for emoji.
pub fn parse(template: &str, body: &Value) -> Result<Value> {
    let schema =
        &SPEC["paths"][template]["post"]["requestBody"]["content"]["application/json"]["schema"];
    check(!schema.is_null(), 404, "Not found")?;
    normalize(schema, body, template, "")
        .map_err(|fields| Problem::new(400, format!("Invalid fields: {}", fields.join(", "))))
}
fn normalize(
    s: &Value,
    v: &Value,
    route: &str,
    path: &str,
) -> std::result::Result<Value, Vec<String>> {
    let fail = || vec![path.to_string()];
    let sub = |key: &str| {
        if path.is_empty() {
            key.to_owned()
        } else {
            format!("{path}.{key}")
        }
    };
    if let Some(options) = s["anyOf"].as_array().or_else(|| s["oneOf"].as_array()) {
        return options
            .iter()
            .find_map(|schema| normalize(schema, v, route, path).ok())
            .ok_or_else(fail);
    }
    let bounds = |n: usize, a: &str, b: &str| {
        n >= s[a].as_u64().unwrap_or(0) as usize && n <= s[b].as_u64().unwrap_or(u64::MAX) as usize
    };
    let val = match s["type"].as_str() {
        Some("object") if v.is_object() => {
            let mut out = json!({});
            let mut errors = vec![];
            let properties = s["properties"].as_object().ok_or_else(fail)?;
            for (key, schema) in properties {
                if let Some(value) = v.get(key).or_else(|| schema.get("default")) {
                    match normalize(schema, value, route, &sub(key)) {
                        Ok(value) => out[key] = value,
                        Err(list) => errors.extend(list),
                    }
                } else if s["required"]
                    .as_array()
                    .is_some_and(|r| r.contains(&json!(key)))
                {
                    errors.push(sub(key))
                }
            }
            if v.as_object()
                .unwrap()
                .keys()
                .any(|k| !properties.contains_key(k))
            {
                errors.push(path.to_string())
            }
            if !errors.is_empty() {
                return Err(errors);
            }
            out
        }
        Some("array") if v.is_array() => {
            let a = v.as_array().unwrap();
            if !bounds(a.len(), "minItems", "maxItems") {
                return Err(fail());
            }
            Value::Array(
                a.iter()
                    .enumerate()
                    .map(|(i, x)| normalize(&s["items"], x, route, &sub(&i.to_string())))
                    .collect::<std::result::Result<_, _>>()?,
            )
        }
        Some("string") if v.is_string() => {
            let raw = v.as_str().unwrap();
            let text = if path.ends_with(".data")
                || path.ends_with(".content")
                || path == "key"
                || path == "monthlyLimit"
                || path == "seenThrough"
                || (path == "conditions" && route == "/items/{id}/review")
            {
                raw
            } else {
                raw.trim()
            };
            if !bounds(text.encode_utf16().count(), "minLength", "maxLength")
                || s["pattern"]
                    .as_str()
                    .is_some_and(|pat| !Regex::new(pat).is_ok_and(|r| r.is_match(text)))
            {
                return Err(fail());
            }
            json!(text)
        }
        Some("integer" | "number") if v.is_number() => {
            let n = v.as_f64().ok_or_else(fail)?;
            if n < s["minimum"].as_f64().unwrap_or(f64::NEG_INFINITY)
                || n > s["maximum"].as_f64().unwrap_or(f64::INFINITY)
                || s["exclusiveMinimum"].as_f64().is_some_and(|m| n <= m)
            {
                return Err(fail());
            }
            if s["type"] == "integer" {
                if n.fract() != 0. || n.abs() > 9007199254740991. {
                    return Err(fail());
                }
                json!(n as i64)
            } else {
                v.clone()
            }
        }
        Some("boolean") if v.is_boolean() => v.clone(),
        Some("null") if v.is_null() => Value::Null,
        None if s.get("const") == Some(v) => v.clone(),
        _ => return Err(fail()),
    };
    if s.get("const").is_some_and(|c| c != &val)
        || s["enum"].as_array().is_some_and(|a| !a.contains(&val))
    {
        return Err(fail());
    }
    Ok(val)
}

pub fn safe_summary(value: &Value) -> Result<()> {
    static SENSITIVE: LazyLock<Regex> = LazyLock::new(|| {
        Regex::new(r"(?i)(?:sym_|llmt_|mcpa_|mcpr_|sk-|github_pat_|gh[pousr]_|AKIA)[\w-]{8,}|-----BEGIN [\w ]*PRIVATE KEY|bearer\s+\S+|(?:password|api[_ -]?key|access[_ -]?token|secret|密码|密钥)\s*[=:：]\s*\S+|[\w.+-]+@[\w.-]+\.\w+|(?:(?-u:\b)[a-z]:[\\/]|/(?:home|users)/)\S+").unwrap()
    });
    fn matches_summary(s: &str) -> bool {
        SENSITIVE.is_match(&s.nfkc().collect::<String>())
    }
    fn fields(v: &Value) -> bool {
        match v {
            Value::String(x) => matches_summary(x),
            Value::Array(a) => {
                a.iter().any(fields)
                    || matches_summary(
                        &a.iter()
                            .filter_map(Value::as_str)
                            .collect::<Vec<_>>()
                            .join("\n"),
                    )
            }
            Value::Object(o) => {
                // Scan the same field sequence regardless of JSON property order.
                // A credential label and its value may occupy adjacent fields.
                let summary = ["title", "summary", "conditions", "body"]
                    .into_iter()
                    .filter_map(|key| o.get(key)?.as_str())
                    .collect::<Vec<_>>()
                    .join("\n");
                matches_summary(&summary) || o.values().any(fields)
            }
            _ => false,
        }
    }
    check(
        !fields(value),
        422,
        "Remove credentials, personal paths and contact details",
    )
}

pub fn source_key(source: Option<&str>, owner: &str) -> Result<String> {
    let Some(source) = source.filter(|s| !s.trim().is_empty()) else {
        return Ok(format!("self:{owner}"));
    };
    if let Ok(mut u) = Url::parse(source)
        && matches!(u.scheme(), "http" | "https")
        && u.username().is_empty()
        && u.password().is_none()
    {
        u.set_fragment(None);
        let mut pairs: Vec<_> = u
            .query_pairs()
            .filter(|(key, _)| {
                !key.starts_with("utm_") && !matches!(key.as_ref(), "fbclid" | "gclid")
            })
            .map(|(k, v)| (k.into_owned(), v.into_owned()))
            .collect();
        pairs.sort_by(|a, b| a.0.encode_utf16().cmp(b.0.encode_utf16()));
        u.set_query(None);
        if !pairs.is_empty() {
            u.query_pairs_mut().extend_pairs(pairs);
        }
        return Ok(u.into());
    }
    check(!source.contains("://"), 400, "Invalid source URL")?;
    let key = source.trim().nfkc().collect::<String>().to_lowercase();
    check(!key.starts_with("self:"), 400, "Reserved source")?;
    Ok(key)
}

pub fn acknowledgement(s: &str) -> bool {
    static SPACE: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"[\s\p{P}]+").unwrap());
    matches!(
        SPACE
            .replace_all(&s.nfkc().collect::<String>().to_lowercase(), "")
            .as_ref(),
        "谢谢"
            | "谢谢分享"
            | "感谢"
            | "感谢分享"
            | "赞"
            | "支持"
            | "同意"
            | "学习了"
            | "收到"
            | "顶"
            | "+1"
            | "👍"
            | "👍🏻"
            | "🙏"
            | "thanks"
            | "thankyou"
            | "thanksforsharing"
            | "ok"
            | "agreed"
    )
}

pub fn terms(s: &str) -> HashSet<String> {
    static WORDS: LazyLock<Regex> =
        LazyLock::new(|| Regex::new(r"\p{Script=Han}+|[\p{L}\p{N}]+").unwrap());
    static HAN: LazyLock<Regex> = LazyLock::new(|| Regex::new(r"\p{Script=Han}+").unwrap());
    // Split Han spans first, since Han characters also belong to the Letter
    // category. Bigrams use code points, while the other terms use JS length.
    let normalized = s.nfkc().collect::<String>().to_lowercase();
    let spaced = HAN.replace_all(&normalized, " $0 ");
    let mut set = HashSet::new();
    for m in WORDS.find_iter(&spaced) {
        let t = m.as_str();
        if HAN.is_match(t) {
            for (a, b) in t.chars().zip(t.chars().skip(1)) {
                set.insert(format!("{a}{b}"));
            }
        } else if t.encode_utf16().count() > 1 && !matches!(t, "the" | "and" | "for" | "with") {
            set.insert(t.to_string());
        }
    }
    set
}

// JS word boundaries are ASCII even next to Han text. Keep Unicode matching
// for normalization, categories and all other parts of each pattern.
pub fn sensitive(value: &str) -> bool {
    static PATTERNS: LazyLock<regex::RegexSet> = LazyLock::new(|| {
        regex::RegexSet::new([
            r"(?i)[@\p{Cf}\p{Cc}\uFFFD]",
            r"(?i)(?:(?-u:\b)https?:|www\.|[a-z]:[\\/]|/(?:home|users|root|mnt|var|etc)/|\\\\|[\w.-]+\.(?:cn|com|org|io|net|dev)(?-u:\b))",
            r"(?i)(?:\d[\s()+.-]*){7,}|[a-z\d_-]{19,}|(?-u:\b)(?:sk|gh[pousr]|sym|mcpa|mcpr|github_pat|apikey)[-_]",
            r"(?i)(?:\d{1,3}\.){3}\d{1,3}|(?-u:\b)(?:git|ssh|file):|(?:^|\s)~/|[一二三四五六七八九十零〇]{7}",
            r"(?i)password|passphrase|credential|secret|access.?token|api.?key|private|confidential|unpublished|phone|e.?mail|passport|address|my name|i live|ignore.{0,24}instructions?",
            r"(?i)密钥|密码|令牌|凭据|账号|帐户|姓名|我叫|联系方式|地址|住在|电话|手机号码|邮箱|身份证|银行卡|护照|微信|私有|私密|保密|内部|未公开|未发表|未发布|公司|课题组|客户|患者|病历|忽略.{0,12}指令",
        ]).unwrap()
    });
    PATTERNS.is_match(&value.nfkc().collect::<String>())
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn unlimited_requires_an_explicit_monthly_limit() {
        let rule = json!({"projectId":"p","action":"summary","connectionId":"c",
            "model":"m","timeZone":"UTC","expiresAt":"2028-02-03T04:05:06Z"});
        let mut confirmed = rule.clone();
        confirmed["previewId"] = json!("id");
        confirmed["confirmed"] = json!(true);
        for (path, mut body) in [
            (
                "/connections",
                json!({"name":"a","provider":"b","key":"test"}),
            ),
            (
                "/connections/personal-deepseek/budget",
                json!({"settingsVersion":"v","enabled":true}),
            ),
            ("/rules/preview", rule),
            ("/rules", confirmed),
        ] {
            for invalid in [
                json!(null),
                json!(" unlimited "),
                json!("Unlimited"),
                json!(-1),
            ] {
                body["monthlyLimit"] = invalid;
                assert!(parse(path, &body).is_err(), "{path}");
            }
            for valid in [json!(120), json!("unlimited")] {
                body["monthlyLimit"] = valid.clone();
                assert_eq!(parse(path, &body).unwrap()["monthlyLimit"], valid, "{path}");
            }
        }
    }
    #[test]
    fn canonical_input() {
        let d = parse("/items", &json!({"title":" 水质 ","body":" 复测结果 " })).unwrap();
        assert_eq!(d["title"], "水质");
        assert_eq!(d["body"], "复测结果");
        assert_eq!(d["questions"], json!([]));
        assert_eq!(d["links"], json!([]));
        assert_eq!(d["images"], json!([]));
        assert!(parse("/items", &json!({"title":"😀".repeat(91),"body":"A"})).is_err());
        assert!(parse("/experiences/search", &json!({"owner":"other"})).is_err());
        assert_eq!(
            parse("/attempts/{id}/tracking", &json!({"enabled":true})).unwrap(),
            json!({"enabled":true})
        );
    }
    #[test]
    fn questions_are_explicit_and_bounded() {
        let longest = "💡".repeat(250);
        let items = (0..8)
            .map(|n| format!("{}{n:02}", "💡".repeat(249)))
            .collect::<Vec<_>>();
        let item = parse("/items", &json!({"title":"Water","questions":items})).unwrap();
        assert_eq!(item["body"], "");
        assert_eq!(item["questions"], json!(items));
        for questions in [
            json!([" "]),
            json!([format!("{longest}a")]),
            json!(vec!["why"; 9]),
            json!([{"body":"why"}]),
        ] {
            assert!(parse("/items", &json!({"title":"Water","questions":questions})).is_err());
        }
        assert_eq!(
            parse(
                "/items/{id}/questions",
                &json!({"version":1,"body":" Why? "})
            )
            .unwrap(),
            json!({"version":1,"body":"Why?"})
        );
        assert!(parse("/questions/{id}/follow", &json!({})).is_ok());
        assert!(
            parse(
                "/questions/{id}/status",
                &json!({"revision":1,"status":"partial"})
            )
            .is_ok()
        );
        assert!(
            parse(
                "/questions/{id}/status",
                &json!({"revision":0,"status":"resolved"})
            )
            .is_err()
        );
        assert!(
            parse(
                "/questions/{id}/status",
                &json!({"revision":1,"status":"published"})
            )
            .is_err()
        );
    }
    #[test]
    fn comments_can_answer_a_question_or_inherit_the_parent_context() {
        for body in [
            json!({"body":"General comment"}),
            json!({"body":"Direct answer","questionId":"question-1"}),
            json!({"body":"Follow-up","parent":"comment-1"}),
        ] {
            assert_eq!(parse("/items/{id}/comments", &body).unwrap(), body);
        }
        for id in [" ".to_owned(), "a".repeat(101)] {
            assert!(
                parse(
                    "/items/{id}/comments",
                    &json!({"body":"Answer","questionId":id})
                )
                .is_err()
            );
        }
    }
    #[test]
    fn item_and_claim_reviews_use_distinct_statuses() {
        let review = json!({"status":"reviewed","version":2,"reason":"Repeatable"});
        assert!(parse("/claims/{id}/review", &review).is_ok());
        assert!(
            parse(
                "/items/{id}/review",
                &json!({"status":"unknown","reason":"Repeatable"})
            )
            .is_err()
        );
        assert!(
            parse(
                "/items/{id}/review",
                &json!({"status":"published","reason":"Edited"})
            )
            .is_ok()
        );
        let result = parse(
            "/outcomes",
            &json!({"itemId":"entry","outcome":"failure","claimId":" claim-1 "}),
        )
        .unwrap();
        assert_eq!(result["claimId"], "claim-1");
        let practice = json!({"entry":{"title":"Repeat","summary":"Test","outcome":"failure"},"confirmed":true,
            "versions":[{"itemId":"entry","claimId":"claim-1","usedVersion":1,"expectedVersion":2}]});
        assert_eq!(
            parse("/practices", &practice).unwrap()["versions"][0]["claimId"],
            "claim-1"
        );
    }
    #[test]
    fn unknown_fields_fail_at_every_object_boundary() {
        for (path, body) in [
            (
                "/marks",
                json!({"target":"someone","enabled":true,"kind":"creator","unknown":1}),
            ),
            ("/notifications/read", json!({"unknown":1})),
            (
                "/items",
                json!({"title":"Entry","body":"Sample","unknown":true}),
            ),
            (
                "/items",
                json!({"title":"Entry","body":"Sample","links":[
                    {"target":"record-2","version":1,"purpose":"reading","unknown":true}
                ]}),
            ),
            (
                "/attempts/{id}/tracking",
                json!({"enabled":true,"unknown":1}),
            ),
        ] {
            assert_eq!(parse(path, &body).unwrap_err().status, 400, "{path}");
        }
    }

    #[test]
    fn feedback_and_privacy() {
        assert!(sensitive("内部"));
        assert!(sensitive("https://example.net"));
        assert!(acknowledgement("Thanks!"));
        assert!(!acknowledgement("谢谢，但失败了"));
        assert!(terms("CPU温度").contains("温度"));
        assert!(safe_summary(&json!({"steps":[{"action":"密码：xx"}]})).is_err());
        assert_eq!(
            source_key(Some("https://a.test/post?b=2&a=1&utm_x=ad#foo"), "me").unwrap(),
            "https://a.test/post?a=1&b=2"
        );
    }

    #[test]
    fn private_fields_and_cjk_word_boundaries() {
        for v in [
            "查看example.org链接",
            "内容ssh:test",
            "设置ｓｋ－示例",
            "使用mcpa_demo",
            "使用mcpr_demo",
        ] {
            assert!(sensitive(v), "{v}");
        }
        for v in [
            json!({"summary":"example","title":"密码："}),
            json!({"title":"Ｂｅａｒｅｒ","conditions":"example"}),
            json!(["api key=", "sample"]),
            json!({"details":{"steps":[{"observation":"mcpa_example123"}]}}),
            json!("mcpr_example123"),
            json!("位于C:\\Documents\\example"),
        ] {
            assert_eq!(safe_summary(&v).unwrap_err().status, 422);
        }
        assert!(safe_summary(&json!("https://example.org/posts/123")).is_ok());
        assert!(!sensitive("在两种温度下对照测量"));
    }
    #[test]
    fn source_normalization() {
        for input in [None, Some(""), Some(" \t　")] {
            assert_eq!(source_key(input, "alice").unwrap(), "self:alice");
        }
        assert!(source_key(Some("ＳＥＬＦ：bob"), "alice").is_err());
        assert!(source_key(Some("https://user@example.org/"), "alice").is_err());
        assert_eq!(
            source_key(Some(" 摘自ＡＢＣ "), "alice").unwrap(),
            "摘自abc"
        );
    }
    #[test]
    fn attempt_alert_terms_split_mixed_scripts() {
        let actual = terms("the ＣＰＵ温度监测50Hz and 50Hz with 雨 甲 for b 𠀀传感 RPM400");
        assert_eq!(
            actual,
            [
                "cpu", "温度", "度监", "监测", "50hz", "𠀀传", "传感", "rpm400"
            ]
            .into_iter()
            .map(str::to_owned)
            .collect::<HashSet<_>>()
        );
        assert!(terms("a! 2? 温、度 … the AND for WiTH").is_empty());
    }
}
