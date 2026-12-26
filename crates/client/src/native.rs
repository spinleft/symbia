//! Desktop-only capability transport. Bearer values and the proof verifier are
//! private to this module. Neither is logged, persisted or passed to a browser.
use super::Endpoint;
use base64::{Engine, engine::general_purpose::URL_SAFE_NO_PAD};
use rand::{RngCore, rngs::OsRng};
use serde::{Deserialize, Serialize, de::DeserializeOwned};
use serde_json::json;
use sha2::{Digest, Sha256};
use std::{
    sync::Arc,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use tokio::{
    io::{AsyncReadExt, AsyncWriteExt},
    net::{TcpListener, TcpStream},
    time::timeout,
};

#[derive(Debug, Clone, Copy, Eq, PartialEq)]
pub enum Error {
    Disabled,
    Denied,
    Conflict,
    Offline,
    Invalid,
    Timeout,
    RateLimited,
}
type Result<T> = std::result::Result<T, Error>;
fn random() -> String {
    let mut data = [0u8; 32];
    OsRng.fill_bytes(&mut data);
    URL_SAFE_NO_PAD.encode(data)
}
fn nonce(s: &str) -> bool {
    s.len() == 43
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}
fn identifier(s: &str) -> bool {
    (1..=100).contains(&s.len())
        && s.bytes()
            .all(|b| b.is_ascii_alphanumeric() || matches!(b, b'_' | b'-'))
}

#[derive(Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Connection {
    pub id: String,
    pub owner: String,
    pub can_record: bool,
    pub expires_at: u64,
}
impl Connection {
    pub fn remaining(&self) -> u64 {
        self.expires_at.saturating_sub(
            SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .unwrap_or_default()
                .as_secs(),
        )
    }
}
#[derive(Deserialize, Clone, Serialize)]
pub struct Step {
    pub action: String,
    #[serde(default)]
    pub observation: String,
}
#[derive(Deserialize, Clone)]
#[serde(rename_all = "camelCase")]
pub struct Attempt {
    pub id: String,
    pub item_id: String,
    pub used_version: u32,
    pub current_version: Option<u32>,
    pub revision: u32,
    pub title: String,
    pub status: String,
    pub expected: String,
    pub control: String,
    pub conditions: String,
    pub used_conditions: String,
    pub used_body: String,
    pub steps: Vec<Step>,
    pub outcome: Option<String>,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Attempts {
    pub attempts: Vec<Attempt>,
    pub next_offset: Option<u32>,
}
#[derive(Deserialize)]
pub struct Saved {
    pub id: String,
    pub revision: u32,
}
#[derive(Deserialize)]
struct Created {
    request: String,
}
#[derive(Deserialize)]
struct Issued {
    access: String,
    connection: Connection,
}

async fn response<T: DeserializeOwned>(request: reqwest::RequestBuilder) -> Result<T> {
    let res = request.send().await.map_err(|_| Error::Offline)?;
    match res.status().as_u16() {
        200 => res.json().await.map_err(|_| Error::Invalid),
        401 | 403 => Err(Error::Denied),
        404 => Err(Error::Disabled),
        409 => Err(Error::Conflict),
        429 => Err(Error::RateLimited),
        500.. => Err(Error::Offline),
        _ => Err(Error::Invalid),
    }
}

pub struct Pairing {
    site: Endpoint,
    verifier: String,
    request: String,
    listener: TcpListener,
}
impl Pairing {
    pub async fn start(site: Endpoint) -> Result<Self> {
        // Cookies are host-wide, not port-wide. Keep a local demo site's
        // browser session away from the callback listener as well.
        let ip = if site.origin.host_str() == Some("127.0.0.1") {
            [127, 0, 0, 2]
        } else {
            [127, 0, 0, 1]
        };
        let listener = TcpListener::bind((std::net::Ipv4Addr::from(ip), 0))
            .await
            .map_err(|_| Error::Offline)?;
        let address = listener.local_addr().map_err(|_| Error::Offline)?;
        let verifier = random();
        let challenge = URL_SAFE_NO_PAD.encode(Sha256::digest(verifier.as_bytes()));
        let issued:Created=response(site.http.post(site.absolute("/desktop/request").ok_or(Error::Invalid)?)
            .json(&json!({"callback":format!("http://{address}/symbia-callback"),"challenge":challenge}))).await?;
        if !nonce(&issued.request) {
            return Err(Error::Invalid);
        }
        Ok(Self {
            site,
            listener,
            verifier,
            request: issued.request,
        })
    }
    pub fn approval_url(&self) -> String {
        // Always derive from the configured site. Ignore any external redirect URL.
        self.site
            .absolute(&format!("/desktop/authorize/{}", self.request))
            .unwrap()
    }
    pub fn comparison(&self) -> &str {
        &self.request[..8]
    }
    pub async fn finish(self) -> Result<Session> {
        timeout(Duration::from_secs(180), self.accept())
            .await
            .map_err(|_| Error::Timeout)?
    }
    async fn accept(self) -> Result<Session> {
        let address = self
            .listener
            .local_addr()
            .map_err(|_| Error::Offline)?
            .to_string();
        loop {
            let (mut socket, addr) = self.listener.accept().await.map_err(|_| Error::Offline)?;
            if !addr.ip().is_loopback() {
                continue;
            }
            let Ok(Some(code)) =
                timeout(Duration::from_secs(3), reference(&mut socket, &address)).await
            else {
                continue;
            };
            let reply: Result<Issued> = response(
                self.site
                    .http
                    .post(
                        self.site
                            .absolute("/desktop/exchange")
                            .ok_or(Error::Invalid)?,
                    )
                    .json(&json!({"reference":code,"verifier":self.verifier})),
            )
            .await;
            let (status, message) = if reply.is_ok() {
                (
                    "200 OK",
                    "已连接。请返回共栖桌面窗口。Connected. Return to the desktop app.",
                )
            } else {
                (
                    "400 Bad Request",
                    "未能连接。请返回桌面窗口。Connection failed.",
                )
            };
            let bytes = format!(
                "HTTP/1.1 {status}\r\nContent-Type: text/plain; charset=utf-8\r\nCache-Control: no-store\r\nReferrer-Policy: no-referrer\r\nContent-Security-Policy: default-src 'none'\r\nConnection: close\r\nContent-Length: {}\r\n\r\n{message}",
                message.len()
            );
            let _ = socket.write_all(bytes.as_bytes()).await;
            let _ = socket.shutdown().await;
            let issued = match reply {
                Err(Error::Denied) => continue,
                other => other?,
            };
            if !issued.access.strip_prefix("symd_").is_some_and(nonce)
                || !nonce(&issued.connection.id)
                || !identifier(&issued.connection.owner)
                || issued.connection.remaining() == 0
            {
                return Err(Error::Invalid);
            }
            return Ok(Session {
                site: self.site,
                access: issued.access.into(),
                connection: issued.connection,
            });
        }
    }
}
async fn reference(socket: &mut TcpStream, address: &str) -> Option<String> {
    let mut bytes = [0u8; 8192];
    let mut read = 0;
    while read < bytes.len() {
        let len = socket.read(&mut bytes[read..]).await.ok()?;
        if len == 0 {
            return None;
        }
        read += len;
        if bytes[..read].windows(4).any(|v| v == b"\r\n\r\n") {
            return parse_redirect(std::str::from_utf8(&bytes[..read]).ok()?, address);
        }
    }
    None
}
fn parse_redirect(http: &str, address: &str) -> Option<String> {
    let mut lines = http.strip_suffix("\r\n\r\n")?.split("\r\n");
    let code = lines
        .next()?
        .strip_prefix("GET /symbia-callback?ref=")?
        .strip_suffix(" HTTP/1.1")?;
    if !nonce(code) {
        return None;
    }
    let mut valid_host = false;
    for line in lines {
        let (name, value) = line.split_once(':')?;
        if name.eq_ignore_ascii_case("host") {
            if valid_host || value.trim() != address {
                return None;
            }
            valid_host = true;
        }
    }
    valid_host.then(|| code.to_string())
}

#[derive(Clone)]
pub struct Session {
    site: Endpoint,
    access: Arc<str>,
    connection: Connection,
}
impl Session {
    pub fn connection(&self) -> &Connection {
        &self.connection
    }
    fn request(&self, path: &str) -> Result<reqwest::RequestBuilder> {
        let url = self.site.absolute(path).ok_or(Error::Invalid)?;
        let req = if path == "/desktop/status" {
            self.site.http.get(url)
        } else {
            self.site.http.post(url)
        };
        Ok(req.bearer_auth(self.access.as_ref()))
    }
    pub async fn status(&self) -> Result<Connection> {
        let grant: Connection = response(self.request("/desktop/status")?).await?;
        if grant.id != self.connection.id
            || grant.owner != self.connection.owner
            || grant.remaining() == 0
            || grant.expires_at != self.connection.expires_at
        {
            return Err(Error::Denied);
        }
        Ok(grant)
    }
    pub async fn attempts(&self, offset: u32) -> Result<Attempts> {
        response(
            self.request("/desktop/attempts/search")?
                .json(&json!({"offset":offset})),
        )
        .await
    }
    pub async fn record(&self, change: &Record) -> Result<Saved> {
        let info = self.status().await?;
        if info.id != change.grant || !info.can_record {
            return Err(Error::Denied);
        }
        response(
            self.request(&format!("/desktop/attempts/{}/record", change.id))?
                .header("idempotency-key", &change.key)
                .json(&change.body),
        )
        .await
    }
    pub async fn disconnect(&self) -> Result<()> {
        response::<serde_json::Value>(self.request("/desktop/disconnect")?.json(&json!({})))
            .await?;
        Ok(())
    }
    /// Each user-confirmed revision gets one key. Retries use the same Record.
    pub fn append(
        &self,
        attempt: &Attempt,
        action: &str,
        observation: &str,
        outcome: Option<&str>,
    ) -> Result<Record> {
        let action = action.trim();
        let observation = observation.trim();
        if !identifier(&attempt.id)
            || attempt.revision == 0
            || attempt.status == "cancelled"
            || (action.is_empty() && (!observation.is_empty() || outcome.is_none()))
            || action.encode_utf16().count() > 500
            || observation.encode_utf16().count() > 500
        {
            return Err(Error::Invalid);
        }
        let mut body = json!({"expectedRevision":attempt.revision});
        if !action.is_empty() {
            if attempt.steps.len() >= 8 {
                return Err(Error::Invalid);
            }
            let mut steps = attempt.steps.clone();
            steps.push(Step {
                action: action.to_owned(),
                observation: observation.to_owned(),
            });
            body["steps"] = json!(steps);
        }
        if let Some(outcome) = outcome {
            if !matches!(outcome, "unverified" | "success" | "partial" | "failure") {
                return Err(Error::Invalid);
            }
            body["outcome"] = json!(outcome);
        }
        Ok(Record {
            id: attempt.id.clone(),
            grant: self.connection.id.clone(),
            body,
            key: random(),
        })
    }
}
#[derive(Clone)]
pub struct Record {
    grant: String,
    id: String,
    key: String,
    body: serde_json::Value,
}

#[cfg(test)]
#[path = "native_tests.rs"]
mod native_tests;

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn callback_accepts_one_reference_on_the_bound_socket() {
        let code = random();
        let raw =
            format!("GET /symbia-callback?ref={code} HTTP/1.1\r\nHost: 127.0.0.1:45678\r\n\r\n");
        let address = "127.0.0.1:45678";
        assert_eq!(parse_redirect(&raw, address), Some(code));
        assert!(parse_redirect(&raw, "127.0.0.1:40001").is_none());
        assert!(parse_redirect(&raw.replace("ref=", "other=x&ref="), address).is_none());
        assert!(parse_redirect(&raw.replace("127.0.0.1", "localhost"), address).is_none());
    }
}
