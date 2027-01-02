#!/usr/bin/env bash
# Keeps a release back until every check has passed (release.yml). The build
# uploads as it goes, before the installer is opened, so the release must be a
# draft until publish-release. Refuses one that is already public with files.
#   RELEASE_TAG=v0.13.1000 GH_TOKEN=... scripts/hold-release.sh
set -euo pipefail
# Checked before anything changes, so a wrong tag leaves its release alone. The
# build refuses the same ones (release.yml, "Validate release tag").
if [[ ! "$RELEASE_TAG" =~ ^v([0-9]+)\.([0-9]+)\.([0-9]+)(-[0-9A-Za-z.-]+)?$ ]]; then
  echo "::error::$RELEASE_TAG is not a full release tag (vMAJOR.MINOR.BUILD)." >&2
  exit 1
fi
major=$((10#${BASH_REMATCH[1]})); minor=$((10#${BASH_REMATCH[2]})); build=$((10#${BASH_REMATCH[3]}))
if (( minor > 99 )) || (( minor >= 10 && build < 1000 )) || (( minor < 10 && major > 0 )); then
  echo "::error::$RELEASE_TAG is not x.xx.xxxx, so it cannot be released." >&2
  exit 1
fi
gh api "repos/$GITHUB_REPOSITORY/git/ref/tags/$RELEASE_TAG" --silent
lookup=$(mktemp)
# This finds public releases only, however old: a draft is a 404 here.
if ! release=$(gh api "repos/$GITHUB_REPOSITORY/releases/tags/$RELEASE_TAG" 2>"$lookup"); then
  if grep -q 'HTTP 404' "$lookup"; then exit 0; fi
  cat "$lookup" >&2
  exit 1
fi
if [ "$(jq '.assets | length' <<<"$release")" != 0 ]; then
  echo "::error::$RELEASE_TAG is already public and people are downloading it. Release a new version instead of rebuilding it." >&2
  exit 1
fi
# A release made on the web page is public before it has any files.
gh api --method PATCH "repos/$GITHUB_REPOSITORY/releases/$(jq -r .id <<<"$release")" -F draft=true --silent
echo "$RELEASE_TAG is a draft until it is built and checked."
