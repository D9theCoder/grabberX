#!/bin/bash
# Builds the phone app in a Claude Code cloud session: `gx-apk` runs this. On a PC it is `npm run apk -w apps/mobile`.
#   gx-apk            the release app with R8, into apps/mobile/dist/grabberX.apk
#   gx-apk --fast     without R8 and lint, to see whether it builds
#   gx-apk --clean    makes the android project anew first
# scripts/cloud-setup.sh starts this build in its own copy of the repo (GX) before the session begins. The checkout is copied over that
# one, only the files that differ, so Gradle and CMake go on from what is compiled there.
set -o pipefail
GX="${GX:?run this as gx-apk}"
warm= fast= clean=
for arg in "$@"; do
  case "$arg" in
    --warm) warm=1 ;; # cloud-setup.sh: builds GX as it is
    --fast) fast=1 ;;
    --clean) clean=--clean ;;
    *) echo "gx-apk knows --fast and --clean, not $arg"; exit 2 ;;
  esac
done

export ANDROID_HOME="$HOME/Android/Sdk" JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64 NODE_ENV=production
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
# As in .github/workflows/build.yml. CMake reads the launchers.
export CCACHE_COMPILERCHECK=content CCACHE_SLOPPINESS=pch_defines,time_macros
export CMAKE_C_COMPILER_LAUNCHER=ccache CMAKE_CXX_COMPILER_LAUNCHER=ccache
say() { echo "== $* (${SECONDS}s)"; }

exec 9> "$GX/.gx-apk.lock"
flock -n 9 || { echo "Another gx-apk is running"; exit 1; }

if [ -z "$warm" ]; then
  repo="$(git rev-parse --show-toplevel)" && cd "$repo" || exit 1
  say "Copying what changed to $GX"
  list="$(mktemp)"
  # Tracked and new files, without ignored ones and those deleted here.
  git ls-files -z -co --exclude-standard | while IFS= read -r -d '' file; do
    if [ -e "$file" ] || [ -L "$file" ]; then printf '%s\0' "$file"; fi
  done | sort -zu > "$list"
  [ -f "$GX/.gx-files" ] || git -C "$GX" ls-files -z | sort -zu > "$GX/.gx-files"
  # Files of the last copy that are gone from the checkout.
  comm -z -13 "$list" "$GX/.gx-files" | (cd "$GX" && xargs -0r rm -f --)
  rsync -lpc --from0 --files-from="$list" ./ "$GX/" || exit 1
  mv "$list" "$GX/.gx-files"
fi

cd "$GX" || exit 1
lock="$(sha256sum < package-lock.json)"
if [ ! -d node_modules ] || { [ -f .gx-lock ] && [ "$(cat .gx-lock)" != "$lock" ]; }; then
  say "Installing packages"
  npm ci --prefer-offline --no-audit --no-fund --loglevel=error || exit 1
fi
echo "$lock" > .gx-lock

if [ -z "$warm" ]; then
  say "Building the smooth motion, LSFG and RIFE libraries"
  { node scripts/svpflow/build.mjs --android && node scripts/lsfg/build.mjs --android && node scripts/neural/build.mjs --android; } > /tmp/gx-apk-libs.log 2>&1 ||
    { tail -30 /tmp/gx-apk-libs.log; exit 1; }
fi

cd apps/mobile || exit 1
# What the android project is made from.
made="$(cat ../../package.json ../../package-lock.json package.json app.json app.config.js $(find modules assets -name expo-module.config.json -o -path 'assets/*' -type f | sort) | sha256sum)"
if [ -n "$clean" ] || [ ! -f android/gradlew ] || [ "$(cat ../../.gx-android 2> /dev/null)" != "$made" ]; then
  say "Making the android project"
  npx --no-install expo prebuild --platform android $clean --no-install || exit 1
  chmod +x android/gradlew
  echo "$made" > ../../.gx-android
fi

args=(assembleRelease -PreactNativeArchitectures=arm64-v8a --parallel --build-cache --console=plain
  "-Dorg.gradle.jvmargs=-Xmx6144m -XX:MaxMetaspaceSize=1024m -XX:+UseParallelGC -Dfile.encoding=UTF-8"
  "-Pkotlin.daemon.jvmargs=-Xmx2048m -XX:MaxMetaspaceSize=512m")
[ -n "$warm" ] && args+=(--no-daemon --continue)
if [ -n "$fast" ]; then
  args+=(-Pandroid.enableMinifyInReleaseBuilds=false -Pandroid.enableShrinkResourcesInReleaseBuilds=false)
  for lint in lintVitalAnalyzeRelease lintVitalReportRelease lintVitalRelease; do args+=(-x "$lint"); done
fi
say "Building the APK"
# The lock is not for Gradle's daemon, which outlives this script.
./android/gradlew -p android "${args[@]}" 9>&- || exit 1
[ -n "$warm" ] && exit 0

mkdir -p "$repo/apps/mobile/dist"
apk="$repo/apps/mobile/dist/grabberX.apk"
cp android/app/build/outputs/apk/release/app-release.apk "$apk" || exit 1
if [ -z "$fast" ]; then
  say "Checking that R8 kept the code found by name"
  node "$repo/scripts/check-apk.mjs" "$apk" || exit 1
fi
say "Done: $apk"
