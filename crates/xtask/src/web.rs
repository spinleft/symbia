use anyhow::{Context, Result, ensure};
use flate2::{Compression, write::GzEncoder};
use sha2::{Digest, Sha256};
use std::{
    env, fs,
    io::Write,
    path::{Path, PathBuf},
    process::{self, Command},
};

const WASM: &str = "wasm32-unknown-unknown";
const FILES: [&str; 6] = [
    "reader.js",
    "symbia_web.js",
    "symbia_web_bg.wasm",
    "IBMPlexSans-OFL.txt",
    "NotoSansSC-OFL.txt",
    "client-api.txt",
];

fn run(cmd: &mut Command) -> Result<()> {
    ensure!(cmd.status()?.success(), "failed to run {cmd:?}");
    Ok(())
}

fn patch_size_bridge(bindings: &Path) -> Result<()> {
    // Some mobile browsers report CSS pixels in the physical box. GPUI
    // divides this by DPR. Correct just that case in the generated module.
    let js = fs::read_to_string(bindings)?;
    let access = "const ret = arg0.devicePixelContentBoxSize;";
    ensure!(
        js.matches(access).count() == 1,
        "review ResizeObserver bridge for this wasm-bindgen version"
    );
    fs::write(bindings, js.replace(access, r#"
            const ret = arg0.devicePixelContentBoxSize;
            const box = ret?.[0], rect = arg0.contentRect, dpr = window.devicePixelRatio;
            if (box && dpr > 1 && Math.abs(box.inlineSize - rect.width) <= 1 &&
                Math.abs(box.blockSize - rect.height) <= 1 && Math.abs(box.inlineSize - rect.width * dpr) > 1) {
                return [{ inlineSize: Math.round(rect.width * dpr), blockSize: Math.round(rect.height * dpr) }];
            }"#))?;
    Ok(())
}

fn publish(out: &Path, stage: &Path, release: bool) -> Result<()> {
    let mut hash = Sha256::new();
    for name in FILES {
        let data = fs::read(stage.join(name))?;
        hash.update(name);
        hash.update(data.len().to_string());
        hash.update(&data);
        if name.ends_with(".txt") {
            continue;
        }
        let mut gz = GzEncoder::new(
            fs::File::create(stage.join(format!("{name}.gz")))?,
            Compression::best(),
        );
        gz.write_all(&data)?;
        gz.finish()?;
        let mut br = fs::File::create(stage.join(format!("{name}.br")))?;
        let params = brotli::enc::BrotliEncoderParams {
            quality: if release { 11 } else { 5 },
            ..Default::default()
        };
        brotli::BrotliCompress(&mut &data[..], &mut br, &params)?;
        println!(
            "{name}: {} bytes ({} Brotli)",
            data.len(),
            br.metadata()?.len()
        );
    }
    let tag = hex::encode(&hash.finalize()[..12]);
    let dest = out.join(&tag);
    // Publish the pointer only after the bundle is complete.
    fs::create_dir_all(&dest)?;
    for entry in fs::read_dir(stage)? {
        let entry = entry?;
        ensure!(
            entry.file_type()?.is_file(),
            "unexpected wasm-bindgen output"
        );
        fs::rename(entry.path(), dest.join(entry.file_name()))?;
    }
    let temp = stage.join("current.txt");
    fs::write(&temp, format!("{tag}\n"))?;
    fs::rename(temp, out.join("current.txt"))?;
    fs::remove_dir(stage)?;
    println!("GPUI Web: {}", dest.display());
    Ok(())
}

pub fn build(release: bool) -> Result<()> {
    let target = PathBuf::from(env::var_os("CARGO_TARGET_DIR").unwrap_or_else(|| "target".into()));
    let out =
        PathBuf::from(env::var_os("SYMBIA_GPUI_DIR").unwrap_or_else(|| "target/gpui-web".into()));
    let bindgen = env::var_os("WASM_BINDGEN").unwrap_or_else(|| "wasm-bindgen".into());
    let lock = fs::read_to_string("Cargo.lock")?;
    let pattern = regex::Regex::new(r#"(?m)^name = "wasm-bindgen"\s+version = "([^"]+)""#)?;
    let version = &pattern
        .captures(&lock)
        .context("missing wasm-bindgen in Cargo.lock")?[1];
    let cli = Command::new(&bindgen).arg("--version").output();
    ensure!(
        cli.is_ok_and(|v| v.status.success()
            && String::from_utf8_lossy(&v.stdout).trim() == format!("wasm-bindgen {version}")),
        "install matching tool: cargo install wasm-bindgen-cli --locked --version {version}"
    );
    let mut cargo = Command::new(env!("CARGO"));
    cargo
        .args([
            "build",
            "--locked",
            "-p",
            "symbia-web",
            "--target",
            WASM,
            "--target-dir",
        ])
        .arg(&target);
    if release {
        cargo.arg("--release");
    }
    run(&mut cargo)?;
    let stage = out.join(format!(".build-{}", process::id()));
    fs::create_dir_all(&out)?;
    fs::create_dir(&stage)?;
    let mut cmd = Command::new(bindgen);
    cmd.arg(
        target
            .join(WASM)
            .join(if release { "release" } else { "debug" })
            .join("symbia_web.wasm"),
    )
    .args(["--target", "web", "--no-typescript", "--out-dir"])
    .arg(&stage);
    if release {
        cmd.args(["--remove-name-section", "--remove-producers-section"]);
    }
    run(&mut cmd)?;
    patch_size_bridge(&stage.join("symbia_web.js"))?;
    for (source, name) in [
        ("reader.js", FILES[0]),
        ("fonts/OFL.txt", FILES[3]),
        ("fonts/NotoSansSC-OFL.txt", FILES[4]),
        ("client-api.txt", FILES[5]),
    ] {
        fs::copy(Path::new("crates/web").join(source), stage.join(name))?;
    }
    publish(&out, &stage, release)
}
