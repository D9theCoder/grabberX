#!/bin/bash
# Prepares a Claude Code cloud environment for grabberX. The environment's Setup script box only clones and runs this:
#   git clone -q --depth 1 https://github.com/D9theCoder/grabberX.git /opt/gx/repo && bash /opt/gx/repo/scripts/cloud-setup.sh; exit 0
# Network access needs the package managers, dl.google.com and cdn.playwright.dev.
# A part that fails is logged to /var/log/gx-setup.log and never stops the session. A setup of more
# than about 5 minutes isn't cached, so every part ends within 4 and a half.
#
# The last part starts building the phone app and is stopped when the time is up. `gx-apk` (scripts/cloud-apk.sh) goes on from there.
# It compiles little itself: most comes from what .github/workflows/cloud-cache.yml compiled before.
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
  apt-get install -y -qq --no-install-recommends openjdk-17-jdk-headless ccache rsync || return 1
  # Chaquopy needs Python 3.13 to build the phone app.
  command -v python3.13 || { uv python install 3.13 && ln -sf "$(uv python find 3.13)" /usr/local/bin/python3.13; } || return 1
  touch /tmp/gx-system
}

node_parts() {
  cd "$GX" || return 1
  npm ci --no-audit --no-fund --loglevel=error || return 1
  if [ -f electron/package-lock.json ]; then npm ci --prefix electron --no-audit --no-fund --loglevel=error || return 1; fi
  touch /tmp/gx-node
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
  "$tools/latest/bin/sdkmanager" "platform-tools" "platforms;android-37.0" "build-tools;37.0.0" "build-tools;36.0.0" "cmake;3.22.1" "ndk;27.1.12297006" > /dev/null || return 1
  touch /tmp/gx-sdk; echo "SDK at $(($(date +%s) - GX_START))s"
  cd "$GX" && node scripts/svpflow/build.mjs --android && node scripts/lsfg/build.mjs --android && node scripts/neural/build.mjs --android
}

# Google's public mirror of Maven Central, which often refuses a cloud machine's shared address (429). Every Gradle build here reads this.
gradle_mirror() {
  mkdir -p "$HOME/.gradle/init.d"
  cat > "$HOME/.gradle/init.d/maven-mirror.gradle" <<'GRADLE'
def central = ~/https:\/\/repo(1)?\.maven(\.apache)?\.org\/maven2\/?/
def mirror = "https://maven-central.storage-download.googleapis.com/maven2/"
def swap = { handler -> handler.withType(MavenArtifactRepository).configureEach { if (it.url.toString() ==~ central) it.url = uri(mirror) } }
gradle.beforeSettings { s ->
  [s.buildscript.repositories, s.pluginManagement.repositories, s.dependencyResolutionManagement.repositories].each(swap)
  // The plugin portal passes a plugin's own dependencies on to Maven Central, so the mirror is asked first.
  s.pluginManagement.repositories { maven { url = uri(mirror) }; google(); gradlePluginPortal() }
}
gradle.beforeProject { p -> swap(p.buildscript.repositories); swap(p.repositories) }
GRADLE
}

# What .github/workflows/cloud-cache.yml compiled. Without it the build only starts from nothing.
compiled_cache() {
  local git=/tmp/gx-cache.git part
  rm -rf "$git" && git init -q --bare "$git" &&
    git -C "$git" fetch -q --depth 1 https://github.com/D9theCoder/grabberX.git refs/gx/cloud-cache || return 1
  for part in $(git -C "$git" ls-tree --name-only FETCH_HEAD); do git -C "$git" cat-file blob "FETCH_HEAD:$part" || return 1; done |
    tar -C "$HOME" -xz || return 1
  rm -rf "$git"
}

# Started once the other parts have what it needs. Being stopped at the time limit is how it normally ends.
phone_build() {
  until [ -e /tmp/gx-system ] && [ -e /tmp/gx-node ] && [ -e /tmp/gx-sdk ] && [ -e /tmp/gx-cache ]; do sleep 1; done
  bash "$GX/scripts/cloud-apk.sh" --warm > /var/log/gx-apk.log 2>&1
}

# Gradle ends the build itself when its client is gone, and saves what it has. What is still there after that is stopped.
end_build() {
  for _ in $(seq 20); do pgrep -f org.gradle.launcher.daemon > /dev/null || break; sleep 1; done
  pkill -f org.gradle.launcher.daemon; pkill -f KotlinCompileDaemon; pkill -x ninja
  echo "phone_build stopped at ${SECONDS}s: $(grep -c '^> Task' /var/log/gx-apk.log) tasks, $(grep -o 'BUILD SUCCESSFUL.*' /var/log/gx-apk.log || echo 'gx-apk goes on from here')"
}

part() {
  if timeout $((LIMIT - SECONDS)) bash -c "$1"; then echo "OK $1 at ${SECONDS}s"; else echo "FAILED $1 at ${SECONDS}s"; fi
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
take build/neural
take apps/mobile/modules/smooth-motion/android/src/main/jniLibs
echo "grabberX is ready"
grep "^FAILED" /var/log/gx-setup.log
exit 0
READY
} > /usr/local/bin/gx-ready
printf '#!/bin/bash\nexport GX=%q\nroot="$(git rev-parse --show-toplevel)" || exit 1\nscript="$root/scripts/cloud-apk.sh"\n[ -f "$script" ] || script="$GX/scripts/cloud-apk.sh"\nexec bash "$script" "$@"\n' "$GX" > /usr/local/bin/gx-apk
chmod +x /usr/local/bin/gx-ready /usr/local/bin/gx-apk

grep -qs gx-ready "$HOME/.claude/CLAUDE.md" || cat >> "$HOME/.claude/CLAUDE.md" <<'NOTE'

In the grabberX repo, run `gx-ready` first instead of `npm ci`. It prints any setup part that failed; details are in /var/log/gx-setup.log.
To build the phone app, run `gx-apk` (`--fast` leaves out R8). It goes on from a build that setup started, and copies the APK to apps/mobile/dist.
For other Gradle tasks, set ANDROID_HOME=$HOME/Android/Sdk and JAVA_HOME=/usr/lib/jvm/java-17-openjdk-amd64.
NOTE

export GX_START=$(date +%s)
rm -f /tmp/gx-system /tmp/gx-node /tmp/gx-sdk /tmp/gx-cache
export -f system_parts node_parts android_parts compiled_cache phone_build
LIMIT="${GX_LIMIT:-265}"
part system_parts &
part node_parts &
if [ "${GX_ANDROID:-1}" != 0 ]; then
  gradle_mirror
  part android_parts &
  # The build waits for the cache, and goes on without it after a minute.
  { [ "${GX_CACHE:-1}" = 0 ] || LIMIT=$((SECONDS + 60)) part compiled_cache; touch /tmp/gx-cache; } &
  timeout $((LIMIT - SECONDS)) bash -c phone_build
  end_build
fi
wait
echo "Setup ended at ${SECONDS}s"
exit 0
