//! End-to-end updater checks with a private, disposable signing key and loopback site.
use ring::signature::{Ed25519KeyPair, KeyPair};
use std::{
    fs,
    io::{BufRead, BufReader, Cursor, ErrorKind, Write},
    net::{TcpListener, TcpStream},
    path::PathBuf,
    process::Command,
    thread,
    time::{Duration, SystemTime, UNIX_EPOCH},
};
use symbia_mcp::{
    clients,
    release::{Catalog, Manifest, digest},
};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

const MCP: &str = env!("CARGO_BIN_EXE_symbia-mcp");
const ZIP: &str = "/connect/kits/codex.zip";
const PROMPT: &[u8] = b"Updated Codex installation prompt\n";

struct Scratch(PathBuf);
impl Drop for Scratch {
    fn drop(&mut self) {
        let _ = fs::remove_dir_all(&self.0);
    }
}

struct Site {
    origin: String,
    listener: TcpListener,
    catalog: Catalog,
}

impl Site {
    fn serve(&self, mut stream: TcpStream) -> String {
        stream.set_nonblocking(false).unwrap();
        stream
            .set_read_timeout(Some(Duration::from_secs(5)))
            .unwrap();
        let mut lines = BufReader::new(&stream).lines();
        let request = lines.next().unwrap().unwrap();
        let path = request.split_whitespace().nth(1).unwrap();
        assert!(request.starts_with("GET "));
        for line in lines {
            let header = line.unwrap().to_ascii_lowercase();
            if header.is_empty() {
                break;
            }
            assert!(!header.starts_with("authorization:") && !header.starts_with("cookie:"));
        }
        let bytes: &[u8] = match path {
            "/connect/manifest.json" => &self.catalog.manifest,
            "/connect/manifest.sig" => self.catalog.signature.as_ref().unwrap().as_bytes(),
            ZIP => &self.catalog.archives[ZIP],
            _ => panic!("unexpected updater request: {path}"),
        };
        write!(
            stream,
            "HTTP/1.1 200 OK\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
            bytes.len()
        )
        .unwrap();
        stream.write_all(bytes).unwrap();
        path.into()
    }

    // Collect the requests made by exactly this process, including on failed upgrades.
    fn run(&self, home: &Scratch, args: &[&str], success: bool) -> Vec<String> {
        let mut command = Command::new(MCP);
        command
            .args(args)
            .current_dir(&home.0)
            .env("HOME", &home.0)
            .env("USERPROFILE", &home.0)
            .env("CODEX_HOME", home.0.join(".codex"))
            .env("NO_PROXY", "127.0.0.1")
            .env("no_proxy", "127.0.0.1")
            .env("SYMBIA_TOKEN", "fixture-never-forward-this")
            .env_remove("SYMBIA_URL");
        thread::scope(|scope| {
            let process = scope.spawn(move || command.output().unwrap());
            let mut requests = Vec::new();
            while !process.is_finished() {
                match self.listener.accept() {
                    Ok((stream, _)) => requests.push(self.serve(stream)),
                    Err(e) if e.kind() == ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(2))
                    }
                    Err(e) => panic!("loopback accept: {e}"),
                }
            }
            let output = process.join().unwrap();
            assert_eq!(
                output.status.success(),
                success,
                "{}: {}",
                args[0],
                String::from_utf8_lossy(&output.stderr)
            );
            requests
        })
    }

    fn publish_update(&mut self, key: &Ed25519KeyPair) {
        let mut manifest: Manifest = serde_json::from_slice(&self.catalog.manifest).unwrap();
        let mut next = semver::Version::parse(&manifest.version).unwrap();
        next.patch += 1;
        manifest.version = next.to_string();
        manifest.capabilities["integrationVersion"] = manifest.version.clone().into();
        let pkg = manifest.agents.get_mut("codex").unwrap();
        pkg.version.clone_from(&manifest.version);
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        let options = SimpleFileOptions::default().compression_method(CompressionMethod::Stored);
        for (path, mut bytes) in clients::kit(&self.origin, "codex").unwrap() {
            if path == "INSTALL.txt" {
                bytes = PROMPT.to_vec();
            }
            pkg.files.insert(path.clone(), digest(&bytes));
            zip.start_file(path, options).unwrap();
            zip.write_all(&bytes).unwrap();
        }
        let bytes = zip.finish().unwrap().into_inner();
        pkg.sha256 = digest(&bytes);
        self.catalog.archives.insert(ZIP.into(), bytes);
        self.catalog.manifest = serde_json::to_vec_pretty(&manifest).unwrap();
        self.catalog.signature = Some(hex::encode(key.sign(&self.catalog.manifest)));
    }
}

#[test]
fn signed_client_sync_check_repair_update_and_rollback() {
    let root = std::env::temp_dir().join(format!(
        "symbia update {}-{}",
        std::process::id(),
        SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap()
            .as_nanos()
    ));
    fs::create_dir(&root).unwrap();
    let home = Scratch(root);
    let key_path = home.0.join("release.pk8");
    let generate = || {
        Command::new(MCP)
            .arg("--generate-release-key")
            .arg(&key_path)
            .output()
            .unwrap()
    };
    assert!(generate().status.success());
    let der = fs::read(&key_path).unwrap();
    assert!(!generate().status.success());
    assert_eq!(fs::read(&key_path).unwrap(), der);
    let key = Ed25519KeyPair::from_pkcs8(&der).unwrap();
    let public = hex::encode(key.public_key());

    let listener = TcpListener::bind("127.0.0.1:0").unwrap();
    listener.set_nonblocking(true).unwrap();
    let origin = format!("http://{}", listener.local_addr().unwrap());
    let catalog = Catalog::build(&origin, Some(&der)).unwrap();
    let mut site = Site {
        origin: origin.clone(),
        listener,
        catalog,
    };
    let install = home.0.join("managed kit");
    let dir = install.to_str().unwrap();
    let prompt = install.join("INSTALL.txt");
    let account = home.0.join(".codex");
    fs::create_dir(&account).unwrap();
    let config = account.join("config.toml");
    fs::write(&config, "user settings").unwrap();
    let sync = |path| {
        [
            "--sync-client",
            origin.as_str(),
            "codex",
            path,
            "--trust-key",
            public.as_str(),
        ]
    };

    // Valid JSON with different bytes must fail signature verification before download.
    site.catalog.manifest.push(b' ');
    let failed = site.run(&home, &sync(dir), false);
    assert!(failed.iter().any(|p| p == "/connect/manifest.sig"));
    assert!(!failed.iter().any(|p| p == ZIP));
    assert!(!prompt.exists());
    site.catalog.manifest.pop();
    site.run(&home, &sync(account.to_str().unwrap()), false);
    assert_eq!(fs::read_to_string(&config).unwrap(), "user settings");
    site.run(&home, &sync(dir), true);
    let original = fs::read(&prompt).unwrap();
    assert_ne!(original, PROMPT);
    let check = site.run(&home, &["--check-client", dir], true);
    assert!(check.iter().any(|p| p == "/connect/manifest.json"));
    assert!(!check.iter().any(|p| p == ZIP));
    assert!(
        site.run(&home, &["--check-client", dir, "--if-due"], true)
            .is_empty()
    );

    assert!(site.run(&home, &["--session-check", dir], true).is_empty());
    let update = ["--update-client", dir];
    fs::remove_file(&prompt).unwrap();
    site.run(&home, &update, true);
    assert_eq!(fs::read(&prompt).unwrap(), original);
    let previous = site.catalog.manifest.clone();
    let previous_sig = site.catalog.signature.clone();
    site.publish_update(&key);
    fs::write(&prompt, "my edits").unwrap();
    site.run(&home, &update, false);
    assert_eq!(fs::read_to_string(&prompt).unwrap(), "my edits");
    fs::write(&prompt, &original).unwrap();
    // The signature is still valid, but this archive no longer matches its digest.
    site.catalog.archives.get_mut(ZIP).unwrap().push(0);
    let rejected = site.run(&home, &update, false);
    assert!(rejected.iter().any(|p| p == ZIP));
    assert_eq!(fs::read(&prompt).unwrap(), original);
    site.catalog.archives.get_mut(ZIP).unwrap().pop();
    site.run(&home, &update, true);
    assert_eq!(fs::read(&prompt).unwrap(), PROMPT);
    assert!(
        site.run(&home, &["--rollback-client", dir], true)
            .is_empty()
    );
    // A deliberate local rollback does not weaken network downgrade checks.
    site.catalog.manifest = previous;
    site.catalog.signature = previous_sig;
    let rejected = site.run(&home, &update, false);
    assert!(!rejected.iter().any(|p| p == ZIP));
    assert_eq!(fs::read(&prompt).unwrap(), original);
    assert_eq!(fs::read_to_string(&config).unwrap(), "user settings");

    // The restored kit retains its trust anchor. Never refresh a native
    // configuration on a timer, even with a correctly signed update.
    let mut manifest: Manifest = serde_json::from_slice(&site.catalog.manifest).unwrap();
    let mut version = semver::Version::parse(&manifest.version).unwrap();
    version.patch += 2;
    manifest.version = version.to_string();
    let pkg = manifest.agents.get_mut("codex").unwrap();
    pkg.version.clone_from(&manifest.version);
    pkg.sha256 = digest(b"future kit");
    pkg.files
        .insert("config.toml".into(), digest(b"changed config"));
    let publish = |site: &mut Site, manifest: &Manifest| {
        site.catalog.manifest = serde_json::to_vec_pretty(manifest).unwrap();
        site.catalog.signature = Some(hex::encode(key.sign(&site.catalog.manifest)));
    };
    publish(&mut site, &manifest);
    let scheduled = site.run(&home, &["--update-client", dir, "--if-due"], true);
    assert!(scheduled.iter().any(|p| p == "/connect/manifest.sig"));
    assert!(!scheduled.iter().any(|p| p == ZIP));
    assert_eq!(fs::read(&prompt).unwrap(), original);
    manifest.agents.get_mut("codex").unwrap().sha256 = digest(b"same version different bytes");
    publish(&mut site, &manifest);
    assert!(!site.run(&home, &update, false).iter().any(|p| p == ZIP));
    manifest.minimum_updater_version = "9999.0.0".into();
    publish(&mut site, &manifest);
    assert!(!site.run(&home, &update, false).iter().any(|p| p == ZIP));
}
