#!/usr/bin/env bash
# Zips the unsigned VaultPhotos.app into an IPA for Sideloadly or AltStore.
# Usage: package-unsigned-ipa.sh [folder with VaultPhotos.app] [output.ipa]
set -euo pipefail

app="${1:-build/Release-iphoneos}/VaultPhotos.app"
out="${2:-build/VaultPhotos-unsigned.ipa}"
[ -d "$app" ] || { echo "error: $app not found, build the app first" >&2; exit 1; }

work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT
mkdir -p "$work/Payload" "$(dirname "$out")"
cp -R "$app" "$work/Payload/"
out="$(cd "$(dirname "$out")" && pwd)/$(basename "$out")"
rm -f "$out"
(cd "$work" && zip -qr -9 "$out" Payload)
echo "packaged $out"
