//! A managed directory holds only one site's original client kit. Never
//! merge or edit live host settings. Backups are siblings, not kit contents.
use super::*;
use ring::rand::{SecureRandom, SystemRandom};
use std::path::PathBuf;

fn nonce() -> Result<String> {
    let mut bytes = [0; 16];
    SystemRandom::new()
        .fill(&mut bytes)
        .map_err(|_| anyhow::anyhow!("No random source"))?;
    Ok(hex::encode(bytes))
}

fn metadata(path: &Path) -> Result<Option<fs::Metadata>> {
    let m = match fs::symlink_metadata(path) {
        Ok(m) => m,
        Err(e) if e.kind() == std::io::ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(e.into()),
    };
    ensure!(!m.is_symlink(), "Refusing symlink in managed kit");
    #[cfg(windows)]
    {
        use std::os::windows::fs::MetadataExt;
        ensure!(
            m.file_attributes() & 0x400 == 0,
            "Refusing Windows reparse point"
        );
    }
    Ok(Some(m))
}

fn scan(base: &Path, dir: &Path, files: &mut Hashes, depth: u32) -> Result<()> {
    ensure!(depth <= 12, "Unexpected directory depth");
    for entry in fs::read_dir(dir)? {
        let path = entry?.path();
        let name = path
            .strip_prefix(base)?
            .to_str()
            .context("Invalid file name")?
            .replace(std::path::MAIN_SEPARATOR, "/");
        let m = metadata(&path)?.context("File disappeared")?;
        if m.is_dir() {
            let count = files.len();
            scan(base, &path, files, depth + 1)?;
            ensure!(files.len() > count, "Unmanaged empty directory {name}");
        } else {
            ensure!(
                m.is_file() && m.len() <= 4 * 1024 * 1024 && files.len() < 128,
                "Unexpected file in kit"
            );
            if name != RECEIPT {
                files.insert(name, release::digest(&fs::read(path)?));
            }
        }
    }
    Ok(())
}
pub fn inventory(dir: &Path) -> Result<Hashes> {
    let mut files = Hashes::new();
    if let Some(m) = metadata(dir)? {
        ensure!(m.is_dir(), "Expected a dedicated kit directory");
        scan(dir, dir, &mut files, 0)?;
    }
    Ok(files)
}
pub fn read(dir: &Path) -> Result<Option<Receipt>> {
    let Some(m) = metadata(dir)? else {
        return Ok(None);
    };
    ensure!(m.is_dir(), "Expected a directory");
    let path = dir.join(RECEIPT);
    let Some(m) = metadata(&path)? else {
        return Ok(None);
    };
    ensure!(
        m.is_file() && m.len() < 128 * 1024,
        "Invalid install receipt"
    );
    Ok(Some(serde_json::from_slice(&fs::read(path)?)?))
}
pub fn save(dir: &Path, receipt: &Receipt) -> Result<()> {
    let data = serde_json::to_vec_pretty(receipt)?;
    let temp = dir.join(format!(".symbia-receipt-{}", nonce()?));
    let mut file = fs::File::create_new(&temp)?;
    file.write_all(&data)?;
    file.sync_all()?;
    drop(file);
    fs::rename(temp, dir.join(RECEIPT))?;
    Ok(())
}

pub struct Location {
    parent: PathBuf,
    pub root: PathBuf,
    _guard: fs::File,
}
impl Location {
    pub fn open(path: &Path) -> Result<Self> {
        let root = std::path::absolute(path)?;
        let parent = root.parent().context("Use a dedicated subdirectory")?;
        for ancestor in parent.ancestors() {
            metadata(ancestor)?.context("The parent directory must already exist")?;
        }
        let parent = parent.canonicalize()?;
        let name = root.file_name().context("Invalid kit directory")?;
        let root = parent.join(name);
        let id = release::digest(name.as_encoded_bytes());
        let lock = parent.join(format!(".symbia-lock-{}", &id[..16]));
        if let Some(m) = metadata(&lock)? {
            ensure!(m.is_file(), "Invalid installation lock");
        }
        let guard = fs::OpenOptions::new()
            .create(true)
            .truncate(false)
            .write(true)
            .open(lock)?;
        guard.try_lock().context("Another update is running")?;
        Ok(Self {
            root,
            parent,
            _guard: guard,
        })
    }
    fn backup(&self, id: &str) -> Result<PathBuf> {
        ensure!(
            id.len() == 32 && id.bytes().all(|b| b.is_ascii_hexdigit()),
            "Malformed backup name"
        );
        Ok(self.parent.join(format!(".symbia-backup-{id}")))
    }
    fn exchange(&self, next: &Path, backup: &Path) -> Result<()> {
        ensure!(
            metadata(backup)?.is_none(),
            "Backup directory already exists"
        );
        let existing = metadata(&self.root)?.is_some();
        if existing {
            fs::rename(&self.root, backup)
                .context("Close applications locking the kit and retry")?;
        }
        if let Err(err) = fs::rename(next, &self.root) {
            if existing {
                fs::rename(backup, &self.root).with_context(|| {
                    format!("Restore preserved backup from {}", backup.display())
                })?;
            }
            return Err(err.into());
        }
        if existing {
            println!("Backup: {}", backup.display());
        }
        Ok(())
    }
    pub fn install(
        &self,
        mut next: Receipt,
        before: &Hashes,
        bytes: Vec<u8>,
        pkg: &release::Package,
    ) -> Result<()> {
        let id = nonce()?;
        let stage = self.parent.join(format!(".symbia-stage-{id}"));
        let backup = self.backup(&id)?;
        if !before.is_empty() {
            next.previous = Some(id);
        }
        fs::create_dir(&stage)?;
        let result = (|| {
            fetch::unpack(bytes, pkg, &stage)?;
            save(&stage, &next)?;
            ensure!(
                inventory(&stage)? == next.files,
                "Incomplete staging directory"
            );
            ensure!(
                inventory(&self.root)? == *before,
                "Kit changed during update"
            );
            self.exchange(&stage, &backup)
        })();
        if result.is_err() {
            // Only this invocation's private, uncommitted staging directory.
            let _ = fs::remove_dir_all(stage);
        }
        result
    }
    pub fn rollback(&self, now: &Receipt) -> Result<()> {
        let previous = self.backup(
            now.previous
                .as_deref()
                .context("No previous installation")?,
        )?;
        let contents = inventory(&previous)?;
        ensure!(
            Some(release::digest(&serde_json::to_vec(&contents)?)) == now.previous_digest,
            "Backup was changed or removed"
        );
        if let Some(mut old) = read(&previous)? {
            ensure!(
                old.site == now.site && old.agent == now.agent && old.key == now.key,
                "Backup belongs to a different installation"
            );
            // A deliberate local restoration must not enable network downgrades.
            old.highest.clone_from(&now.highest);
            old.highest_hash.clone_from(&now.highest_hash);
            old.checked = 0;
            save(&previous, &old)?;
        }
        self.exchange(&previous, &self.backup(&nonce()?)?)?;
        println!("Previous source restored. Reload or reinstall the host plugin and verify it.");
        Ok(())
    }
}
