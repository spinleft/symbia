//! Native local bundles. Skills never grant access beyond the chosen MCP endpoint.
use serde_json::json;

pub(super) fn add(files: &mut super::Files, id: &str, url: &str) {
    let prefix = "plugin/";
    let mut manifest = json!({
        "name": "symbia",
        "version": crate::release::VERSION,
        "description":"Search Symbia and, when authorized, save private lessons and draft contributions for review."
    });
    let path = match id {
        "gemini-cli" => {
            manifest["mcpServers"] = json!({"symbia":{"httpUrl":url}});
            "gemini-extension.json"
        }
        "cursor" => {
            // Cursor discovers mcp.json and skills/ at the plugin root.
            files.add(format!("{prefix}mcp.json"), super::config(id, url));
            ".cursor-plugin/plugin.json"
        }
        _ => return,
    };
    files.add(format!("{prefix}{path}"), format!("{manifest:#}\n"));
    files.skills(prefix);
}
