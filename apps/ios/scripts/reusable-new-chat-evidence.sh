#!/bin/bash
# Capture #4546 locally without commits, a visible Simulator, or a shared build directory.
set -euo pipefail
side=${1:-}
if [[ $# != 1 || ( $side != before && $side != after ) ]]; then
    echo "Usage: $0 before|after" >&2
    exit 2
fi
repo=$(git -C "$(dirname "$0")" rev-parse --show-toplevel)
cd "$repo"
base=032fc06074fd4c7545c24b8384f22a0f8a988384
runtime=com.apple.CoreSimulator.SimRuntime.iOS-27-0
type=com.apple.CoreSimulator.SimDeviceType.iPhone-17-Pro
fixture=apps/ios/App/Views/NewChatFixture.swift
harness=apps/ios/UITests/ReusableNewChatEvidenceTests.swift
parent="$repo/.shots/ios-evidence/4546-reusable-new-chat/$side"
mkdir -p "$parent"
out=$(mktemp -d "$parent/run.XXXXXX")
scratch=$(mktemp -d "${TMPDIR%/}/nekko-4546.XXXXXX")
device=
video=
cleanup() {
    if [[ -n $video ]]; then kill -INT "$video" 2>/dev/null || true; wait "$video" || true; fi
    if [[ -n $device ]]; then
        xcrun simctl shutdown "$device" || true
        xcrun simctl delete "$device" || true
    fi
    git -C "$repo" worktree remove --force "$scratch/src" || true
    rmdir "$scratch" || true
}
trap cleanup EXIT
trap 'exit 130' INT
trap 'exit 143' TERM
head=$base
if [[ $side == after ]]; then head=$(git rev-parse HEAD); fi
echo "Capturing $side: $out"
git worktree add --detach "$scratch/src" "$head"
tree="$scratch/src"
if [[ $side == after ]]; then
    git diff --binary "$head" -- apps/ios vendor/mermaid > "$out/worktree.patch"
    if [[ -s $out/worktree.patch ]]; then git -C "$tree" apply --binary "$out/worktree.patch"; fi
    git ls-files -z --others --exclude-standard -- apps/ios vendor/mermaid |
    while IFS= read -r -d '' file; do
        mkdir -p "$tree/$(dirname "$file")"
        cp -pP "$file" "$tree/$file"
    done
    git -C "$tree" ls-files -z --others --exclude-standard -- apps/ios vendor/mermaid |
        tar -c -C "$tree" -f "$out/untracked.tar" --null -T -
fi
cp "$fixture" "$tree/$fixture"
cp "$harness" "$tree/$harness"
{
    printf 'app=%s\nside=%s\ndevice=%s runtime=%s\n' "$head" "$side" "$type" "$runtime"
    xcodebuild -version
    cd "$tree"
    shasum -a 256 "$fixture" "$harness"
    for snapshot in "$out/worktree.patch" "$out/untracked.tar"; do
        if [[ -f $snapshot ]]; then shasum -a 256 "$snapshot"; fi
    done
} > "$out/revisions.txt"
cd "$tree/apps/ios"
exec 3>&1
exec >>"$out/build.log" 2>&1
xcodegen generate
device=$(xcrun simctl create "Nekko-4546-Reusable-$side" "$type" "$runtime")
common=(-project NekkoNative.xcodeproj -scheme NekkoNative -configuration Debug
        -destination "platform=iOS Simulator,id=$device" -derivedDataPath "$tree/DerivedData"
        CODE_SIGNING_ALLOWED=YES CODE_SIGN_IDENTITY=- DEVELOPMENT_TEAM= COMPILER_INDEX_STORE_ENABLE=NO)
echo "Building $side on $device (log: $out/build.log)" >&3
xcodebuild "${common[@]}" build-for-testing
xcrun simctl boot "$device"
xcrun simctl bootstatus "$device" -b
xcrun simctl ui "$device" appearance light
xcrun simctl status_bar "$device" override --time '9:41' --batteryState charged --batteryLevel 100
if [[ $side == after ]]; then
    xcrun simctl io "$device" recordVideo --codec=h264 "$out/interaction.mp4" &
    video=$!
fi
echo "Testing $side on $device" >&3
export TEST_RUNNER_NEKKO_REUSABLE_BEFORE=0
if [[ $side == before ]]; then export TEST_RUNNER_NEKKO_REUSABLE_BEFORE=1; fi
status=0
xcodebuild "${common[@]}" -parallel-testing-enabled NO -resultBundlePath "$out/evidence.xcresult" \
    test-without-building -only-testing:NekkoNativeUITests/ReusableNewChatEvidenceTests || status=$?
if [[ -n $video ]]; then kill -INT "$video" 2>/dev/null || true; wait "$video" || true; video=; fi
xcrun xcresulttool export attachments --path "$out/evidence.xcresult" --output-path "$out/shots"
# Preserve the exported manifest while making the evidence PNGs easy to find.
node - "$out/shots" <<'JS'
const fs = require('node:fs');
const path = require('node:path');
const dir = process.argv[2];
const manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'));
let shots = 0;
for (const test of manifest) for (const a of test.attachments ?? []) {
    const match = /^(iphone-new-chat-[a-z-]+)(?:_\d+_[0-9a-f-]+)?\.png$/i.exec(a.suggestedHumanReadableName ?? '');
    if (!match) continue;
    fs.copyFileSync(path.join(dir, a.exportedFileName), path.join(dir, `${match[1]}.png`), fs.constants.COPYFILE_EXCL);
    shots++;
}
if (!shots) throw new Error('No named New Chat screenshots exported');
JS
if [[ $status == 0 ]]; then echo "Captured $side: $out/shots" >&3; fi
exit "$status"
