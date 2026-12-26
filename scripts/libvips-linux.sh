#!/bin/sh
# Extract the pinned native codec and notices only. Requires curl, OpenSSL and tar.
set -eu
out=$1
case "$(uname -m)" in
    x86_64) arch=x64
        expected='3VGDsRGFGVidz6AIeLWYxNlo6yZizVkEr0O3dgex6rsNHtCm6jgIj6bseSfOamn8Nq/Hcw6JZ9TxTT5ASjy+Sg==' ;;
    aarch64|arm64) arch=arm64
        expected='uobFASVW42cKPBb+Vzk/ISzq9POzJ2BurZFvZqamTctzBxcAHc8mOBg3m+kxywHoDaOFziZeTg6uCcMv3s3vkA==' ;;
    *) echo "Unsupported native codec architecture" >&2; exit 1 ;;
esac
mkdir -p "$out"
file=$(mktemp)
trap 'rm -f "$file"' EXIT
pkg="sharp-libvips-linux-$arch"
curl -fsSL --retry 3 "https://registry.npmjs.org/@img/$pkg/-/$pkg-1.3.5.tgz" -o "$file"
actual=$(openssl dgst -sha512 -binary "$file" | openssl base64 -A)
test "$actual" = "$expected"
tar -xzf "$file" -C "$out" --strip-components=1 \
    package/lib/libvips-cpp.so.8.18.8 package/README.md package/versions.json
