#!/usr/bin/env bash
# Install the packed nekko-agent and engine packages on clean Linux systems and run
# them, as someone who just typed `npm install` would. Nothing is added to the
# images but Node, so a library or certificate they lack shows here, not on a
# person's computer (#6019).
#
#   npm-install-test.sh <folder of .tgz packages> <version>
#
# Needs Docker, and Node on this machine: its folder is mounted into each container.
set -euo pipefail

packed=$(cd "${1:?folder of packages}" && pwd)
version=${2:?version}
node_home=${NODE_HOME:-$(dirname "$(dirname "$(readlink -f "$(command -v node)")")")}

inside='
set -eu
export PATH=/opt/node/bin:$PATH HOME=/root npm_config_update_notifier=false
mkdir /work && cd /work
npm init -y >/dev/null
# The other platforms of this version are not on npm yet: optional, so npm skips them.
npm install --no-audit --no-fund /packed/*.tgz
engine=$(echo node_modules/@nekko-labs/nekkod-linux-*/bin/nekkod)
if ldd "$engine" | grep -E "not found|libssl|libcrypto"; then
  echo "the engine needs a library this system may not have" >&2
  exit 1
fi
test "$("$engine" --version)" = "nekkod $VERSION"
test "$(npx --no-install nekko-agent --version)" = "$VERSION"
npx --no-install nekko-agent status
# Through the engine: an HTTPS search of Hugging Face, on an image with no certificates of its own.
for try in 1 2 3; do
  if npx --no-install nekko-agent local search qwen --json >found.json && grep -qi qwen found.json; then
    echo "HTTPS works"
    exit 0
  fi
  sleep $((try * 5))
done
echo "the engine could not search over HTTPS" >&2
cat found.json >&2
exit 1
'

failed=()
for image in debian:12-slim debian:13-slim ubuntu:22.04; do
  echo "::group::$image"
  docker run --rm --memory 2g -e VERSION="$version" -v "$packed:/packed:ro" -v "$node_home:/opt/node:ro" "$image" sh -c "$inside" || failed+=("$image")
  echo "::endgroup::"
done
if (( ${#failed[@]} )); then
  echo "::error::nekko-agent does not install and run on: ${failed[*]}"
  exit 1
fi
echo "nekko-agent $version installs and runs on every image"
