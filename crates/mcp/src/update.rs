//! Explicit local maintenance operations only. Never invoked by MCP tools.
use anyhow::{Context, Result, bail, ensure};
use ring::signature::{Ed25519KeyPair, KeyPair};
use semver::Version;
use serde::{Deserialize, Serialize};
use serde_json::json;
use std::{
    collections::BTreeMap,
    fs,
    io::Write,
    path::Path,
    time::{SystemTime, UNIX_EPOCH},
};
use symbia_mcp::{clients, release};

mod fetch;
mod store;
use store::Location;

const RECEIPT: &str = ".symbia-install.json";
type Hashes = BTreeMap<String, String>;

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
struct Receipt {
    site: String,
    agent: String,
    key: String,
    version: String,
    files: Hashes,
    highest: String,
    highest_hash: String,
    checked: u64,
    previous: Option<String>,
    previous_digest: Option<String>,
}

fn generate(path: &Path) -> Result<()> {
    let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new())
        .map_err(|_| anyhow::anyhow!("Key generation failed"))?;
    let pair = Ed25519KeyPair::from_pkcs8(key.as_ref())
        .map_err(|_| anyhow::anyhow!("Invalid generated key"))?;
    let mut file = fs::OpenOptions::new();
    file.create_new(true).write(true);
    #[cfg(unix)]
    {
        use std::os::unix::fs::OpenOptionsExt;
        file.mode(0o600);
    }
    let mut output = file
        .open(path)
        .context("Use a new private file outside the source tree")?;
    output.write_all(key.as_ref())?;
    output.sync_all()?;
    println!("{}", hex::encode(pair.public_key()));
    Ok(())
}

pub fn handles(arg: &str) -> bool {
    matches!(
        arg,
        "--sync-client"
            | "--update-client"
            | "--check-client"
            | "--rollback-client"
            | "--generate-release-key"
            | "--sync-skills"
    )
}

pub async fn run(args: &[String]) -> Result<()> {
    let args = args.iter().map(String::as_str).collect::<Vec<_>>();
    let session = args[0] == "--session-check";
    let (dir, first, flag) = match args.as_slice() {
        ["--session-check", dir] => (*dir, None, true),
        ["--generate-release-key", file] => return generate(Path::new(file)),
        [
            "--sync-client",
            site,
            id,
            dir,
            "--trust-key",
            key,
            rest @ ..,
        ] if matches!(rest, [] | ["--adopt"]) => {
            let origin = clients::origin(site).context("Invalid site")?;
            ensure!(clients::kit(&origin, id).is_some(), "Unknown Agent");
            ensure!(
                hex::decode(key)?.len() == 32,
                "Expected the verified Ed25519 public key, not a private key"
            );
            (
                *dir,
                Some((origin, id.to_string(), key.to_ascii_lowercase())),
                !rest.is_empty(),
            )
        }
        ["--check-client" | "--update-client", dir, rest @ ..]
            if matches!(rest, [] | ["--if-due"]) =>
        {
            (*dir, None, !rest.is_empty())
        }
        ["--rollback-client", dir] => {
            let loc = Location::open(Path::new(dir))?;
            return loc.rollback(&store::read(&loc.root)?.context("No managed kit")?);
        }
        ["--sync-skills", dir, target] => {
            let loc = Location::open(Path::new(dir))?;
            let old = store::read(&loc.root)?.context("No managed kit")?;
            ensure!(
                store::inventory(&loc.root)? == old.files,
                "The kit was modified. Check its source first."
            );
            return crate::skill_sync::sync(Path::new(dir), Path::new(target), &old.files);
        }
        _ => bail!(
            "Expected --generate-release-key FILE, --sync-client SITE AGENT DIR --trust-key HEX [--adopt], --check-client DIR [--if-due], --update-client DIR [--if-due], --sync-skills DIR SKILL_ROOT, or --rollback-client DIR"
        ),
    };
    let location = Location::open(Path::new(dir))?;
    let old = store::read(&location.root)?;
    let adopt = first.is_some() && flag;
    let due = first.is_none() && flag;
    let check = session || args[0] == "--check-client";
    let (site, id, key) = if let Some(receipt) = &old {
        let pinned = (
            receipt.site.clone(),
            receipt.agent.clone(),
            receipt.key.clone(),
        );
        ensure!(
            first.is_none_or(|value| value == pinned),
            "Pinned site, agent or signing key changed. Review before installing into a new directory."
        );
        pinned
    } else {
        first.context("No managed installation. Use --sync-client first.")?
    };
    ensure!(clients::kit(&site, &id).is_some(), "Invalid kit identity");
    let now = SystemTime::now().duration_since(UNIX_EPOCH)?.as_secs();
    let before = store::inventory(&location.root)?;
    let missing = if let Some(r) = &old {
        for (name, hash) in &before {
            ensure!(
                r.files.get(name) == Some(hash),
                "Local edits or unmanaged file detected: {name}. Preserved, review manually."
            );
        }
        let missing = before.len() != r.files.len();
        if due
            && !missing
            && (check || r.version == r.highest)
            && now
                .checked_sub(r.checked)
                .is_some_and(|t| t < release::CHECK_DAYS * 86400)
        {
            if !session {
                println!(
                    "{}",
                    json!({"status":"notDue","version":r.version,"available":r.highest})
                );
            }
            return Ok(());
        }
        missing
    } else {
        if !before.is_empty() {
            ensure!(
                adopt,
                "Non-empty directory. Only use --adopt after reviewing an old dedicated Symbia kit"
            );
            let prompt = fs::read_to_string(location.root.join("INSTALL.txt"))?;
            ensure!(
                prompt.contains(&format!("{site}/connect/kits/{id}.zip"))
                    && before.contains_key("README.md"),
                "Not a matching old kit"
            );
        }
        false
    };
    let source = fetch::Source::new(&site)?;
    let manifest = source.manifest(&key).await?;
    let pkg = manifest
        .agents
        .get(&id)
        .context("Agent absent in release")?;
    ensure!(
        pkg.version == manifest.version,
        "Inconsistent release versions"
    );
    let latest = Version::parse(&pkg.version)?;
    ensure!(
        Version::parse(release::VERSION)? >= Version::parse(&manifest.minimum_updater_version)?,
        "Upgrade the trusted symbia-mcp program before installing this version"
    );
    if let Some(r) = &old {
        let highest = Version::parse(&r.highest)?;
        ensure!(
            latest >= highest && latest >= Version::parse(&r.version)?,
            "Network downgrade refused"
        );
        ensure!(
            latest != highest || pkg.sha256 == r.highest_hash,
            "The package changed without a new version"
        );
    } else if adopt {
        ensure!(
            before.keys().all(|name| pkg.files.contains_key(name)),
            "Kit contains unrecognized files. Use a new directory."
        );
        if before.contains_key("SYMBIA.json") {
            let meta: serde_json::Value =
                serde_json::from_slice(&fs::read(location.root.join("SYMBIA.json"))?)?;
            ensure!(
                meta["origin"] == site
                    && meta["agent"] == id
                    && Version::parse(meta["version"].as_str().unwrap_or(""))? <= latest,
                "Refusing a downgrade or a change of site or agent"
            );
        }
    }
    // Unattended updates only change documentation and skill content. Any
    // configuration, hook, executable or plugin definition needs review.
    let review = old.as_ref().is_some_and(|r| {
        r.files.keys().chain(pkg.files.keys()).any(|path| {
            let content = matches!(
                path.as_str(),
                "README.md" | "INSTALL.txt" | "SYMBIA.json" | "WORKFLOW.md"
            ) || (path.ends_with("/SKILL.md")
                && path.split('/').any(|s| s == "skills"));
            !content && r.files.get(path) != pkg.files.get(path)
        })
    });
    let current = old
        .as_ref()
        .is_some_and(|r| r.version == pkg.version && r.files == pkg.files);
    if check || (current && !missing) || (due && review) {
        let mut receipt = old.context("No previous installation")?;
        receipt.highest.clone_from(&pkg.version);
        receipt.highest_hash.clone_from(&pkg.sha256);
        receipt.checked = now;
        store::save(&location.root, &receipt)?;
        if session {
            if !current || missing {
                crate::reminder(
                    "SessionStart",
                    "A Symbia update or repair is available. Inform the member. Do not modify files or permissions without approval.",
                );
            }
            return Ok(());
        }
        println!(
            "{}",
            json!({"status":if review {"reviewRequired"} else if !current {"updateAvailable"} else if missing {"repairNeeded"} else {"current"},
            "installed":receipt.version,"available":pkg.version,"missingFiles":missing,"notes":manifest.notes})
        );
        return Ok(());
    }
    let bytes = source.download(&id, pkg).await?;
    let receipt = Receipt {
        site,
        agent: id,
        key,
        version: pkg.version.clone(),
        files: pkg.files.clone(),
        highest: pkg.version.clone(),
        highest_hash: pkg.sha256.clone(),
        checked: now,
        previous: None,
        previous_digest: Some(release::digest(&serde_json::to_vec(&before)?)),
    };
    location.install(receipt, &before, bytes, pkg)?;
    println!(
        "{}",
        json!({"status":if current {"repaired"} else if old.is_some()||adopt {"updated"} else {"installed"},
        "version":pkg.version,"hostReloadRequired":true,"verified":"kit"})
    );
    Ok(())
}
