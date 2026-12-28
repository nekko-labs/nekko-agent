#!/usr/bin/env bash
# What a Linux nekkod for npm is built with, in an ubuntu:22.04 container
# (.github/workflows/nekkod-npm.yml), so that it starts on glibc 2.35 and later.
#
#   nekkod-linux.sh tools                 the compiler and headers (as root)
#   nekkod-linux.sh onnxruntime <dir>     Microsoft's shared ONNX Runtime and its licenses
#
# The static ONNX Runtime ort downloads needs glibc 2.38 and GCC 13's libstdc++.
# Microsoft's own build of the same version needs only glibc 2.27. Build with
#   ORT_LIB_LOCATION=<dir> ORT_PREFER_DYNAMIC_LINK=1 cargo build -p nekkod --release --locked
# and ship libonnxruntime.so.1 beside the binary.
set -euo pipefail

ORT_VERSION=1.28.3

case "${1:-}" in
  tools)
    export DEBIAN_FRONTEND=noninteractive
    apt-get update -qq
    # libssl-dev is for build scripts that download over HTTPS; nekkod itself does not link it.
    apt-get install -y -qq --no-install-recommends build-essential ca-certificates curl git libssl-dev pkg-config
    ;;
  onnxruntime)
    dir=${2:?where to put it}
    case "$(uname -m)" in
      x86_64) name=onnxruntime-linux-x64-$ORT_VERSION; sha=db14e4863bd37893fc59729d986ab2a0d043d10b7d44da1913c4982b7e3d009c ;;
      aarch64) name=onnxruntime-linux-aarch64-$ORT_VERSION; sha=6c6b1ae96d7b0be9f555092857c6a4f2b0b5587a5298d732d9e52e8253038ce7 ;;
      *) echo "no ONNX Runtime for $(uname -m)" >&2; exit 1 ;;
    esac
    mkdir -p "$dir"
    archive=$(mktemp)
    curl -fsSL --retry 3 -o "$archive" "https://github.com/microsoft/onnxruntime/releases/download/v$ORT_VERSION/$name.tgz"
    echo "$sha  $archive" | sha256sum -c -
    # Under the name the loader asks for (its SONAME), and the one the linker does.
    tar xzOf "$archive" "$name/lib/libonnxruntime.so.$ORT_VERSION" > "$dir/libonnxruntime.so.1"
    ln -sf libonnxruntime.so.1 "$dir/libonnxruntime.so"
    tar xzOf "$archive" "$name/LICENSE" > "$dir/ONNXRUNTIME_LICENSE"
    tar xzOf "$archive" "$name/ThirdPartyNotices.txt" > "$dir/ONNXRUNTIME_NOTICES"
    ;;
  *) echo "usage: nekkod-linux.sh tools | onnxruntime <dir>" >&2; exit 2 ;;
esac
