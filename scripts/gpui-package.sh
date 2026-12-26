#!/usr/bin/env bash
# Build on the current host. On macOS the editable instance stays outside the app.
set -euo pipefail

if (( $# > 1 )); then
  printf '%s\n' "Usage: bash scripts/gpui-package.sh [public-reading-url]" >&2
  exit 2
fi
instance=${1-http://127.0.0.1:3000/}
root=$(cd "$(dirname "$0")/.." && pwd -P)
cd "$root"
host=$(rustc -vV | sed -n 's/^host: //p')
case "$(uname -s):$(uname -m):$host" in
  Linux:x86_64:x86_64-unknown-linux-gnu) platform=linux-x64 ;;
  Darwin:arm64:aarch64-apple-darwin) platform=macos-arm64 ;;
  Darwin:x86_64:x86_64-apple-darwin) platform=macos-x64 ;;
  *) printf '%s\n' 'Use a native Linux x64 GNU or macOS arm64/x64 Rust toolchain.' >&2
     exit 2 ;;
esac
if [[ -n "${CARGO_BUILD_TARGET:-}" && "$CARGO_BUILD_TARGET" != "$host" ]]; then
  printf '%s\n' 'Cross compilation is not supported by this native packaging script.' >&2
  exit 2
fi

cargo build --locked --release --target "$host" -p symbia-desktop
binary="${CARGO_TARGET_DIR:-target}/$host/release/symbia-desktop"
"$binary" --check-instance "$instance"

out="$root/target/packages"
mkdir -p "$out"
work=$(mktemp -d "$out/.desktop-build.XXXXXXXX")
cleanup() {
  case "$work" in
    "$out"/.desktop-build.????????) rm -rf -- "$work" ;;
  esac
}
trap cleanup EXIT
name="symbia-desktop-$platform"
archive="$name.tar.gz"
stage="$work/$name"
mkdir -p "$stage" "$work/check"
printf '%s\n' "$instance" > "$stage/instance.txt"
cp LICENSE "$stage/LICENSE.txt"
cp crates/web/fonts/OFL.txt "$stage/IBMPlexSans-OFL.txt"
cp crates/web/fonts/NotoSansSC-OFL.txt "$stage/NotoSansSC-OFL.txt"
cp crates/desktop/README.md "$stage/README.md"
if [[ $platform == macos-* ]]; then
  bundle="$stage/Symbia.app/Contents"
  mkdir -p "$bundle/MacOS"
  program=Symbia.app/Contents/MacOS/symbia-desktop
  cat > "$bundle/Info.plist" <<'PLIST'
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>CFBundleName</key><string>Symbia</string>
  <key>CFBundleIdentifier</key><string>org.symbia.desktop</string>
  <key>CFBundlePackageType</key><string>APPL</string>
  <key>CFBundleExecutable</key><string>symbia-desktop</string>
  <key>CFBundleShortVersionString</key><string>0.1.0</string>
  <key>CFBundleVersion</key><string>1</string>
  <key>NSHighResolutionCapable</key><true/>
</dict></plist>
PLIST
  plutil -lint "$bundle/Info.plist"
  sha=(shasum -a 256)
else
  program=symbia-desktop
  sha=(sha256sum)
fi
install -m 755 "$binary" "$stage/$program"
COPYFILE_DISABLE=1 tar -czf "$work/$archive" -C "$work" "$name"
tar -xzf "$work/$archive" -C "$work/check"
diff -r "$stage" "$work/check/$name"
cmp "$binary" "$work/check/$name/$program"
"$work/check/$name/$program" --check-instance
(
  cd "$work"
  "${sha[@]}" "$archive" > "$archive.sha256"
  "${sha[@]}" -c "$archive.sha256"
)
mv "$work/$archive" "$work/$archive.sha256" "$out/"
printf 'Verified %s/%s and checksum\n' "$out" "$archive"
