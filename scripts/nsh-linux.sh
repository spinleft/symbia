#!/bin/sh
# Usage: sh scripts/nsh-linux.sh DEST [web|android]
# The CLI and the runtime must come from the same NSH release.
set -eu
dest=${1:?Pass the installation directory}
platform=${2:-web}
version=0.11.1
case "$(uname -m)" in
    x86_64) arch=x86_64; cli=2458511b198e31e2c561a5ca4ac34bc84d0f4bcf3359eff6980d3c23385087b5 ;;
    arm64|aarch64) arch=arm64; cli=e5e0d2682134d42f060d3e081e18db92f96632b795269995d5ddeb85867a2e23 ;;
    *) echo 'NSH requires Linux x86-64 or ARM64' >&2; exit 1 ;;
esac
case "$platform" in
    web) component=ff93fe790e0443219fe157598dee6bf35bc5cd7c7b6cfbd9a352f2ad72d613f3 ;;
    android) component=551749d79b656a8e786e6e30d475a055b6c01798676589b17dfd4e08494f8f89 ;;
    *) echo 'Expected web or android' >&2; exit 1 ;;
esac
mkdir -p "$dest"
archive=$(mktemp)
trap 'rm -f "$archive"' EXIT
extract() {
    name=$1
    digest=$2
    shift 2
    curl --proto '=https' --proto-redir '=https' -fsSL --retry 3 \
        "https://github.com/longbridge/nsh/releases/download/v$version/nsh-$name.tar.gz" -o "$archive"
    printf '%s  %s\n' "$digest" "$archive" | sha256sum --check -
    tar -xzf "$archive" -C "$dest" "$@"
}
# Building a web or Android app doesn't need the Linux GTK runtime.
extract "linux-$arch" "$cli" nsh/bin/nsh nsh/LICENSE-APACHE
extract "$platform" "$component"
"$dest/nsh/bin/nsh" --version
