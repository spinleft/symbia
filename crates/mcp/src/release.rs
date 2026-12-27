//! Site-bound, reproducible releases. Sign the exact JSON bytes once, never
//! data supplied by a request. The server retains only the public artifacts.
use crate::{VERSIONS, clients};
use anyhow::{Context, Result, ensure};
use ring::{
    hkdf::{HKDF_SHA256, Salt},
    signature::{self, Ed25519KeyPair, KeyPair},
};
use serde::{Deserialize, Serialize};
use serde_json::{Value, json};
use sha2::{Digest, Sha256};
use std::{
    collections::BTreeMap,
    io::{Cursor, Write},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub const VERSION: &str = env!("CARGO_PKG_VERSION");
pub const MINIMUM_UPDATER: &str = "0.3.0";
pub const CHECK_DAYS: u64 = 7;
const NOTES: &str = "助手在重要进展和收尾时检查可复用的经验，按独立用途整理证据、失败和适用范围。保存前仍需核对私存授权。读取结果附带当前工作流，公开读取目录可在原连接中查询。";

pub fn capabilities() -> Value {
    json!({
        "integrationVersion":VERSION, "minimumUpdaterVersion":MINIMUM_UPDATER,
        "checkIntervalDays":CHECK_DAYS,"protocolVersion":VERSIONS[0],
        "workflow":{
            "checkExistingKnowledge":true,"deduplicateBeforeCapture":true,
            "includeCounterexamples":true,"requireHumanPublicationApproval":true,
            "checkPolicyBeforeAccountActions":true
        }
    })
}

pub fn digest(data: &[u8]) -> String {
    hex::encode(Sha256::digest(data))
}

#[derive(Serialize, Deserialize, Clone, Debug)]
#[serde(rename_all = "camelCase")]
pub struct Package {
    pub version: String,
    pub url: String,
    pub sha256: String,
    pub files: BTreeMap<String, String>,
}

#[derive(Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Manifest {
    pub schema: u32,
    pub origin: String,
    pub version: String,
    pub minimum_updater_version: String,
    pub check_interval_days: u64,
    pub notes: String,
    pub signing_key: Option<String>,
    pub agents: BTreeMap<String, Package>,
    pub skills: BTreeMap<String, Package>,
    pub capabilities: Value,
}

pub struct Catalog {
    pub profiles: Value,
    pub manifest: Vec<u8>,
    pub signature: Option<String>,
    pub archives: BTreeMap<String, Vec<u8>>,
}

fn package(
    version: &str,
    url: String,
    files: Vec<(String, Vec<u8>)>,
) -> Result<(Package, Vec<u8>)> {
    let mut hashes = BTreeMap::new();
    let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
    // Never inject the builder's clock, path or file permissions.
    let options = SimpleFileOptions::default()
        .last_modified_time(zip::DateTime::default())
        .compression_method(CompressionMethod::Stored);
    for (path, data) in files {
        ensure!(
            hashes.insert(path.clone(), digest(&data)).is_none(),
            "duplicate release file"
        );
        zip.start_file(path, options)?;
        zip.write_all(&data)?;
    }
    let bytes = zip.finish()?.into_inner();
    Ok((
        Package {
            version: version.into(),
            url,
            sha256: digest(&bytes),
            files: hashes,
        },
        bytes,
    ))
}

impl Catalog {
    pub fn build(origin: &str, pkcs8: Option<&[u8]>) -> Result<Self> {
        let key = pkcs8
            .map(Ed25519KeyPair::from_pkcs8)
            .transpose()
            .map_err(|_| anyhow::anyhow!("Invalid Ed25519 release key (expected PKCS#8 v2)"))?;
        Self::assemble(origin, key)
    }

    /// The deployment already persists the random instance secret outside the
    /// container. Keep the derivation stable across releases and replicas.
    pub fn for_instance(origin: &str, master: &[u8; 32]) -> Result<Self> {
        let salt = Salt::new(HKDF_SHA256, b"symbia/agent-release/ed25519/v1");
        let mut seed = [0; 32];
        salt.extract(master)
            .expand(&[origin.as_bytes()], HKDF_SHA256)
            .and_then(|okm| okm.fill(&mut seed))
            .map_err(|_| anyhow::anyhow!("Cannot derive release key"))?;
        let key = Ed25519KeyPair::from_seed_unchecked(&seed)
            .map_err(|_| anyhow::anyhow!("Invalid derived release key"))?;
        Self::assemble(origin, Some(key))
    }

    fn assemble(origin: &str, key: Option<Ed25519KeyPair>) -> Result<Self> {
        ensure!(
            clients::origin(origin).as_deref() == Some(origin),
            "Invalid release origin"
        );
        let signing_key = key.as_ref().map(|key| hex::encode(key.public_key()));
        let mut manifest = Manifest {
            schema: 1,
            origin: origin.into(),
            version: VERSION.into(),
            minimum_updater_version: MINIMUM_UPDATER.into(),
            check_interval_days: CHECK_DAYS,
            notes: NOTES.into(),
            signing_key,
            agents: BTreeMap::new(),
            skills: BTreeMap::new(),
            capabilities: capabilities(),
        };
        let mut profiles = clients::profiles(origin);
        let mut archives = BTreeMap::new();
        for profile in profiles
            .as_array_mut()
            .context("Missing release profiles")?
        {
            let id = profile["id"].as_str().context("Invalid agent")?.to_owned();
            let files = clients::kit(origin, &id).context("Unknown agent")?;
            let (pkg, bytes) = package(VERSION, format!("/connect/kits/{id}.zip"), files)?;
            profile["sha256"] = json!(pkg.sha256);
            archives.insert(pkg.url.clone(), bytes);
            manifest.agents.insert(id, pkg);
        }
        for (name, content) in clients::SKILLS {
            let (pkg, bytes) = package(
                VERSION,
                format!("/connect/skills/{name}.zip"),
                vec![(format!("{name}/SKILL.md"), content.as_bytes().to_vec())],
            )?;
            archives.insert(pkg.url.clone(), bytes);
            manifest.skills.insert(name.into(), pkg);
        }
        let profiles = json!({"origin":origin,"profiles":profiles,"release":{
            "version":VERSION,"checkIntervalDays":CHECK_DAYS,
            "signingKey":manifest.signing_key,"notes":NOTES
        }});
        let manifest = serde_json::to_vec_pretty(&manifest)?;
        let signature = key.map(|key| hex::encode(key.sign(&manifest)));
        Ok(Self {
            profiles,
            manifest,
            signature,
            archives,
        })
    }
}

/// The pinned key is supplied separately by the user, never read from the download.
pub fn verify(bytes: &[u8], sig: &str, trusted: &str, site: &str) -> Result<Manifest> {
    let public = hex::decode(trusted).context("Expected an Ed25519 public key in hexadecimal")?;
    let signature = hex::decode(sig.trim()).context("Malformed release signature")?;
    signature::UnparsedPublicKey::new(&signature::ED25519, public)
        .verify(bytes, &signature)
        .map_err(|_| {
            anyhow::anyhow!(
                "Release signature verification failed. Check the pinned key and origin."
            )
        })?;
    let manifest: Manifest = serde_json::from_slice(bytes)?;
    ensure!(
        manifest.schema == 1
            && manifest.origin == site
            && manifest.signing_key.as_deref() == Some(trusted),
        "Unexpected release schema, origin or key"
    );
    Ok(manifest)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn instance_signing_identity_is_stable_and_site_specific() {
        let site = "https://community.example";
        // Independently calculated with Node's HKDF and Ed25519. Changing this
        // value would break every existing client pin for this instance.
        let public = "9705ddc03468574a48d888d65f53ce16d8ab8003df4a262a3c71537184da421a";
        let catalog = Catalog::for_instance(site, &[7; 32]).unwrap();
        let signature = catalog.signature.as_deref().unwrap();
        verify(&catalog.manifest, signature, public, site).unwrap();
        for (other, master) in [(site, [8; 32]), ("https://other.example", [7; 32])] {
            let different = Catalog::for_instance(other, &master).unwrap();
            assert_ne!(different.profiles["release"]["signingKey"], public);
        }
        assert!(Catalog::for_instance("https://community.example/", &[7; 32]).is_err());
    }

    #[test]
    fn signed_packages_are_reproducible_and_site_bound() {
        let site = "https://community.example";
        let key = Ed25519KeyPair::generate_pkcs8(&ring::rand::SystemRandom::new()).unwrap();
        let a = Catalog::build(site, Some(key.as_ref())).unwrap();
        let b = Catalog::build(site, Some(key.as_ref())).unwrap();
        assert_eq!(a.signature, b.signature);
        let public = a.profiles["release"]["signingKey"].as_str().unwrap();
        let sig = a.signature.as_ref().unwrap();
        let manifest = verify(&a.manifest, sig, public, site).unwrap();
        assert_eq!(manifest.agents.len(), 12);
        assert_eq!(manifest.skills.len(), 3);
        for pkg in manifest.agents.values().chain(manifest.skills.values()) {
            assert_eq!(digest(&b.archives[&pkg.url]), pkg.sha256);
        }
        let mut tampered = a.manifest.clone();
        tampered.push(b' ');
        assert!(verify(&tampered, sig, public, site).is_err());
        assert!(verify(&a.manifest, sig, &"00".repeat(32), site).is_err());
        assert!(verify(&a.manifest, sig, public, "https://other.example").is_err());
        assert!(Catalog::build(site, Some(&[42; 32])).is_err());
        assert!(Catalog::build(site, None).unwrap().signature.is_none());
    }
}
