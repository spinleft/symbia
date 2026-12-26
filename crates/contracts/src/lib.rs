use serde::{Deserialize, Serialize};
use serde_json::Value;
use std::{collections::HashMap, sync::LazyLock};

pub static SPEC: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../openapi.json")).expect("checked protocol snapshot")
});

fn resolve(method: &str, path: &str) -> Option<(String, String)> {
    let paths = SPEC["paths"].as_object()?;
    // Braces identify OpenAPI placeholders, never a concrete client route.
    if path.contains(['{', '}']) {
        return None;
    }
    if paths.get(path).is_some_and(|v| v.get(method).is_some()) {
        return Some((path.into(), String::new()));
    }
    let parts: Vec<_> = path.split('/').collect();
    for (template, methods) in paths {
        if methods.get(method).is_none() || template.split('/').count() != parts.len() {
            continue;
        }
        let mut id = None;
        if template.split('/').zip(&parts).all(|(a, &b)| {
            if a.starts_with('{') && !b.is_empty() {
                id = Some(b.to_owned());
                true
            } else {
                a == b
            }
        }) {
            return Some((template.clone(), id.unwrap_or_default()));
        }
    }
    None
}

/// Both the HTTP dispatcher and direct public reads use the same operation
/// parameters. A path parameter never authorizes a query parameter.
pub fn route(
    method: &str,
    path: &str,
    params: &HashMap<String, String>,
) -> Result<(String, String)> {
    let (template, target) = resolve(method, path).ok_or_else(|| Problem::new(404, "Not found"))?;
    let fields = SPEC["paths"][&template][method]["parameters"]
        .as_array()
        .map(Vec::as_slice)
        .unwrap_or_default();
    for (key, value) in params {
        let field = fields
            .iter()
            .find(|p| p["in"] == "query" && p["name"].as_str() == Some(key.as_str()))
            .ok_or_else(Problem::invalid)?;
        let schema = &field["schema"];
        if schema["type"] == "string" {
            let length = value.encode_utf16().count() as u64;
            if schema["minLength"].as_u64().is_some_and(|min| length < min)
                || schema["maxLength"].as_u64().is_some_and(|max| length > max)
                || schema["enum"]
                    .as_array()
                    .is_some_and(|options| !options.iter().any(|v| v == value.as_str()))
            {
                return Err(Problem::invalid());
            }
        }
    }
    if fields.iter().any(|p| {
        p["in"] == "query"
            && p["required"] == true
            && !params.contains_key(p["name"].as_str().unwrap_or_default())
    }) {
        return Err(Problem::invalid());
    }
    Ok((template, target))
}

#[derive(Debug, Clone, PartialEq, Eq, thiserror::Error)]
#[error("{status}: {message}")]
pub struct Problem {
    pub status: u16,
    pub message: String,
}
impl Problem {
    pub fn new(status: u16, message: impl Into<String>) -> Self {
        Self {
            status,
            message: message.into(),
        }
    }
    pub fn invalid() -> Self {
        Self::new(400, "Invalid request")
    }
    pub fn unavailable() -> Self {
        Self::new(503, "Service unavailable")
    }
}

#[cfg(feature = "sqlx")]
impl From<sqlx::Error> for Problem {
    fn from(e: sqlx::Error) -> Self {
        // Never log SQL parameters, constraint values or queries.
        if let Some(err) = e.as_database_error() {
            eprintln!("Postgres error code {:?}", err.code());
        }
        Self::new(500, "Service unavailable")
    }
}
#[cfg(feature = "axum")]
impl axum::response::IntoResponse for Problem {
    fn into_response(self) -> axum::response::Response {
        let status = axum::http::StatusCode::from_u16(self.status)
            .unwrap_or(axum::http::StatusCode::INTERNAL_SERVER_ERROR);
        (
            status,
            axum::Json(serde_json::json!({"error":self.message})),
        )
            .into_response()
    }
}

pub type Result<T> = std::result::Result<T, Problem>;
#[derive(Debug, Clone, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase")]
pub struct VersionRef {
    pub item_id: String,
    pub version: i32,
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn routes_require_concrete_targets() {
        for path in ["/items/{id}", "/items/", "/items/demo/other"] {
            assert!(resolve("get", path).is_none());
        }
        assert_eq!(
            resolve("get", "/items/record-2"),
            Some(("/items/{id}".into(), "record-2".into()))
        );
        assert!(resolve("get", "/attempts/mode").is_some());
        for path in [
            "/items/item-1/questions",
            "/questions/q-1/status",
            "/questions/q-1/follow",
            "/claims/c-1/review",
        ] {
            assert!(resolve("post", path).is_some(), "{path}");
        }
    }

    #[test]
    fn request_objects_declare_their_fields() {
        fn visit(schema: &Value, path: &str) {
            if let Some(properties) = schema["properties"].as_object() {
                assert_eq!(schema["additionalProperties"], false, "{path}");
                for child in properties.values() {
                    visit(child, path);
                }
            }
            if let Some(item) = schema.get("items") {
                visit(item, path);
            }
            for key in ["oneOf", "anyOf"] {
                if let Some(alternatives) = schema[key].as_array() {
                    for child in alternatives {
                        visit(child, path);
                    }
                }
            }
        }
        for (path, verbs) in SPEC["paths"].as_object().unwrap() {
            if let Some(post) = verbs.get("post") {
                let schema = &post["requestBody"]["content"]["application/json"]["schema"];
                assert!(schema.is_object(), "{path}");
                visit(schema, path);
            }
        }
    }

    #[test]
    fn question_search_checks_text_and_status() {
        let mut params = HashMap::from([("q".to_owned(), "🌳".repeat(120))]);
        assert!(route("get", "/questions", &params).is_ok());
        params.insert("q".into(), "🌳".repeat(121));
        assert_eq!(route("get", "/questions", &params).unwrap_err().status, 400);
        params.clear();
        params.insert("status".into(), "partial".into());
        assert!(route("get", "/questions", &params).is_ok());
        params.insert("status".into(), "published".into());
        assert_eq!(route("get", "/questions", &params).unwrap_err().status, 400);
    }

    #[test]
    fn only_declared_query_names_are_accepted() {
        let mut query = HashMap::from([("limit".into(), "20".into())]);
        assert_eq!(route("get", "/feed", &query).unwrap().0, "/feed");
        assert!(route("get", "/questions", &query).is_ok());
        assert_eq!(route("get", "/items", &query).unwrap_err().status, 400);
        assert_eq!(route("post", "/items", &query).unwrap_err().status, 400);
        query.clear();
        assert_eq!(route("get", "/search", &query).unwrap_err().status, 400);
        query.insert("q".into(), "test".into());
        assert!(route("get", "/search", &query).is_ok());
        query.insert("unknown".into(), "value".into());
        assert_eq!(route("get", "/search", &query).unwrap_err().status, 400);
        query.clear();
        query.insert("id".into(), "record-2".into());
        assert_eq!(
            route("get", "/items/record-2", &query).unwrap_err().status,
            400
        );
        query.clear();
        query.insert("backlinkCursor".into(), "reading:record-2".into());
        assert!(route("get", "/items/record-2", &query).is_ok());
    }
}
