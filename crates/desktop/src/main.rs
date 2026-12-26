#![cfg_attr(all(windows, not(debug_assertions)), windows_subsystem = "windows")]
use std::path::{Path, PathBuf};
use symbia_client::Endpoint;

fn instance_file(executable: &Path) -> Option<PathBuf> {
    let folder = executable.parent()?;
    let root = if folder.ends_with("Contents/MacOS") {
        // Keep mutable configuration outside the macOS application bundle.
        folder.parent()?.parent()?.parent()?
    } else {
        folder
    };
    Some(root.join("instance.txt"))
}

fn packaged_url(url: &str) -> bool {
    !url.contains(['?', '#', '@', '\\'])
        && !url.chars().any(char::is_whitespace)
        && Endpoint::parse(url).is_some()
}

fn configured_address() -> Option<String> {
    let text = std::fs::read_to_string(instance_file(&std::env::current_exe().ok()?)?).ok()?;
    let url = text.trim_start_matches('\u{feff}').trim();
    Some(url.to_owned())
}

fn main() {
    if std::env::args().nth(1).as_deref() == Some("--check-instance") {
        let url = std::env::args().nth(2).or_else(configured_address);
        if !url.as_deref().is_some_and(packaged_url) {
            eprintln!(
                "Choose a public HTTPS reading path or loopback HTTP demo without credentials or parameters."
            );
            std::process::exit(2);
        }
        return;
    }
    let url = std::env::args()
        .nth(1)
        .or_else(configured_address)
        .unwrap_or_else(|| "http://127.0.0.1:3000/".to_owned());
    let Some((api, location)) = Endpoint::parse(&url) else {
        eprintln!("Expected an HTTPS Symbia reading URL or a loopback demo address.");
        std::process::exit(2);
    };
    symbia_ui::launch(gpui_platform::application(), api, location);
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn packaged_desktop_uses_public_addresses_only() {
        for raw in ["http://localhost:3000/", "https://community.example/i/post"] {
            assert!(packaged_url(raw));
        }
        for raw in [
            "https://name@community.example/",
            "http://community.example/",
            "https://community.example/settings",
            "https://community.example/?token=demo",
            "https://community.example/#data",
        ] {
            assert!(!packaged_url(raw));
        }
    }
    #[test]
    fn mutable_config_is_next_to_app_or_executable() {
        for binary in [
            "test/symbia-desktop",
            "test/Symbia.app/Contents/MacOS/symbia-desktop",
        ] {
            assert_eq!(
                instance_file(Path::new(binary)).unwrap(),
                Path::new("test/instance.txt")
            );
        }
    }
}
