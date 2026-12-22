#!/bin/bash
# Hand-started trial of this branch on a disposable GitHub Mac, never merged: two builds of it, signed with a
# throwaway certificate made here. The older one must download the newer one from a local feed by itself and install
# it at quit (Apple silicon) or by Restart now (Intel). Started by updates-signed.live.mjs with the previous image.
set -euo pipefail
[ "${CI:-}" = true ] || exit 2
cd "$(dirname "$0")/.."
T="$RUNNER_TEMP/trial"; mkdir -p "$T/mnt" "$T/feed" "$T/a" "$T/b"
A=0.6.0-nightly.20261222.8 B=0.6.0-nightly.20261222.9
echo "== unit tests"
node tests/updates.test.mjs
for t in update-copy update-notice preparation-bridge preparation-renderer quit-settlement profile-portable profile-preparation goal-service connection-badge dialog-focus toast-speaks; do
  node --test tests/$t.test.mjs > "$T/out" 2>&1 && echo "ok $t" || { echo "FAILED $t"; tail -60 "$T/out"; echo $t >> "$T/failed"; }
done
echo "== runtime of the previous image"
hdiutil attach "$BARKDOWN_TEST_DMG" -nobrowse -readonly -mountpoint "$T/mnt" > /dev/null
cp -R "$T/mnt/Barkdown.app/Contents/Resources/runtime" "$T/runtime"; hdiutil detach "$T/mnt" > /dev/null
echo "== certificate"
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$T/k.pem" -out "$T/c.pem" -subj "/CN=Barkdown rehearsal" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" 2> /dev/null
openssl pkcs12 -export -legacy -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/c.p12" -passout pass:x 2> /dev/null || openssl pkcs12 -export -inkey "$T/k.pem" -in "$T/c.pem" -out "$T/c.p12" -passout pass:x
security create-keychain -p x trial.keychain; security set-keychain-settings trial.keychain; security unlock-keychain -p x trial.keychain
security default-keychain -s trial.keychain; security list-keychains -d user -s trial.keychain
security import "$T/c.p12" -k trial.keychain -P x -A
security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k x trial.keychain > /dev/null
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$T/c.pem"
security find-identity -v -p codesigning
for v in a b; do
  [ $v = a ] && version=$A || version=$B
  echo "== build $version"
  node ../scripts/build-mac-app.mjs "$T/runtime" --dmg --version $version --channel nightly > "$T/build-$v.log" 2>&1 || { tail -40 "$T/build-$v.log"; exit 1; }
  cat -vet release/mac*/Barkdown.app/Contents/Resources/app-update.yml; mv release/mac*/Barkdown.app "$T/$v/"
  codesign --force --deep --sign "Barkdown rehearsal" --options runtime --preserve-metadata=entitlements "$T/$v/Barkdown.app" 2>&1 | tail -1
  codesign --verify --deep --strict "$T/$v/Barkdown.app"; codesign -d -r- "$T/$v/Barkdown.app"
done
hdiutil create -quiet -volname Barkdown -srcfolder "$T/a" -format UDZO "$T/older.dmg"
z="Barkdown-$B-$ARCH.zip"; ditto -c -k --keepParent "$T/b/Barkdown.app" "$T/feed/$z"
h=$(openssl dgst -sha512 -binary "$T/feed/$z" | base64 | tr -d '\n'); n=$(stat -f %z "$T/feed/$z")
printf "version: %s\nfiles:\n  - url: %s\n    sha512: %s\n    size: %s\npath: %s\nsha512: %s\nreleaseDate: '2026-12-22T12:00:00.000Z'\n" "$B" "$z" "$h" "$n" "$z" "$h" > "$T/feed/nightly-mac.yml"
python3 -m http.server 18080 --bind 127.0.0.1 --directory "$T/feed" > "$T/feed.log" 2>&1 &
server=$!; trap 'kill $server; cat "$T/feed.log"' EXIT
hashes=$(for v in a b; do codesign -dvvv "$T/$v/Barkdown.app" 2>&1 | sed -n 's/^CDHash=/cdhash:/p'; done | paste -sd, -)
echo "== update"
SELF_UPDATE_TRIAL=1 TRIAL_PARTITIONS="$hashes,apple:,apple-tool:" BARKDOWN_UPDATE_URL=http://127.0.0.1:18080 BARKDOWN_TEST_DMG="$T/older.dmg" BARKDOWN_UPDATE_TO="v$B" node tests/updates-signed.live.mjs
[ ! -s "$T/failed" ] || { echo "unit tests failed: $(cat "$T/failed")"; exit 1; }
