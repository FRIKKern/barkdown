# PROOF BRANCH, never merged: the new tests against the fix (must pass) and against the old code (must fail).
cd app
echo "=== WITH THE FIX"
node --test --test-reporter=tap tests/clip.test.mjs tests/markdown-import.test.mjs tests/doc-html.test.mjs tests/note-export.test.mjs tests/portabledoc-lossless.test.mjs tests/portabledoc-ordered-list.test.mjs tests/migration-preflight.test.mjs tests/migration-native-source.test.mjs > ../new.tap; new=$?
grep -E "^ *not ok|^# (pass|fail) " ../new.tap
node tests/portabledoc.test.mjs || new=1
cp ../proof/clip.js ../proof/markdown.js shared/
echo "=== WITH THE OLD CODE"
node --test --test-reporter=tap tests/clip.test.mjs tests/markdown-import.test.mjs > ../old.tap; old=$?
grep -E "^ *not ok|^# (pass|fail) " ../old.tap
[ $new = 0 ] && [ $old != 0 ] && echo "PROOF HOLDS" || { echo "PROOF FAILS"; grep -A25 -E "^ *not ok" ../new.tap | head -120; exit 1; }
