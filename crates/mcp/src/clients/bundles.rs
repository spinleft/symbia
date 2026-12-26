//! Remote-only marketplace packages. All files live in one marketplace. Neither plugin needs a local binary or a startup hook.
use super::Files;
use serde_json::json;

const CODEX_MANIFEST: &str = include_str!("../../../../plugins/symbia/.codex-plugin/plugin.json");

pub(super) fn add(files: &mut Files, id: &str, url: &str) {
    if !matches!(id, "codex" | "claude-code") {
        return;
    }
    let root = "marketplace";
    let plugin = format!("{root}/plugins/symbia");
    let name = "symbia-remote";
    let mcp = if id == "codex" {
        let catalog = json!({
            "name":name,
            "plugins":[{
                "name":"symbia",
                "source":{"source":"local","path":"./plugins/symbia"},
                "policy":{"installation":"AVAILABLE","authentication":"ON_INSTALL"},
                "category":"Productivity"
            }]
        });
        files.add(
            format!("{root}/.agents/plugins/marketplace.json"),
            format!("{catalog:#}\n"),
        );
        files.add(
            format!("{plugin}/.codex-plugin/plugin.json"),
            CODEX_MANIFEST,
        );
        let servers = json!({"mcpServers":{"symbia":{"url":url}}});
        format!("{servers:#}\n")
    } else {
        let catalog = json!({
            "name":name,
            "owner":{"name":"Symbia"},
            "plugins":[{"name":"symbia","source":"./plugins/symbia"}]
        });
        let manifest = json!({
            "name":"symbia",
            "version":crate::release::VERSION,
            "description":"Search Symbia and use personal experience and drafting tools when authorized."
        });
        files.add(
            format!("{root}/.claude-plugin/marketplace.json"),
            format!("{catalog:#}\n"),
        );
        files.add(
            format!("{plugin}/.claude-plugin/plugin.json"),
            format!("{manifest:#}\n"),
        );
        // Claude Code discovers .mcp.json and skills/ at the plugin root.
        super::config(id, url)
    };
    files.add(format!("{plugin}/.mcp.json"), mcp);
    files.skills(&format!("{plugin}/"));
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::Value;

    #[test]
    fn each_marketplace_is_self_contained() {
        for id in ["codex", "claude-code"] {
            let url = "https://community.example.org/mcp";
            let mut files = Files::default();
            add(&mut files, id, url);
            let root = "marketplace/";
            let read = |name: &str| {
                let entry = files.0.iter().find(|(p, _)| p == &format!("{root}{name}"));
                entry.unwrap().1.as_slice()
            };
            let parse = |name: &str| serde_json::from_slice::<Value>(read(name)).unwrap();
            let codex = id == "codex";
            let catalog = parse(if codex {
                ".agents/plugins/marketplace.json"
            } else {
                ".claude-plugin/marketplace.json"
            });
            assert_eq!(catalog["name"], "symbia-remote");
            let source = &catalog["plugins"][0]["source"];
            assert_eq!(
                if codex { &source["path"] } else { source },
                "./plugins/symbia"
            );
            let manifest = parse(if codex {
                "plugins/symbia/.codex-plugin/plugin.json"
            } else {
                "plugins/symbia/.claude-plugin/plugin.json"
            });
            assert_eq!(manifest["name"], "symbia");
            assert_eq!(manifest["version"], crate::release::VERSION);
            assert!(manifest.get("hooks").is_none());
            let mcp = parse("plugins/symbia/.mcp.json");
            let server = &mcp["mcpServers"]["symbia"];
            assert_eq!(server["url"], url);
            assert!(server.get("command").is_none() && server.get("headers").is_none());
            if codex {
                assert_eq!(manifest["mcpServers"], "./.mcp.json");
                assert_eq!(manifest["skills"], "./skills/");
            } else {
                assert_eq!(server["type"], "http");
            }
            for (skill, text) in super::super::SKILLS {
                assert_eq!(
                    read(&format!("plugins/symbia/skills/{skill}/SKILL.md")),
                    text.as_bytes()
                );
            }
            assert_eq!(files.0.len(), 6);
        }
    }
}
