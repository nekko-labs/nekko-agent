#!/usr/bin/env bash
# An LGPL-only ffmpeg for macOS (Apple silicon), the one Voice downloads when
# the computer has no ffmpeg of its own (crates/nekkod/src/voice_packs.rs).
# No prebuilt LGPL build exists for macOS, so CI builds this one from pinned
# sources and publishes it, with those sources and this script, as the
# release `ffmpeg-lgpl-macos-<version>` (.github/workflows/ffmpeg-lgpl-macos.yml).
#
# LGPL only: no --enable-gpl, no --enable-nonfree, no x264/x265/fdk-aac.
# H.264 and AAC come from Apple's VideoToolbox and AudioToolbox; MP3 from LAME
# (LGPL-2.0). Subtitles go in as a soft track (mov_text), so libass is left out.
#
#   scripts/ffmpeg/build-macos-lgpl.sh <work-dir> <out-dir>
set -euo pipefail

FFMPEG_VERSION=8.1.4
FFMPEG_SHA256=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
LAME_VERSION=3.100
LAME_SHA256=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e

work=${1:?work dir}
out=${2:?out dir}
mkdir -p "$work" "$out"
work=$(cd "$work" && pwd)
out=$(cd "$out" && pwd)
prefix="$work/prefix"
jobs=$(sysctl -n hw.ncpu)
export MACOSX_DEPLOYMENT_TARGET=13.0

# A fresh copy of a folder under the work dir.
fresh() {
  case "$1" in "$work"/*) ;; *) echo "refusing to clear $1" >&2; exit 1 ;; esac
  if [ -d "$1" ]; then rm -r "$1"; fi
}

fetch() { # url file sha256
  if [ ! -f "$work/$2" ]; then curl -fsSL --retry 3 -o "$work/$2" "$1"; fi
  echo "$3  $work/$2" | shasum -a 256 -c -
}
fetch "https://ffmpeg.org/releases/ffmpeg-$FFMPEG_VERSION.tar.xz" "ffmpeg-$FFMPEG_VERSION.tar.xz" "$FFMPEG_SHA256"
fetch "https://downloads.sourceforge.net/project/lame/lame/$LAME_VERSION/lame-$LAME_VERSION.tar.gz" "lame-$LAME_VERSION.tar.gz" "$LAME_SHA256"

# LAME, static.
fresh "$work/lame-$LAME_VERSION"
tar -xf "$work/lame-$LAME_VERSION.tar.gz" -C "$work"
(
  cd "$work/lame-$LAME_VERSION"
  # 3.100 exports a symbol its own sources no longer define.
  sed -i '' '/lame_init_old/d' include/libmp3lame.sym
  ./configure --prefix="$prefix" --disable-shared --enable-static --disable-frontend --disable-dependency-tracking >/dev/null
  make -j"$jobs" >/dev/null
  make install >/dev/null
)

# ffmpeg, static, LGPL.
fresh "$work/ffmpeg-$FFMPEG_VERSION"
tar -xf "$work/ffmpeg-$FFMPEG_VERSION.tar.xz" -C "$work"
config=(--prefix="$prefix" --arch=arm64 --cc=clang --enable-static --disable-shared --enable-pic
  --disable-autodetect --enable-videotoolbox --enable-audiotoolbox --enable-zlib --enable-libmp3lame
  --disable-ffplay --disable-doc --disable-debug --disable-network
  --extra-cflags="-I$prefix/include" --extra-ldflags="-L$prefix/lib")
(
  cd "$work/ffmpeg-$FFMPEG_VERSION"
  ./configure "${config[@]}" >/dev/null
  make -j"$jobs" >/dev/null
  make install >/dev/null
)

# What it is: LGPL, with the encoders and filters Voice uses, linked only to the OS.
# Each listing is read whole first: `grep -q` on a pipe would end ffmpeg early
# (SIGPIPE), which pipefail reports as a failure.
bin="$prefix/bin"
licence=$("$bin/ffmpeg" -hide_banner -L)
buildconf=$("$bin/ffmpeg" -hide_banner -buildconf)
encoders=$("$bin/ffmpeg" -hide_banner -encoders)
filters=$("$bin/ffmpeg" -hide_banner -filters)
grep -q "GNU Lesser General Public" <<<"$licence" || { echo "not an LGPL build" >&2; exit 1; }
if grep -E -- "--enable-(gpl|nonfree)" <<<"$buildconf"; then echo "GPL or nonfree enabled" >&2; exit 1; fi
for enc in libmp3lame aac_at aac h264_videotoolbox mov_text pcm_s16le; do
  grep -qw "$enc" <<<"$encoders" || { echo "missing encoder $enc" >&2; exit 1; }
done
for f in loudnorm afftdn silenceremove amix sidechaincompress volume aresample atrim concat; do
  grep -qw "$f" <<<"$filters" || { echo "missing filter $f" >&2; exit 1; }
done
"$bin/ffmpeg" -hide_banner -loglevel error -f lavfi -i "sine=frequency=440:duration=1" -af loudnorm -c:a libmp3lame -y "$work/check.mp3"
if otool -L "$bin/ffmpeg" | tail -n +2 | grep -v -E "^\s*/(usr/lib|System/Library)/"; then echo "links outside the OS" >&2; exit 1; fi

# The package, and the sources it was built from (the LGPL source offer).
name="ffmpeg-$FFMPEG_VERSION-macos-arm64-lgpl"
stage="$work/$name"
fresh "$stage"
mkdir -p "$stage"
cp "$bin/ffmpeg" "$bin/ffprobe" "$stage/"
cp "$work/ffmpeg-$FFMPEG_VERSION/COPYING.LGPLv2.1" "$work/ffmpeg-$FFMPEG_VERSION/LICENSE.md" "$stage/"
cp "$work/lame-$LAME_VERSION/COPYING" "$stage/COPYING.LAME"
{
  echo "ffmpeg $FFMPEG_VERSION for macOS arm64, LGPL-2.1-or-later, built by Nekko Agent's CI."
  echo "LAME $LAME_VERSION (LGPL-2.0-or-later) is linked statically."
  echo "Sources: ffmpeg-$FFMPEG_VERSION.tar.xz and lame-$LAME_VERSION.tar.gz in the same release,"
  echo "first from https://ffmpeg.org/releases/ and https://sourceforge.net/projects/lame/."
  echo "Built with scripts/ffmpeg/build-macos-lgpl.sh; configure:"
  sed -n 's/^ *//p' <<<"$buildconf" | grep -- '^--'
  echo "You may use your own ffmpeg instead: set its path in Nekko Agent's Settings > Voice downloads."
} > "$stage/README-NEKKO.txt"
tar -C "$work" -cJf "$out/$name.tar.xz" "$name"
cp "$work/ffmpeg-$FFMPEG_VERSION.tar.xz" "$work/lame-$LAME_VERSION.tar.gz" "$out/"
cp "$0" "$out/build-macos-lgpl.sh"
(cd "$out" && shasum -a 256 ./*.tar.* build-macos-lgpl.sh | sed 's#  \./#  #' > SHA256SUMS && cat SHA256SUMS)
