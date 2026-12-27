//! Text and JSON projections used by search and recommendations.
use pulldown_cmark::{Event, Parser};
use serde_json::Value;

pub(crate) fn raw<'a>(v: &'a Value, k: &str) -> &'a str {
    v[k].as_str().unwrap_or("")
}

pub(crate) fn array<'a>(v: &'a Value, k: &str) -> &'a [Value] {
    v[k].as_array().map(Vec::as_slice).unwrap_or_default()
}

// The editor reserves the final Markdown reference for the cover choice.
fn without_cover(text: &str) -> &str {
    let trimmed = text
        .strip_suffix("\r\n")
        .or_else(|| text.strip_suffix(['\n', '\r']))
        .unwrap_or(text)
        .trim_end_matches([' ', '\t']);
    let Some(body) = trimmed
        .strip_suffix("[symbia-cover]: attachment:0")
        .or_else(|| trimmed.strip_suffix("[symbia-cover]: attachment:1"))
    else {
        return text;
    };
    if body.is_empty()
        || body.ends_with("\n\n")
        || body.ends_with("\r\n\r\n")
        || body.ends_with("\r\r")
    {
        body
    } else {
        text
    }
}

pub(crate) fn body_text(post: &Value, max_bytes: usize) -> String {
    let mut text = String::new();
    let body = without_cover(raw(post, "body"));
    for event in Parser::new(body) {
        match event {
            Event::Text(s) | Event::Code(s) => text.push_str(&s),
            Event::SoftBreak | Event::HardBreak | Event::End(_) => text.push(' '),
            _ => continue,
        }
        if text.len() > max_bytes {
            break;
        }
    }
    text
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn search_omits_only_an_explicit_trailing_cover_setting() {
        let marker = "[symbia-cover]: attachment:1";
        assert_eq!(without_cover(&format!("正文\n\n{marker}\n")), "正文\n\n");
        assert_eq!(
            without_cover("正文\r\n\r\n[symbia-cover]: attachment:0"),
            "正文\r\n\r\n"
        );
        let literal = format!("解释 {marker}");
        assert_eq!(without_cover(&literal), literal);
    }
}
