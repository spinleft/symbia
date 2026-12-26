//! Ephemeral proof that a chosen search string reached this server.
//! It conveys no identity or permissions and is never used for authorization.
use super::*;

const LIFETIME: Duration = Duration::from_secs(180);
const CAPACITY: usize = 4096;

struct Probe {
    expires: Instant,
    seen: bool,
}

#[derive(Default)]
pub(super) struct Probes(HashMap<u128, Probe>);

impl Probes {
    fn status(&mut self, code: u128, register: bool, now: Instant) -> Result<&'static str> {
        if register {
            self.0.retain(|_, entry| now < entry.expires);
            check(
                self.0.len() < CAPACITY || self.0.contains_key(&code),
                429,
                "Too many connection checks",
            )?;
            self.0.entry(code).or_insert(Probe {
                expires: now + LIFETIME,
                seen: false,
            });
        }
        match self.0.get(&code) {
            Some(entry) if now < entry.expires => Ok(if entry.seen { "seen" } else { "waiting" }),
            _ => {
                self.0.remove(&code);
                Ok("expired")
            }
        }
    }

    fn mark(&mut self, code: u128, now: Instant) {
        if let Some(entry) = self.0.get_mut(&code)
            && now < entry.expires
        {
            entry.seen = true;
        }
    }
}

fn parse(code: &str) -> Option<u128> {
    if code.len() != 32
        || !code
            .bytes()
            .all(|c| c.is_ascii_hexdigit() && !c.is_ascii_uppercase())
    {
        return None;
    }
    u128::from_str_radix(code, 16).ok()
}

pub(super) fn observe(site: &Site, query: &str) {
    // Never lock, allocate or retain ordinary queries. A failed diagnostic
    // must also have no impact on the search itself.
    if let Some(code) = query.strip_prefix("symbia-check-").and_then(parse)
        && let Ok(mut probes) = site.probes.lock()
    {
        probes.mark(code, Instant::now());
    }
}

#[derive(serde::Deserialize)]
#[serde(deny_unknown_fields)]
struct Registration {
    code: String,
}

pub(super) async fn probe(site: &Site, req: Request) -> Result<Response> {
    check(!site.readonly, 404, "Not found")?;
    let (parts, body) = req.into_parts();
    let register = parts.method == Method::POST;
    let code = match parts.method {
        Method::POST => {
            check(parts.uri.query().is_none(), 400, "Invalid request")?;
            let bytes = axum::body::to_bytes(body, 256)
                .await
                .map_err(|_| Problem::invalid())?;
            let data: Registration =
                serde_json::from_slice(&bytes).map_err(|_| Problem::invalid())?;
            parse(&data.code)
        }
        Method::GET => parts
            .uri
            .query()
            .and_then(|s| s.strip_prefix("code="))
            .and_then(parse),
        _ => return Err(Problem::new(405, "Method not allowed")),
    }
    .ok_or_else(Problem::invalid)?;
    let status = site
        .probes
        .lock()
        .map_err(|_| Problem::unavailable())?
        .status(code, register, Instant::now())?;
    Ok(Json(json!({"status":status})).into_response())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_exact_random_code_format_is_accepted() {
        let code = "0123456789abcdef0123456789abcdef";
        assert_eq!(parse(code), Some(0x0123456789abcdef0123456789abcdef));
        for bad in [
            &code[1..],
            &code.to_uppercase(),
            &format!("+{}", &code[1..]),
            &format!("{code}&code={code}"),
        ] {
            assert!(parse(bad).is_none());
        }
    }

    #[test]
    fn observations_are_isolated_and_retries_cannot_extend_or_clear_a_receipt() {
        let mut probes = Probes::default();
        let start = Instant::now();
        let end = start + LIFETIME;
        probes.mark(1, start);
        assert_eq!(probes.status(1, false, start).unwrap(), "expired");
        assert!(probes.0.is_empty());
        assert_eq!(probes.status(1, true, start).unwrap(), "waiting");
        assert_eq!(probes.status(2, true, start).unwrap(), "waiting");
        probes.mark(1, start);
        assert_eq!(
            probes
                .status(1, true, end - Duration::from_secs(1))
                .unwrap(),
            "seen"
        );
        assert_eq!(probes.status(2, false, start).unwrap(), "waiting");
        probes.mark(2, end);
        assert_eq!(probes.status(2, false, end).unwrap(), "expired");
        assert_eq!(probes.status(1, false, end).unwrap(), "expired");
        assert!(probes.0.is_empty());
    }

    #[test]
    fn capacity_preserves_live_checks_and_expired_slots_can_be_reused() {
        let now = Instant::now();
        let mut probes = Probes::default();
        for code in 0..CAPACITY as u128 {
            probes.0.insert(
                code,
                Probe {
                    expires: now + LIFETIME,
                    seen: false,
                },
            );
        }
        assert_eq!(probes.status(0, true, now).unwrap(), "waiting");
        assert_eq!(probes.status(u128::MAX, true, now).unwrap_err().status, 429);
        assert_eq!(
            probes.status(u128::MAX, true, now + LIFETIME).unwrap(),
            "waiting"
        );
        assert_eq!(probes.0.len(), 1);
    }
}
