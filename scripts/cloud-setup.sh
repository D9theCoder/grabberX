#!/bin/bash
# Prepares a Claude Code cloud environment for grabberX. The environment's Setup script box only clones and runs this:
#   git clone -q --depth 1 https://github.com/D9theCoder/grabberX.git /opt/gx/repo && bash /opt/gx/repo/scripts/cloud-setup.sh; exit 0
# Tried with GX_ANDROID=0 only. Network access needs the package managers, dl.google.com and cdn.playwright.dev.
# A part that fails is logged to /var/log/gx-setup.log and never stops the session. Each part gets 270 seconds, since a
# setup of much more than 5 minutes isn't cached.
#
# GX_ANDROID=0 leaves out the Android part. That part ACCEPTS GOOGLE'S ANDROID SDK LICENCES for you, so switch it off
# if you don't want that: put GX_ANDROID=0 before "bash" in the line above.
export GX="$(cd "$(dirname "$0")/.." && pwd)"
exec > /var/log/gx-setup.log 2>&1

export ANDROID_HOME="$HOME/Android/Sdk"
export ELECTRON_SKIP_BINARY_DOWNLOAD=1 DEBIAN_FRONTEND=noninteractive
mkdir -p "$HOME/.claude"

system_parts() {
  apt-get update -qq
  apt-get install -y -qq --no-install-recommends openjdk-17-jdk-headless ccache || return 1
  # Chaquopy needs Python 3.13 to build the phone app.
  command -v python3.13 || { uv python install 3.13 && ln -sf "$(uv python find 3.13)" /usr/local/bin/python3.13; }
}

node_parts() {
  cd "$GX" || return 1
  npm ci --no-audit --no-fund --loglevel=error || return 1
  if [ -f electron/package-lock.json ]; then npm ci --prefix electron --no-audit --no-fund --loglevel=error || return 1; fi
  cd apps/desktop && npx --no-install playwright install chromium
}

android_parts() {
  local tools="$ANDROID_HOME/cmdline-tools"
  mkdir -p "$tools"
  curl -fsSL --retry 2 -o /tmp/tools.zip https://dl.google.com/android/repository/commandlinetools-linux-15859902_latest.zip || return 1
  python3 -m zipfile -e /tmp/tools.zip "$tools" || return 1
  mv "$tools/cmdline-tools" "$tools/latest" || return 1
  chmod +x "$tools"/latest/bin/*
  # This accepts Google's Android SDK licences (see GX_ANDROID above).
  yes | "$tools/latest/bin/sdkmanager" --licenses > /dev/null
  "$tools/latest/bin/sdkmanager" "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "ndk;27.1.12297006" > /dev/null || return 1
  cd "$GX" && node scripts/svpflow/build.mjs --android && node scripts/lsfg/build.mjs --android
}

part() {
  if timeout 270 bash -c "$1"; then echo "OK $1 at ${SECONDS}s"; else echo "FAILED $1 at ${SECONDS}s"; fi
}

# gx-ready: copies what was prepared into the checkout it is run from.
{ echo '#!/bin/bash'; printf 'GX=%q\n' "$GX"; cat <<'READY'
cd "$(git rev-parse --show-toplevel)" || exit 1
export ELECTRON_SKIP_BINARY_DOWNLOAD=1
take() { [ -e "$GX/$1" ] && [ ! -e "$1" ] && mkdir -p "$(dirname "$1")" && cp -a "$GX/$1" "$1"; }
for dir in . electron; do
  [ -f "$dir/package-lock.json" ] || continue
  [ -d "$dir/node_modules" ] && continue
  if [ -d "$GX/$dir/node_modules" ] && cmp -s "$dir/package-lock.json" "$GX/$dir/package-lock.json"; then
    take "$dir/node_modules"
    [ "$dir" = . ] && for app in apps/* packages/*; do take "$app/node_modules"; done
  else
    npm ci --prefix "$dir" --prefer-offline --no-audit --no-fund --loglevel=error || exit 1
  fi
done
take build/svpflow
take build/lsfg
take apps/mobile/modules/smooth-motion/android/src/main/jniLibs
echo "grabberX is ready"
grep "^FAILED" /var/log/gx-setup.log
exit 0
READY
} > /usr/local/bin/gx-ready
chmod +x /usr/local/bin/gx-ready

grep -qs gx-ready "$HOME/.claude/CLAUDE.md" || cat >> "$HOME/.claude/CLAUDE.md" <<'NOTE'

In the grabberX repo, run `gx-ready` first instead of `npm ci`. It prints any setup part that failed; details are in /var/log/gx-setup.log.
For Gradle, set ANDROID_HOME=$HOME/Android/Sdk and JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64.
NOTE

export -f system_parts node_parts android_parts
part system_parts &
part node_parts &
[ "${GX_ANDROID:-1}" = 0 ] || part android_parts &
wait
exit 0
