#!/bin/bash
# Hand-started trial of this branch on a disposable GitHub Mac, never merged: two builds of it, signed with a
# throwaway certificate made here. The older one must download the newer one from a local feed by itself and install
# it at quit (Apple silicon) or by Restart now (Intel). Started by updates-signed.live.mjs with the previous image.
set -euo pipefail
[ "${CI:-}" = true ] || exit 2
cd "$(dirname "$0")/.."
export TRIAL_PART; TRIAL_PART=$(cat tests/trial-part)
# One Mac at a time: a part names its processor, and the other job ends at once. Intel is two parts, an hour is too short for one.
case "$TRIAL_PART-$ARCH" in arm-arm64 | 1-x64 | 2-x64) ;; *) echo "part $TRIAL_PART does not run on $ARCH"; exit 0 ;; esac
T="$RUNNER_TEMP/trial"; mkdir -p "$T/mnt" "$T/feed" "$T/a" "$T/b"
A=0.6.0-nightly.20261222.8 B=0.6.0-nightly.20261222.9
echo "== unit tests"
node tests/updates.test.mjs
for t in update-restart quit-admission quit-backend cli-fence-optin profile-registry sync-run sync-service sync-conflicts markdown-import profile-service update-copy update-notice preparation-bridge preparation-renderer quit-settlement profile-portable profile-preparation goal-service connection-badge dialog-focus toast-speaks; do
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
for i in 1 2 3 4; do hdiutil create -quiet -ov -volname Barkdown -srcfolder "$T/a" -format UDZO "$T/older.dmg" && break; sleep 10; done; [ -s "$T/older.dmg" ]
z="Barkdown-$B-$ARCH.zip"; ditto -c -k --keepParent "$T/b/Barkdown.app" "$T/feed/$z"
h=$(openssl dgst -sha512 -binary "$T/feed/$z" | base64 | tr -d '\n'); n=$(stat -f %z "$T/feed/$z")
printf "version: %s\nfiles:\n  - url: %s\n    sha512: %s\n    size: %s\npath: %s\nsha512: %s\nreleaseDate: '2026-12-22T12:00:00.000Z'\n" "$B" "$z" "$h" "$n" "$z" "$h" > "$T/feed/nightly-mac.yml"
# The same build again under another certificate: what macOS must refuse.
openssl req -x509 -newkey rsa:2048 -nodes -days 2 -keyout "$T/k2.pem" -out "$T/c2.pem" -subj "/CN=Barkdown stranger" -addext "keyUsage=critical,digitalSignature" -addext "extendedKeyUsage=critical,codeSigning" 2> /dev/null
openssl pkcs12 -export -legacy -inkey "$T/k2.pem" -in "$T/c2.pem" -out "$T/c2.p12" -passout pass:x 2> /dev/null || openssl pkcs12 -export -inkey "$T/k2.pem" -in "$T/c2.pem" -out "$T/c2.p12" -passout pass:x
security import "$T/c2.p12" -k trial.keychain -P x -A; security set-key-partition-list -S apple-tool:,apple:,codesign: -s -k x trial.keychain > /dev/null
sudo security add-trusted-cert -d -r trustRoot -p codeSign -k /Library/Keychains/System.keychain "$T/c2.pem"
mkdir -p "$T/c" "$T/wrong"; ditto "$T/b/Barkdown.app" "$T/c/Barkdown.app"; codesign --force --deep --sign "Barkdown stranger" --options runtime --preserve-metadata=entitlements "$T/c/Barkdown.app" 2>&1 | tail -1
ditto -c -k --keepParent "$T/c/Barkdown.app" "$T/wrong/$z"; h=$(openssl dgst -sha512 -binary "$T/wrong/$z" | base64 | tr -d '\n'); n=$(stat -f %z "$T/wrong/$z")
printf "version: %s\nfiles:\n  - url: %s\n    sha512: %s\n    size: %s\npath: %s\nsha512: %s\nreleaseDate: '2026-12-22T12:00:00.000Z'\n" "$B" "$z" "$h" "$n" "$z" "$h" > "$T/wrong/nightly-mac.yml"
python3 -m http.server 18080 --bind 127.0.0.1 --directory "$T/feed" > "$T/feed.log" 2>&1 & s1=$!
python3 -m http.server 18081 --bind 127.0.0.1 --directory "$T/wrong" > "$T/wrong.log" 2>&1 & s2=$!
trap 'kill $s1 $s2' EXIT
hashes=$(for v in a b; do codesign -dvvv "$T/$v/Barkdown.app" 2>&1 | sed -n 's/^CDHash=/cdhash:/p'; done | paste -sd, -)
echo "== update"
export SELF_UPDATE_TRIAL=1; bad=0
[ "$ARCH$TRIAL_PART" = x641 ] || TRIAL_PARTITIONS="$hashes,apple:,apple-tool:" BARKDOWN_UPDATE_URL=http://127.0.0.1:18080 BARKDOWN_TEST_DMG="$T/older.dmg" BARKDOWN_UPDATE_TO="v$B" node tests/updates-signed.live.mjs || bad=1
echo "== cases"
TRIAL_A="$T/a/Barkdown.app" TRIAL_FROM=$A TRIAL_TO=$B TRIAL_PARTITIONS="$hashes,apple:,apple-tool:" node tests/self-update-cases.live.mjs || bad=1
[ ! -s "$T/failed" ] || { echo "unit tests failed: $(cat "$T/failed")"; exit 1; }
exit $bad
