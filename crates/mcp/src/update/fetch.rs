//! Fetch only same-origin public artifacts. Reject redirects and verify the
//! pinned signature before trusting any version number, path or digest.
use super::*;
use reqwest::{Client, redirect::Policy};
use std::{
    io::{Cursor, Read},
    time::Duration,
};
use symbia_mcp::release::{Manifest, Package, digest};
use zip::ZipArchive;

const MAX_ARCHIVE: usize = 4 * 1024 * 1024;

pub struct Source {
    http: Client,
    origin: String,
}

impl Source {
    pub fn new(origin: &str) -> Result<Self> {
        ensure!(
            clients::origin(origin).as_deref() == Some(origin),
            "Use a canonical HTTPS or loopback origin"
        );
        let http = Client::builder()
            .timeout(Duration::from_secs(20))
            .redirect(Policy::none())
            .build()?;
        Ok(Self {
            http,
            origin: origin.to_owned(),
        })
    }
    async fn bytes(&self, path: &str, limit: usize) -> Result<Vec<u8>> {
        let mut response = self
            .http
            .get(format!("{}{path}", self.origin))
            .header("Cache-Control", "no-cache")
            .send()
            .await?;
        ensure!(
            response.status() == reqwest::StatusCode::OK,
            "GET {path} returned {}. Signed updates require a configured release key.",
            response.status()
        );
        let mut body = Vec::new();
        while let Some(chunk) = response.chunk().await? {
            ensure!(
                body.len() + chunk.len() <= limit,
                "Oversized release response"
            );
            body.extend_from_slice(&chunk);
        }
        Ok(body)
    }
    pub async fn manifest(&self, key: &str) -> Result<Manifest> {
        let bytes = self.bytes("/connect/manifest.json", 512 * 1024).await?;
        let sig = self.bytes("/connect/manifest.sig", 256).await?;
        release::verify(&bytes, std::str::from_utf8(&sig)?, key, &self.origin)
    }
    pub async fn download(&self, agent: &str, pkg: &Package) -> Result<Vec<u8>> {
        ensure!(
            pkg.url == format!("/connect/kits/{agent}.zip"),
            "Unknown package URL"
        );
        let bytes = self.bytes(&pkg.url, MAX_ARCHIVE).await?;
        ensure!(digest(&bytes) == pkg.sha256, "ZIP checksum mismatch");
        Ok(bytes)
    }
}

// All release files are inert regular files. Even a signed ZIP may not
// control permissions, links or a path outside the newly-created stage.
pub fn unpack(bytes: Vec<u8>, pkg: &Package, stage: &Path) -> Result<()> {
    let mut zip = ZipArchive::new(Cursor::new(bytes))?;
    let mut expected = pkg.files.clone();
    ensure!(
        zip.len() == expected.len() && (1..=128).contains(&zip.len()),
        "Unexpected file count"
    );
    let mut remaining = MAX_ARCHIVE;
    for i in 0..zip.len() {
        let file = zip.by_index(i)?;
        let name = file.name().to_owned();
        ensure!(
            file.is_file() && !file.is_symlink() && safe_path(&name),
            "Unsafe release path"
        );
        let hash = expected.remove(&name).context("Unexpected ZIP entry")?;
        let mut data = Vec::new();
        file.take((remaining + 1) as u64).read_to_end(&mut data)?;
        ensure!(
            data.len() <= remaining && digest(&data) == hash,
            "Corrupt release file"
        );
        remaining -= data.len();
        let path = stage.join(name);
        fs::create_dir_all(path.parent().unwrap())?;
        let mut target = fs::File::create_new(path)?;
        target.write_all(&data)?;
        target.sync_all()?;
    }
    ensure!(expected.is_empty(), "Missing files");
    Ok(())
}

fn safe_path(path: &str) -> bool {
    path != RECEIPT
        && path.len() <= 256
        && path.split('/').all(|part| {
            !part.is_empty()
                && !part.ends_with('.')
                && part
                    .bytes()
                    .all(|b| b.is_ascii_alphanumeric() || b"._-".contains(&b))
                && !matches!(
                    part.split('.')
                        .next()
                        .unwrap()
                        .to_ascii_uppercase()
                        .as_str(),
                    "CON"
                        | "PRN"
                        | "AUX"
                        | "NUL"
                        | "COM1"
                        | "COM2"
                        | "COM3"
                        | "COM4"
                        | "COM5"
                        | "COM6"
                        | "COM7"
                        | "COM8"
                        | "COM9"
                        | "LPT1"
                        | "LPT2"
                        | "LPT3"
                        | "LPT4"
                        | "LPT5"
                        | "LPT6"
                        | "LPT7"
                        | "LPT8"
                        | "LPT9"
                )
        })
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn archive_paths_are_portable() {
        for path in [
            "../x",
            "a/./b",
            "dir//name",
            "/etc/hosts",
            "dir\\file",
            "C:/path",
            "foo:ads",
            "PRN.txt",
            RECEIPT,
            "dir/..",
        ] {
            assert!(!safe_path(path), "{path}");
        }
        for (name, _) in clients::all_kits("https://test.example").unwrap() {
            assert!(safe_path(&name), "{name}");
        }
    }
}
