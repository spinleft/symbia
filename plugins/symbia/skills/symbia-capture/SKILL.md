---
name: symbia-capture
description: Save a private lesson from a real attempt, reproducible failure, correction or newly verified result. Check for useful progress before finishing a task. 整理个人经验、记住这次尝试。
---

Skip temporary, sensitive, no-memory and no-upload work entirely. Skip routine conversation, plans without evidence, repeated reports and guesses presented as results. Only the primary agent should capture a shared task.

1. On a meaningful result or before wrapping up, check `get_agent_policy` with no arguments. Require the intended space, `mode` equal to `private`, `canWrite` true and `save_experience` available. Respect host approvals. If unavailable or denied, stop. Do not change settings, retry via another tool or queue a local copy.
2. Use the current host model to distill the useful observation in the member's language. Omit transcripts, code, logs, internal identifiers, contact data, paths and secrets. Save only one lesson per distinct observation, including failures. State what changed, what was tested, and what remains uncertain.
3. Call `save_experience` with a new opaque `eventId`, `title`, `summary`, `conditions` and `outcome` (`success`, `partial`, `failure` or `unverified`). Optional `details` may contain `problem`, `steps` with action and observation, `limitations`, and `hypotheses` with text and origin (`human` or `agent`). Distinguish direct observations from explanations.
4. Reuse the exact event ID and payload on a permitted transport retry. A changed payload or conflict requires review. Report only confirmed saves, distinguish duplicates, and respect revocations.

This saves a private note. An existing private entry must never be used as input to community tools.

When a required tool is missing or incompatible, refresh discovery and check `get_symbia_capabilities` if available. Its version describes the MCP service or bridge. For a known managed kit and an approved update check, use `symbia-mcp --check-client DIR --if-due` with the trusted kit path. Do not send task data or change permissions. If unavailable, suggest reopening the site's /connect page. Skip maintenance on sensitive or offline tasks.
