use anyhow::{Context, Result, ensure};
use percent_encoding::{NON_ALPHANUMERIC, utf8_percent_encode};
use regex::Regex;
use sha2::{Digest, Sha256};
use std::{
    collections::{BTreeMap, HashSet},
    env, fs,
    path::Path,
    process::Command,
};

fn read(path: &Path) -> Result<String> {
    Ok(fs::read_to_string(path)?.replace("\r\n", "\n"))
}
fn hash(body: &str) -> String {
    hex::encode(Sha256::digest(body))
}
fn encode(name: &str) -> String {
    const SAFE: &percent_encoding::AsciiSet =
        &NON_ALPHANUMERIC.remove(b'-').remove(b'_').remove(b'.');
    utf8_percent_encode(name, SAFE).to_string()
}

pub fn run(destination: Option<&Path>) -> Result<()> {
    let repo = env::var("GITHUB_REPOSITORY").unwrap_or_else(|_| "spinleft/symbia".into());
    ensure!(
        Regex::new(r"^[\w.-]+/[\w.-]+$")?.is_match(&repo),
        "invalid repository"
    );
    let site = format!("https://github.com/{repo}");
    let filename = Regex::new(r"^(?:_Sidebar|_Footer|[\p{L}\p{N}][\p{L}\p{N}_-]*)\.md$")?;
    let link = Regex::new(r"\]\((?:\./)?([^():\s#]+\.md)(#[^)\s]+)?\)")?;
    let mut pages = BTreeMap::new();
    let mut nav = HashSet::new();
    for entry in fs::read_dir("docs/wiki")? {
        let entry = entry?;
        let name = entry
            .file_name()
            .into_string()
            .ok()
            .context("invalid file name")?;
        if name == "README.md" {
            continue;
        }
        ensure!(
            entry.file_type()?.is_file() && filename.is_match(&name),
            "unexpected Wiki entry {name}"
        );
        let body = read(&entry.path())?;
        ensure!(!body.trim().is_empty(), "empty page {name}");
        pages.insert(name, body.trim().to_owned());
    }
    for name in ["Home.md", "_Sidebar.md", "_Footer.md"] {
        ensure!(pages.contains_key(name), "missing {name}");
    }
    let mut rendered = BTreeMap::new();
    for (name, body) in &pages {
        let mut text = String::new();
        let mut code = false;
        for line in body.split_inclusive('\n') {
            if line.starts_with("```") {
                code = !code;
            }
            let mut pos = 0;
            if !code {
                for m in link.captures_iter(line) {
                    let file = &m[1];
                    ensure!(
                        pages.contains_key(file),
                        "{name} links to missing page {file}"
                    );
                    if name == "_Sidebar.md" {
                        nav.insert(file.to_owned());
                    }
                    let whole = m.get(0).unwrap();
                    text.push_str(&line[pos..whole.start()]);
                    let slug = encode(file.trim_end_matches(".md"));
                    let fragment = m.get(2).map_or("", |s| s.as_str());
                    text.push_str(&format!("]({site}/wiki/{slug}{fragment})"));
                    pos = whole.end();
                }
            }
            text.push_str(&line[pos..]);
        }
        if !name.starts_with('_') {
            text.push_str(&format!(
                "\n\n---\n\n[在主仓库编辑本页 · Edit this page]({site}/edit/main/docs/wiki/{})",
                encode(name)
            ));
        }
        text.push('\n');
        rendered.insert(
            name,
            format!("<!-- symbia-wiki:{} -->\n{text}", hash(&text)),
        );
    }
    for name in pages.keys() {
        ensure!(
            name.starts_with('_') || nav.contains(name),
            "missing navigation link to {name}"
        );
    }
    println!("Validated {} Wiki files including navigation.", pages.len());
    let Some(root) = destination else {
        return Ok(());
    };
    ensure!(
        root.join(".git").exists(),
        "expected separate Wiki checkout"
    );
    let remote = Command::new("git")
        .args(["remote", "get-url", "origin"])
        .current_dir(root)
        .output()?;
    ensure!(
        remote.status.success()
            && String::from_utf8(remote.stdout)?.trim() == format!("{site}.wiki.git"),
        "wrong Wiki origin"
    );
    let entries = fs::read_dir(root)?.collect::<std::io::Result<Vec<_>>>()?;
    let initial = entries
        .iter()
        .all(|e| matches!(e.file_name().to_str(), Some(".git" | "Home.md")));
    let stamp = Regex::new(r"^<!-- symbia-wiki:([a-f0-9]{64}) -->\n")?;
    let mut obsolete = vec![];
    // Validate the entire checkout before writing. Never delete unmanaged pages.
    for entry in entries {
        let name = entry
            .file_name()
            .into_string()
            .ok()
            .context("invalid name")?;
        if !name.ends_with(".md") {
            continue;
        }
        ensure!(entry.file_type()?.is_file(), "unexpected Wiki entry {name}");
        let content = read(&entry.path())?;
        if let Some(m) = stamp.captures(&content) {
            ensure!(
                hash(&content[m.get(0).unwrap().end()..]) == m[1],
                "direct Wiki edit in {name}"
            );
            if !pages.contains_key(&name) {
                obsolete.push(entry.path());
            }
        } else {
            ensure!(
                initial || !pages.contains_key(&name),
                "unmanaged Wiki page {name}"
            );
        }
    }
    for (name, text) in rendered {
        fs::write(root.join(name), text)?;
    }
    for path in obsolete {
        fs::remove_file(path)?;
    }
    Ok(())
}
