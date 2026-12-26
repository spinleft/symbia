//! Local Qoder plugins use conventional root paths for both MCP and skills.
use serde_json::json;

pub(super) fn add(files: &mut super::Files, id: &str, url: &str) {
    let server = match id {
        "qoder-cli" => json!({"type":"http","url":url}),
        // The IDE plugin format discovers the transport from the remote URL.
        "qoder-ide" => json!({"url":url}),
        _ => return,
    };
    let description =
        "Search Symbia, recall or save authorized lessons and draft contributions for review.";
    let prefix = "plugin/";
    let manifest = json!({
        "name":"symbia",
        "displayName":"Symbia · 共栖",
        "version":crate::release::VERSION,
        "description":description
    });
    let config = json!({"mcpServers":{"symbia":server}});
    files.add(
        format!("{prefix}.qoder-plugin/plugin.json"),
        format!("{manifest:#}\n"),
    );
    files.add(format!("{prefix}.mcp.json"), format!("{config:#}\n"));
    files.skills(prefix);
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::clients::{Files, SKILLS};
    use serde_json::Value;

    #[test]
    fn local_plugins_bundle_one_server_and_all_skills() {
        for id in ["qoder-cli", "qoder-ide"] {
            let url = "https://community.example.org/mcp";
            let mut files = Files::default();
            add(&mut files, id, url);
            assert_eq!(files.0.len(), SKILLS.len() + 2);
            let read = |name: &str| {
                let key = format!("plugin/{name}");
                &files.0.iter().find(|(p, _)| p == &key).unwrap().1
            };
            let manifest: Value =
                serde_json::from_slice(read(".qoder-plugin/plugin.json")).unwrap();
            assert_eq!(manifest["name"], "symbia");
            let config: Value = serde_json::from_slice(read(".mcp.json")).unwrap();
            let mut server = json!({"url":url});
            if id == "qoder-cli" {
                server["type"] = json!("http");
            }
            assert_eq!(config, json!({"mcpServers":{"symbia":server}}));
            for (name, body) in SKILLS {
                assert_eq!(read(&format!("skills/{name}/SKILL.md")), body.as_bytes());
            }
        }
        let mut files = Files::default();
        add(&mut files, "codex", "https://symbia.example/mcp");
        assert!(files.0.is_empty());
    }
}
