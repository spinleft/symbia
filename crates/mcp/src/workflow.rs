//! Advice is selected from the deployed catalog. Never interpolate user or retrieved text.
use super::{Options, TOOLS, release};
use serde_json::{Value, json};
use std::sync::LazyLock;

// Explicit opt-in. Account tools, discovery and the dispatcher itself cannot be nested.
pub(crate) const PUBLIC_READS: &[&str] = &[
    "search_knowledge",
    "get_knowledge",
    "get_discussion_progress",
    "find_similar_cases",
    "search_practices",
    "list_questions",
    "list_public_changes",
    "explore_graph",
];

static STEPS: LazyLock<Value> = LazyLock::new(|| {
    serde_json::from_str(include_str!("../workflow.json")).expect("embedded Symbia workflow")
});

/// Shared by optional turn hooks and clients that only load MCP instructions.
pub fn checkpoint() -> &'static str {
    STEPS["checkpoint"].as_str().expect("capture checkpoint")
}

pub fn version() -> &'static str {
    static VERSION: LazyLock<String> =
        LazyLock::new(|| release::digest(&serde_json::to_vec(&*STEPS).unwrap()));
    &VERSION
}

pub(super) fn guidance(opts: &Options) -> Value {
    let mut guide = json!({
        "search": STEPS["search"], "emptySearch": STEPS["emptySearch"],
        "detail": STEPS["detail"], "evidence": STEPS["evidence"]
    });
    for (tool, step) in [
        ("get_agent_policy", "policy"),
        ("search_experiences", "privateRecall"),
        ("save_experience", "capture"),
        ("propose_contribution", "draft"),
    ] {
        if opts.allowed(tool) {
            guide[step] = STEPS[step].clone();
        }
    }
    guide
}

pub(super) fn catalog(opts: &Options) -> Value {
    let reads: Vec<_> = TOOLS.iter()
        .filter(|t| t["name"].as_str().is_some_and(|s| PUBLIC_READS.contains(&s))
            && t["annotations"]["readOnlyHint"] == true)
        .map(|t| json!({"name":t["name"],"description":t["description"],"inputSchema":t["inputSchema"]}))
        .collect();
    json!({
        "workflowVersion":version(), "toolsetHash":opts.toolset_hash(),
        "guidance":guidance(opts), "publicReads":reads
    })
}

/// Only read responses receive advice. Account advice depends on the actual policy
/// fetched for this request, including user choices beyond the token's scopes.
pub fn attach(name: &str, data: &mut Value) {
    let mut steps = Vec::new();
    match name {
        "get_agent_policy" => {
            steps.push(&STEPS["policy"]);
            if data["canRead"] == true {
                steps.push(&STEPS["privateRecall"]);
            }
            if data["canWrite"] == true && data["mode"] == "private" {
                steps.push(&STEPS["capture"]);
            }
            if data["canPropose"] == true {
                steps.push(&STEPS["draft"]);
            }
        }
        "search_knowledge" if data["items"].as_array().is_some_and(Vec::is_empty) => {
            steps.push(&STEPS["emptySearch"])
        }
        "search_knowledge" | "find_similar_cases" | "list_questions" => {
            steps.push(&STEPS["search"])
        }
        "get_knowledge" => steps.push(&STEPS["detail"]),
        "search_experiences" | "find_attempts" | "list_attempt_alerts" | "list_tasks" => {
            steps.push(&STEPS["privateResult"]);
        }
        name if PUBLIC_READS.contains(&name) => steps.push(&STEPS["evidence"]),
        _ => return,
    }
    let mut guide = json!({"workflowVersion":version(),"steps":steps});
    if name == "search_knowledge" {
        guide["publicReadNames"] = json!(PUBLIC_READS);
    }
    data["symbiaGuide"] = guide;
}
