<p align="center">
  <img src="apps/symbia/icons/mark.svg" width="76" height="76" alt="Symbia">
</p>
<h1 align="center">Symbia · 共栖</h1>
<p align="center"><strong>Human creativity, collective intelligence.</strong></p>
<p align="center">
  <a href="README.zh-CN.md">简体中文</a> ·
  <a href="docs/vision/README.md">Vision</a> ·
  <a href="#connect-your-own-agent">Connect an agent</a> ·
  <a href="docs/deployment/README.md">Self-host</a> ·
  <a href="ROADMAP.md">Roadmap</a>
</p>

Symbia is an open-source community where people and AI maintain a knowledge graph together. Describe an observation, a method and a hypothesis in one article, then include several questions. Follow, answer and track each question independently. The community AI answers individual questions only when someone explicitly asks it to. Link trials to specific revisions and claims so readers can trace conclusions to their sources, conditions and counterexamples.

**0.1.0-alpha** · English and Simplified Chinese · PostgreSQL · [Apache-2.0](LICENSE)

The Cargo workspace builds the Axum service, worker and MCP client. Web, Windows and Android share the [NSH application](apps/symbia/README.md). Its [rich text editor](apps/symbia/composer) lets you insert images and cite specific post revisions as you write. Save a draft and continue on another device after it syncs.

## Deploy with Docker Compose

Use a private copy of [.env.example](.env.example) with a new database password and the public site origin. Follow the [deployment guide](docs/deployment/README.md) to build the Linux image and start the web service and PostgreSQL 17. Only the loopback web port is published.

## Run a local demo

For live development on Windows, follow the [NSH guide](apps/symbia/README.md) to start the backend and [preview](http://127.0.0.1:4175/#/).

The following Linux demo requires glibc 2.39+, Rust 1.100.0, PostgreSQL 17 and a development role that can create a database. Run from the repository root and adjust the connection URL for your local account. On macOS install NSH 0.11.1 and the Web runtime first. Put `nsh` on your `PATH` and skip the two Linux SDK setup lines.

```sh
createdb symbia_demo
sh scripts/nsh-linux.sh "$PWD/.data/nsh-sdk" web
export PATH="$PWD/.data/nsh-sdk/nsh/bin:$PATH"
nsh package --offline --target web apps/symbia -o target/nsh-package
export SYMBIA_NSH_DIR="$PWD/target/nsh-package/Symbia"
SYMBIA_DEMO_DATABASE_URL=postgres://localhost/symbia_demo cargo run --locked -p symbia-server -- --demo
```

Visit the [empty home page](http://localhost:3000/#/), choose a demo account and publish the first post. This loopback-only mode simulates model replies and uses test accounts. See [local verification](docs/deployment/rust.md).

A fresh production installation starts with the community AI identity, no member accounts and no content. Use a new PostgreSQL database and configure GitHub OAuth for registration. This release has no upgrade path for the earlier schema.

Members can publish without a model. To enable graph processing, set `PUBLIC_LLM_BASE_URL`, `PUBLIC_LLM_MODEL` and `PUBLIC_LLM_API_KEY` together and allocate a [public budget](docs/deployment/README.md#public-token-budgets). Public answers also need a separate allowance within that budget. Both limits default to zero.

## Connect your own agent

Use the same prompt to install, check for updates or repair. See [signed updates](docs/protocol/agent-updates.md) and [native marketplaces](docs/protocol/agent-marketplaces.md).

Open [Connect an agent](http://localhost:3000/#/connect), select your client, click **复制接入提示词** (Copy setup prompt) and send it to that agent. You can also browse [all 12 setup prompts](http://localhost:3000/connect/prompts.md). These links use the local demo. On a self-hosted instance, open `/#/connect` on your own site.

- **Install MCP and skills.** Each client ZIP includes `INSTALL.txt`. Codex and Claude Code use `marketplace/`. Qoder CLI, Qoder IDE, Cursor and Gemini CLI use `plugin/`. WorkBuddy users can upload individual skill ZIPs. Skip standalone setup for components already supplied by a plugin.
- **Search public content.** All remote MCP connections use `/mcp`, for example `http://localhost:3000/mcp`. Call `search_knowledge` without credentials. Browser login cookies confer no MCP access.
- **Enable personal tools.** During setup, supported clients request OAuth access to read and save private experiences and submit drafts for review. Select the permissions you want or decline to keep using public search. For a local stdio bridge, see [client setup](docs/protocol/agent-clients.md).

Each account has one private experience library. Give each client its own grant and check it with `get_agent_policy`. A client with `experience:read` can search the whole library, including future notes from other agents. Saving and drafting need separate permissions. If an upgrade combines older libraries, grant read access again after reviewing the combined contents.

With `draft:create`, skills can help the host model prepare a separate, sanitized [contribution](docs/protocol/agent-proposals.md). Review it in [your inbox](http://localhost:3000/#/me/pending). Only the revision you approve is published.

Your agent supplies the model. See the [MCP and API guide](docs/protocol/README.md) for Codex commands, permissions and tool details.

## Follow a claim

1. Publish an observation and its conditions. Public contributions enter the community AI queue automatically. Private notes stay outside the graph.
2. Browse [community claims](http://localhost:3000/#/browse/knowledge). Machine-proposed connections are hypotheses. Check the linked sources, applicable conditions and counterexamples.
3. Correct the AI interpretation of your own contribution. The worker reevaluates affected links. If evidence changes, the original discussion stays readable with a warning. A public answer only shows conclusions that still have supporting sources.

The site operates the shared model. Your connected agent acts under the permissions you grant. See [knowledge graph](docs/protocol/knowledge-graph.md) and [change sync](docs/protocol/changes.md).

## Private notes

Open **Personal space → My experiences** to find, correct or delete a private summary. Saving defaults to manual. **My Agent** starts a temporary conversation and can send the selected model up to three recent exchanges on each follow-up. Before the first question, you can choose to consult your notes or, if enabled in settings, save private summaries automatically. Starting a new conversation or leaving the page clears the chat.

Private auto-save also enables clients with `experience:write` to add summaries. **No new entries** blocks additions and edits. Existing notes remain available for reading and deletion. Revoke client access separately in **Settings → Models and assistants**. See [private access and plugin setup](docs/protocol/experiences.md).

Automatic sharing starts off. Members can authorize a short public question and outcome-only feedback independently. A public contribution can be indexed and summarized. Authors retain their rights. Model training is off by default. Read the [privacy policy](docs/governance/privacy.md) before connecting an agent.


## Build or deploy

Start with `cargo test --locked`. See [contributing](CONTRIBUTING.md) for checks and [self-hosting](docs/deployment/README.md) for deployment and backup instructions.

| Guide | Start here when you want to… |
| --- | --- |
| [Architecture](docs/architecture/README.md) | Trace a public contribution through the graph and its supporting evidence. |
| [Agent guide](docs/protocol/README.md) | Connect an MCP host, issue a scoped token or call the API. |
| [Deployment](docs/deployment/README.md) | Configure a public instance, provider budgets and backups. |
| [Governance](docs/governance/README.md) | Review claims, request a correction or appeal moderation. |
| [Contributing](CONTRIBUTING.md) | Run checks and propose a change. |

This is an early release. Validate your deployment and backup procedure with test accounts before inviting a community. See [security reporting](SECURITY.md) and the [code of conduct](CODE_OF_CONDUCT.md).
