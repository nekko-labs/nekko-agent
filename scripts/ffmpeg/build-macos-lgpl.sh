#!/usr/bin/env bash
# An LGPL-only ffmpeg for macOS (Apple silicon), the one Voice downloads when
# the computer has no ffmpeg of its own (crates/nekkod/src/voice_packs.rs).
# No prebuilt LGPL build exists for macOS, so CI builds this one from pinned
# sources and publishes it, with those sources and this script, as the
# release `ffmpeg-lgpl-macos-<package version>` (.github/workflows/ffmpeg-lgpl-macos.yml).
#
# LGPL only: no --enable-gpl, no --enable-nonfree, no x264/x265/fdk-aac.
# H.264 and AAC come from Apple's VideoToolbox and AudioToolbox; MP3 from LAME
# (LGPL-2.0). Subtitles can be burned into the picture (the `subtitles` filter,
# libass, ISC) with FreeType (used under the FreeType Licence, not the GPL),
# FriBidi (LGPL-2.1) and HarfBuzz (MIT); fonts come from macOS through CoreText.
# Every library is static and pinned by sha256.
#
#   scripts/ffmpeg/build-macos-lgpl.sh <work-dir> <out-dir>
set -euo pipefail

FFMPEG_VERSION=8.1.4
# The release is ffmpeg-lgpl-macos-$PACKAGE_VERSION: bump the revision on any change
# to what is built, so a published release is never replaced.
PACKAGE_VERSION=8.1.4-2
FFMPEG_SHA256=8155bdaf6640bfcec206d543a152832d1737a225eb64edf7d9e4f912f0f04bac
LAME_VERSION=3.100
LAME_SHA256=ddfe36cab873794038ae2c1210557ad34857a4b6bdc515785d1da9e175b1da1e
FREETYPE_VERSION=2.14.3
FREETYPE_SHA256=36bc4f1cc413335368ee656c42afca65c5a3987e8768cc28cf11ba775e785a5f
FRIBIDI_VERSION=1.0.18
FRIBIDI_SHA256=1de5e8073d035388b71d0b2d452b1da1f8caeea8a7702997b401fe1b6250727f
HARFBUZZ_VERSION=15.2.0
HARFBUZZ_SHA256=e2ec49090744383cdbe7df808c1cedaafba06a97be8dc4211fe546ba585f12cb
LIBASS_VERSION=0.17.5
LIBASS_SHA256=2dca25c0e0c837ddf00b52011b3f82cac1e4ddd3ad018227806b0c2288864acc
# Build tools only (HarfBuzz builds with meson); nothing from them is shipped.
MESON_VERSION=1.9.1
NINJA_VERSION=1.13.0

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
fetch "https://download.savannah.gnu.org/releases/freetype/freetype-$FREETYPE_VERSION.tar.xz" "freetype-$FREETYPE_VERSION.tar.xz" "$FREETYPE_SHA256"
fetch "https://github.com/fribidi/fribidi/releases/download/v$FRIBIDI_VERSION/fribidi-$FRIBIDI_VERSION.tar.xz" "fribidi-$FRIBIDI_VERSION.tar.xz" "$FRIBIDI_SHA256"
fetch "https://github.com/harfbuzz/harfbuzz/releases/download/$HARFBUZZ_VERSION/harfbuzz-$HARFBUZZ_VERSION.tar.xz" "harfbuzz-$HARFBUZZ_VERSION.tar.xz" "$HARFBUZZ_SHA256"
fetch "https://github.com/libass/libass/releases/download/$LIBASS_VERSION/libass-$LIBASS_VERSION.tar.xz" "libass-$LIBASS_VERSION.tar.xz" "$LIBASS_SHA256"

# meson and ninja for HarfBuzz, in a venv inside the work dir.
if [ ! -x "$work/tools/bin/meson" ]; then
  python3 -m venv "$work/tools"
  "$work/tools/bin/pip" -q install "meson==$MESON_VERSION" "ninja==$NINJA_VERSION"
fi
export PATH="$work/tools/bin:$PATH"
export PKG_CONFIG_PATH="$prefix/lib/pkgconfig"

unpack() { # name-version
  fresh "$work/$1"
  tar -xf "$work/$1.tar.xz" -C "$work"
}

# FreeType, static, under the FreeType Licence (FTL); no optional libraries.
unpack "freetype-$FREETYPE_VERSION"
(
  cd "$work/freetype-$FREETYPE_VERSION"
  ./configure --prefix="$prefix" --disable-shared --enable-static --with-zlib=no --with-bzip2=no \
    --with-png=no --with-harfbuzz=no --with-brotli=no >/dev/null
  make -j"$jobs" >/dev/null
  make install >/dev/null
)

# FriBidi (LGPL-2.1), static.
unpack "fribidi-$FRIBIDI_VERSION"
(
  cd "$work/fribidi-$FRIBIDI_VERSION"
  ./configure --prefix="$prefix" --disable-shared --enable-static --disable-docs --disable-dependency-tracking >/dev/null
  # The library and its pkg-config file only (the man page needs help2man).
  make -C lib -j"$jobs" >/dev/null
  make -C lib install >/dev/null
  make install-pkgconfigDATA >/dev/null
)

# HarfBuzz (MIT), static, with FreeType and nothing else.
unpack "harfbuzz-$HARFBUZZ_VERSION"
(
  cd "$work/harfbuzz-$HARFBUZZ_VERSION"
  meson setup build --prefix="$prefix" --libdir=lib --buildtype=release --default-library=static \
    -Dfreetype=enabled -Dglib=disabled -Dgobject=disabled -Dcairo=disabled -Dicu=disabled \
    -Dcoretext=disabled -Dtests=disabled -Ddocs=disabled -Dbenchmark=disabled -Dutilities=disabled >/dev/null
  meson install -C build >/dev/null
)

# libass (ISC), static, with macOS's CoreText for system fonts (no fontconfig).
unpack "libass-$LIBASS_VERSION"
(
  cd "$work/libass-$LIBASS_VERSION"
  ./configure --prefix="$prefix" --disable-shared --enable-static --disable-fontconfig --disable-dependency-tracking >/dev/null
  make -j"$jobs" >/dev/null
  make install >/dev/null
)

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
  --enable-libass --enable-libfreetype --enable-libfribidi --enable-libharfbuzz
  --pkg-config-flags=--static --extra-libs=-lc++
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
for f in loudnorm afftdn silenceremove amix sidechaincompress volume aresample atrim concat subtitles drawtext; do
  grep -qw "$f" <<<"$filters" || { echo "missing filter $f" >&2; exit 1; }
done
"$bin/ffmpeg" -hide_banner -loglevel error -f lavfi -i "sine=frequency=440:duration=1" -af loudnorm -c:a libmp3lame -y "$work/check.mp3"
# Burning subtitles in really draws: a one-second black picture with a cue, where
# some pixels must end up lit (libass found a system font through CoreText).
printf '1\n00:00:00,000 --> 00:00:01,000\nHello Nekko\n' > "$work/check.srt"
"$bin/ffmpeg" -hide_banner -loglevel error -f lavfi -i "color=c=black:s=320x180:d=1:r=10" \
  -vf "subtitles=$work/check.srt,format=gray" -frames:v 1 -f rawvideo -y "$work/check.raw"
if [ "$(LC_ALL=C tr -d '\000' < "$work/check.raw" | wc -c)" -lt 50 ]; then echo "subtitles drew nothing" >&2; exit 1; fi
if otool -L "$bin/ffmpeg" | tail -n +2 | grep -v -E "^\s*/(usr/lib|System/Library)/"; then echo "links outside the OS" >&2; exit 1; fi

# The package, and the sources it was built from (the LGPL source offer).
name="ffmpeg-$PACKAGE_VERSION-macos-arm64-lgpl"
stage="$work/$name"
fresh "$stage"
mkdir -p "$stage"
cp "$bin/ffmpeg" "$bin/ffprobe" "$stage/"
cp "$work/ffmpeg-$FFMPEG_VERSION/COPYING.LGPLv2.1" "$work/ffmpeg-$FFMPEG_VERSION/LICENSE.md" "$stage/"
cp "$work/lame-$LAME_VERSION/COPYING" "$stage/COPYING.LAME"
cp "$work/freetype-$FREETYPE_VERSION/docs/FTL.TXT" "$stage/LICENSE.FREETYPE-FTL.txt"
cp "$work/fribidi-$FRIBIDI_VERSION/COPYING" "$stage/COPYING.FRIBIDI"
cp "$work/harfbuzz-$HARFBUZZ_VERSION/COPYING" "$stage/COPYING.HARFBUZZ"
cp "$work/libass-$LIBASS_VERSION/COPYING" "$stage/COPYING.LIBASS"
{
  echo "ffmpeg $FFMPEG_VERSION for macOS arm64, LGPL-2.1-or-later, built by Nekko Agent's CI."
  echo "Linked statically: LAME $LAME_VERSION (LGPL-2.0-or-later), FriBidi $FRIBIDI_VERSION (LGPL-2.1-or-later),"
  echo "libass $LIBASS_VERSION (ISC), HarfBuzz $HARFBUZZ_VERSION (MIT) and FreeType $FREETYPE_VERSION, used under"
  echo "the FreeType Licence (LICENSE.FREETYPE-FTL.txt; this portion of the software is based in part on the"
  echo "work of the FreeType Team), not the GPL."
  echo "Sources: the .tar files named ffmpeg-, lame-, freetype-, fribidi-, harfbuzz- and libass- in the same release,"
  echo "first from ffmpeg.org, sourceforge.net/projects/lame, freetype.org, github.com/fribidi, harfbuzz and libass."
  echo "Built with scripts/ffmpeg/build-macos-lgpl.sh; configure:"
  sed -n 's/^ *//p' <<<"$buildconf" | grep -- '^--'
  echo "You may use your own ffmpeg instead: set its path in Nekko Agent's Settings > Voice downloads."
} > "$stage/README-NEKKO.txt"
tar -C "$work" -cJf "$out/$name.tar.xz" "$name"
cp "$work/ffmpeg-$FFMPEG_VERSION.tar.xz" "$work/lame-$LAME_VERSION.tar.gz" "$work/freetype-$FREETYPE_VERSION.tar.xz" \
  "$work/fribidi-$FRIBIDI_VERSION.tar.xz" "$work/harfbuzz-$HARFBUZZ_VERSION.tar.xz" "$work/libass-$LIBASS_VERSION.tar.xz" "$out/"
cp "$0" "$out/build-macos-lgpl.sh"
(cd "$out" && shasum -a 256 ./*.tar.* build-macos-lgpl.sh | sed 's#  \./#  #' > SHA256SUMS && cat SHA256SUMS)
