//! Synchronize only the three standalone skills. The kit is never a workspace.
use anyhow::{Context, Result, ensure};
use serde::{Deserialize, Serialize};
use std::{
    collections::BTreeMap,
    fs,
    io::{ErrorKind, Write},
    path::{Component, Path, PathBuf},
};
use symbia_mcp::{clients::SKILLS, release::digest};

const RECEIPT: &str = ".symbia-skills.json";
const PENDING: &str = ".symbia-skills.pending";

#[derive(Serialize, Deserialize)]
#[serde(deny_unknown_fields)]
struct Receipt {
    kit: PathBuf,
    files: BTreeMap<String, String>,
}

// Check from the filesystem root down so even an intermediate junction or
// dangling symlink is rejected before anything below it is read or created.
fn checked(path: &Path) -> Result<Option<fs::Metadata>> {
    for part in path.ancestors().collect::<Vec<_>>().into_iter().rev() {
        let m = match fs::symlink_metadata(part) {
            Ok(m) => m,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
            Err(e) => return Err(e.into()),
        };
        ensure!(!m.is_symlink(), "Refusing symlink: {}", part.display());
        #[cfg(windows)]
        {
            use std::os::windows::fs::MetadataExt;
            ensure!(
                m.file_attributes() & 0x400 == 0,
                "Refusing Windows reparse point: {}",
                part.display()
            );
        }
        if part == path {
            return Ok(Some(m));
        }
        ensure!(m.is_dir(), "Expected directory: {}", part.display());
    }
    Ok(None)
}

fn directory(path: &Path) -> Result<PathBuf> {
    ensure!(
        !path.as_os_str().is_empty() && !path.components().any(|c| c == Component::ParentDir),
        "Use a directory path without '..'"
    );
    let path = std::path::absolute(path)?;
    checked(&path)?;
    let mut existing = path.as_path();
    while !existing.try_exists()? {
        existing = existing.parent().context("Missing parent directory")?;
    }
    ensure!(
        existing.is_dir(),
        "Expected directory: {}",
        existing.display()
    );
    Ok(existing.canonicalize()?.join(path.strip_prefix(existing)?))
}

fn read(path: &Path) -> Result<Option<Vec<u8>>> {
    let Some(m) = checked(path)? else {
        return Ok(None);
    };
    ensure!(
        m.is_file() && m.len() <= 4 * 1024 * 1024,
        "Unexpected skill file: {}",
        path.display()
    );
    Ok(Some(fs::read(path)?))
}

struct Change {
    label: &'static str,
    path: PathBuf,
    before: Option<Vec<u8>>,
    after: Vec<u8>,
}

// Exclusive creation works on hosts that forbid hard links. In particular,
// never overwrite an edit made between backup and replacement.
fn create(path: &Path, bytes: &[u8]) -> Result<()> {
    let mut f = fs::File::create_new(path)?;
    if let Err(error) = f.write_all(bytes).and_then(|_| f.sync_all()) {
        drop(f);
        if let Some(partial) = read(path)?
            && bytes.starts_with(&partial)
        {
            fs::remove_file(path)?;
        }
        return Err(error.into());
    }
    Ok(())
}

fn apply(stage: &Path, changes: &[Change]) -> Result<()> {
    let mut installed = 0;
    let result: Result<()> = (|| {
        for change in changes {
            ensure!(
                read(&change.path)? == change.before,
                "Concurrent edit: {}",
                change.path.display()
            );
            fs::create_dir_all(change.path.parent().context("No skill parent")?)?;
            if change.before.is_some() {
                let backup = stage.join(format!("{}.old", change.label));
                fs::rename(&change.path, &backup)?;
                ensure!(
                    read(&backup)? == change.before,
                    "Skill changed during replacement"
                );
            }
            // No overwrite if another process creates the destination.
            create(&change.path, &change.after)?;
            installed += 1;
        }
        Ok(())
    })();
    if result.is_err() {
        for (index, change) in changes.iter().enumerate().rev() {
            let backup = stage.join(format!("{}.old", change.label));
            if index < installed {
                ensure!(
                    read(&change.path)?.as_ref() == Some(&change.after),
                    "Concurrent edit during recovery"
                );
                fs::remove_file(&change.path)?;
            }
            if checked(&backup)?.is_some() {
                ensure!(
                    checked(&change.path)?.is_none(),
                    "Refusing to replace concurrent edit"
                );
                create(&change.path, &fs::read(backup)?)?;
            }
        }
    }
    fs::remove_dir_all(stage)?;
    result
}

pub fn sync(kit: &Path, root: &Path, hashes: &BTreeMap<String, String>) -> Result<()> {
    let kit = directory(kit)?;
    let root = directory(root)?;
    ensure!(
        !root.starts_with(&kit) && !kit.starts_with(&root),
        "Use separate, non-overlapping kit and skills directories"
    );
    for parent in root.ancestors() {
        ensure!(
            !parent.join(".symbia-install.json").try_exists()?,
            "Cannot install skills inside a managed kit"
        );
    }
    let receipt = root.join(RECEIPT);
    let before = read(&receipt)?;
    let mut previous = BTreeMap::new();
    if let Some(data) = &before {
        let old: Receipt =
            serde_json::from_slice(data).context("Invalid skill receipt. Review it manually.")?;
        ensure!(
            old.kit == kit
                && old.files.len() == SKILLS.len()
                && SKILLS.iter().all(|(name, _)| old.files.contains_key(*name)),
            "Unrecognized skill receipt or different source kit. Review manually."
        );
        previous = old.files;
    }
    let base = if hashes.keys().any(|k| k.starts_with("skills/")) {
        "skills"
    } else {
        "plugin/skills"
    };
    let mut files = BTreeMap::new();
    let mut changes = Vec::new();
    for (name, _) in SKILLS {
        let source = format!("{base}/{name}/SKILL.md");
        let hash = hashes
            .get(&source)
            .with_context(|| format!("Missing verified {source}"))?;
        let after = read(&kit.join(&source))?.with_context(|| format!("Missing {source}"))?;
        ensure!(digest(&after) == *hash, "Source changed: {source}");
        files.insert(name.to_owned(), hash.clone());
        let path = root.join(name).join("SKILL.md");
        let before = read(&path)?;
        if let Some(bytes) = &before {
            if bytes == &after {
                continue;
            }
            ensure!(
                previous.get(name) == Some(&digest(bytes)),
                "Unmanaged or edited skill: {}. Preserved; review manually.",
                path.display()
            );
        }
        changes.push(Change {
            label: name,
            path,
            before,
            after,
        });
    }
    let after = serde_json::to_vec_pretty(&Receipt { kit, files })?;
    if before.as_ref() != Some(&after) {
        changes.push(Change {
            label: RECEIPT,
            path: receipt,
            before,
            after,
        });
    }
    let stage = root.join(PENDING);
    ensure!(
        checked(&stage)?.is_none(),
        "Pending skill sync. Inspect {} before retrying.",
        stage.display()
    );
    if !changes.is_empty() {
        fs::create_dir_all(&root)?;
        fs::create_dir(&stage).context("Another skill sync is running")?;
        apply(&stage, &changes).with_context(|| {
            format!(
                "Skill sync failed. If present, recover .old files from {}",
                stage.display()
            )
        })?;
    }
    println!("Skills synchronized. Reload your agent and verify its three Symbia skills.");
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use ring::rand::{SecureRandom, SystemRandom};

    struct Temp(PathBuf);
    impl Drop for Temp {
        fn drop(&mut self) {
            let _ = fs::remove_dir_all(&self.0);
        }
    }

    fn fixture() -> Result<(Temp, PathBuf, PathBuf)> {
        let mut nonce = [0; 16];
        SystemRandom::new().fill(&mut nonce).unwrap();
        let base = std::env::temp_dir()
            .canonicalize()?
            .join(format!("symbia-skills-{}", hex::encode(nonce)));
        fs::create_dir(&base)?;
        let kit = base.join("kit");
        let root = base.join("client").join("skills");
        Ok((Temp(base), kit, root))
    }

    fn package(kit: &Path, base: &str, body: &str) -> Result<BTreeMap<String, String>> {
        let mut hashes = BTreeMap::new();
        for (name, _) in SKILLS {
            let file = format!("{base}/{name}/SKILL.md");
            let path = kit.join(&file);
            fs::create_dir_all(path.parent().unwrap())?;
            fs::write(path, body)?;
            hashes.insert(file, digest(body.as_bytes()));
        }
        hashes.insert("skills-ignored/../../escape".into(), digest(b"ignored"));
        Ok(hashes)
    }

    #[test]
    fn install_adopt_repair_and_upgrade_both_layouts() -> Result<()> {
        for base in ["skills", "plugin/skills"] {
            let (_temp, kit, root) = fixture()?;
            let hashes = package(&kit, base, "v1")?;
            let recall = root.join("symbia-recall");
            fs::create_dir_all(&recall)?;
            fs::write(recall.join("SKILL.md"), "v1")?;
            fs::write(recall.join("personal.txt"), "keep")?;
            fs::create_dir(root.join("other"))?;
            fs::write(root.join("other/SKILL.md"), "other")?;
            sync(&kit, &root, &hashes)?;
            sync(&kit, &root, &hashes)?;
            fs::remove_file(root.join("symbia-capture/SKILL.md"))?;
            sync(&kit, &root, &hashes)?;
            assert_eq!(fs::read(root.join("symbia-capture/SKILL.md"))?, b"v1");
            sync(&kit, &root, &package(&kit, base, "v2")?)?;
            for (name, _) in SKILLS {
                assert_eq!(fs::read(root.join(name).join("SKILL.md"))?, b"v2");
            }
            assert_eq!(fs::read(recall.join("personal.txt"))?, b"keep");
            assert_eq!(fs::read(root.join("other/SKILL.md"))?, b"other");
            assert!(!root.join(PENDING).exists());
        }
        Ok(())
    }

    #[test]
    fn conflicts_block_the_entire_batch() -> Result<()> {
        let (_temp, kit, root) = fixture()?;
        let hashes = package(&kit, "skills", "v1")?;
        assert!(sync(&kit, &kit.join("target"), &hashes).is_err());
        // Appending to a Windows verbatim PathBuf can normalize ".." away.
        let mut traversal = root.as_os_str().to_owned();
        traversal.push(std::path::MAIN_SEPARATOR_STR);
        traversal.push("..");
        traversal.push(std::path::MAIN_SEPARATOR_STR);
        traversal.push("escape");
        assert!(sync(&kit, Path::new(&traversal), &hashes).is_err());
        assert!(!root.exists());
        let first = root.join("symbia-recall/SKILL.md");
        let last = root.join("symbia-contribute/SKILL.md");
        fs::create_dir_all(last.parent().unwrap())?;
        fs::write(&last, "mine")?;
        assert!(sync(&kit, &root, &hashes).is_err());
        assert!(!first.exists());
        fs::remove_file(&last)?;
        sync(&kit, &root, &hashes)?;
        fs::write(&last, "mine")?;
        let next = package(&kit, "skills", "v2")?;
        assert!(sync(&kit, &root, &next).is_err());
        assert_eq!(fs::read(&first)?, b"v1");
        assert_eq!(fs::read(&last)?, b"mine");
        fs::write(&last, "v1")?;
        fs::write(kit.join("skills/symbia-contribute/SKILL.md"), "tampered")?;
        assert!(sync(&kit, &root, &next).is_err());
        assert_eq!(fs::read(first)?, b"v1");
        Ok(())
    }

    #[test]
    fn restore_earlier_writes_on_late_conflict() -> Result<()> {
        let (_temp, _, root) = fixture()?;
        let stage = root.join(PENDING);
        fs::create_dir_all(&stage)?;
        let changes = ["first", "second", "third"].map(|label| Change {
            label,
            path: root.join(label),
            before: (label == "first").then(|| b"before".to_vec()),
            after: b"updated".to_vec(),
        });
        fs::write(root.join("first"), "before")?;
        fs::write(root.join("third"), "concurrent")?;
        assert!(apply(&stage, &changes).is_err());
        assert_eq!(fs::read(root.join("first"))?, b"before");
        assert!(!root.join("second").exists());
        assert_eq!(fs::read(root.join("third"))?, b"concurrent");
        assert!(!stage.exists());
        Ok(())
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_parent_and_dangling_destination() -> Result<()> {
        use std::os::unix::fs::symlink;
        let (temp, kit, root) = fixture()?;
        let hashes = package(&kit, "skills", "v1")?;
        let outside = temp.0.join("outside");
        fs::create_dir(&outside)?;
        symlink(&outside, root.parent().unwrap())?;
        assert!(sync(&kit, &root, &hashes).is_err());
        assert!(!outside.join("skills").exists());
        fs::remove_file(root.parent().unwrap())?;
        fs::create_dir_all(root.join("symbia-capture"))?;
        symlink(
            outside.join("missing"),
            root.join("symbia-capture/SKILL.md"),
        )?;
        assert!(sync(&kit, &root, &hashes).is_err());
        assert!(!outside.join("missing").exists());
        Ok(())
    }
}
