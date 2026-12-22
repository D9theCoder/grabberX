# Builds the installable Android app on this PC, into apps\mobile\dist\grabberX.apk. See ../README.md.
# With $env:GRABBERX_VARIANT = "beta" it builds grabberX Beta, into grabberX.beta.apk.
# Reuses node_modules and the generated android/ project when dependencies and native config haven't changed,
# so JS/TS and Kotlin-only rebuilds skip npm ci and cold NDK/C++ compiles. Pass -Clean for a fresh prebuild.
# -Debug builds the app that reads its JavaScript from Metro over USB (see AGENTS.md), into grabberX-debug.apk.
# -Fast builds the release app without R8 and lint, for trying a change on a phone. CI ignores it.
param(
  [switch]$Clean,
  [switch]$Debug,
  [switch]$Fast
)
$ErrorActionPreference = "Stop"

# 64-bit ARM is what Android phones use; building the other three would take four times as long. An emulator on a PC
# needs x86_64, which gets a file of its own so it can't be mistaken for the phone's.
$abi = if ($env:GRABBERX_APK_ABI) { $env:GRABBERX_APK_ABI } else { "arm64-v8a" }
$name = if ($env:GRABBERX_VARIANT -eq "beta") { "grabberX.beta" } else { "grabberX" }
$kind = if ($Debug) { "debug" } else { "release" }
$apk = $name + $(if ($abi -ne "arm64-v8a") { "-$abi" }) + $(if ($Debug) { "-debug" }) + ".apk"
$forceClean = $Clean.IsPresent -or ($env:CI -eq "true")
$quick = $Fast.IsPresent -and -not $Debug -and ($env:CI -ne "true")

$mobile = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent (Split-Path -Parent $mobile)
# Android's C++ compiler fails on long Windows paths, so the build runs from a short folder.
$work = if ($env:GRABBERX_APK_DIR) { $env:GRABBERX_APK_DIR } else { "C:\gx" }

if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
# Gradle wants Java 17, which may not be the PC's default Java.
if (Test-Path "$env:LOCALAPPDATA\Android\jdk-17") { $env:JAVA_HOME = "$env:LOCALAPPDATA\Android\jdk-17" }
if (-not (Test-Path $env:ANDROID_HOME)) { throw "No Android SDK at $env:ANDROID_HOME. Set ANDROID_HOME." }
$env:NODE_ENV = if ($Debug) { "development" } else { "production" }
# Chaquopy installs gallery-dl's Python packages with the same Python the app runs (ADR-36).
$python = & py -3.13 -c "print(1)" 2>$null
if ($python -ne "1") { throw "The phone app needs Python 3.13 to build. Install it from python.org or with: winget install Python.Python.3.13" }

function Invoke-Step([string]$name, [scriptblock]$step) {
  Write-Host "== $name"
  & $step
  if ($LASTEXITCODE -ne 0) { throw "$name failed." }
}

function Get-InputsHash([string[]]$paths) {
  $lines = foreach ($p in $paths | Sort-Object -Unique) {
    if (Test-Path $p -PathType Leaf) {
      "$p=" + (Get-FileHash -Algorithm SHA256 -LiteralPath $p).Hash
    }
  }
  $bytes = [System.Text.Encoding]::UTF8.GetBytes(($lines -join "`n"))
  $sha = [System.Security.Cryptography.SHA256]::Create()
  try {
    return ([System.BitConverter]::ToString($sha.ComputeHash($bytes))).Replace("-", "")
  }
  finally {
    $sha.Dispose()
  }
}

Invoke-Step "Building smooth motion" { node "$repo\scripts\svpflow\build.mjs" --android }
Invoke-Step "Building LSFG" { node "$repo\scripts\lsfg\build.mjs" --android }

Write-Host "== Copying the app to $work"
# A copy made before the app moved to apps\mobile: nothing in it is used again.
if (Test-Path "$work\mobile\app.json") {
  foreach ($old in "mobile", "src") {
    if (Test-Path "$work\$old") { Remove-Item "$work\$old" -Recurse -Force }
  }
}
# `build` and `.cxx` are what Gradle and CMake made of the modules there. Mirroring them away compiled every module again.
foreach ($dir in "apps\mobile\src", "apps\mobile\assets", "apps\mobile\modules", "packages\shared") {
  robocopy "$repo\$dir" "$work\$dir" /MIR /XD node_modules build .cxx /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Couldn't copy $dir." }
}
# The page reader is the PC's own file; the phone's Python imports it from beside its engine.
Copy-Item "$repo\scripts\extractors\grabberx_page.py" "$work\apps\mobile\modules\phone-downloads\android\src\main\python\" -Force
foreach ($file in "app.json", "app.config.js", "metro.config.js", "package.json", "tsconfig.json") {
  Copy-Item "$mobile\$file" "$work\apps\mobile\$file" -Force
}
# The workspace's own: the lockfile, and the version app.config.js reads.
foreach ($file in "package.json", "package-lock.json") {
  Copy-Item "$repo\$file" "$work\$file" -Force
}

Push-Location $work
try {
  $lockHash = (Get-FileHash -Algorithm SHA256 -LiteralPath "$work\package-lock.json").Hash
  $lockStamp = "$work\.lock.sha256"
  $needInstall = $forceClean -or -not (Test-Path "$work\node_modules") -or -not (Test-Path $lockStamp) -or ((Get-Content $lockStamp -Raw).Trim() -ne $lockHash)
  if ($needInstall) {
    Invoke-Step "Installing packages" { npm ci -w apps/mobile --no-audit --no-fund }
    Set-Content -LiteralPath $lockStamp -Value $lockHash -NoNewline
  } else {
    Write-Host "== Packages unchanged (skipping npm ci)"
  }
  Set-Location apps\mobile

  $prebuildInputs = @(
    "$work\apps\mobile\app.json",
    "$work\apps\mobile\app.config.js",
    "$work\apps\mobile\metro.config.js",
    "$work\apps\mobile\package.json",
    "$work\package.json",
    "$work\package-lock.json"
  )
  if (Test-Path "$work\apps\mobile\assets") {
    $prebuildInputs += (Get-ChildItem "$work\apps\mobile\assets" -Recurse -File | ForEach-Object { $_.FullName })
  }
  if (Test-Path "$work\apps\mobile\modules") {
    $prebuildInputs += (Get-ChildItem "$work\apps\mobile\modules" -Recurse -File -Include "expo-module.config.json", "build.gradle", "AndroidManifest.xml" | ForEach-Object { $_.FullName })
  }
  # The two variants generate different projects from the same files.
  $prebuildHash = "$name " + (Get-InputsHash $prebuildInputs)
  $prebuildStamp = "$work\apps\mobile\.prebuild.sha256"
  $gradleFile = "$work\apps\mobile\android\app\build.gradle"
  $needPrebuild = $forceClean -or -not (Test-Path $gradleFile) -or -not (Test-Path $prebuildStamp) -or ((Get-Content $prebuildStamp -Raw).Trim() -ne $prebuildHash)

  if ($needPrebuild) {
    Invoke-Step "Generating the Android project" { npx expo prebuild --platform android --clean --no-install }
    # The Android tools let object file paths reach 1024 characters, but their ninja stops at Windows' 260.
    # 250 makes CMake shorten the long names with a hash.
    Add-Content $gradleFile 'android { defaultConfig { externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=250" } } } }'
    Set-Content -LiteralPath $prebuildStamp -Value $prebuildHash -NoNewline
  } else {
    Write-Host "== Android project unchanged (skipping expo prebuild --clean)"
  }

  Set-Location android
  # In the file and not on the command line, so a plain `gradlew` run in this folder uses the same daemon and cache.
  $gradle = [ordered]@{
    "org.gradle.jvmargs" = "-Xmx6144m -XX:MaxMetaspaceSize=1024m -XX:+UseParallelGC -Dfile.encoding=UTF-8"
    "org.gradle.parallel" = "true"
    "org.gradle.caching" = "true"
    "kotlin.incremental" = "true"
  }
  $kept = Get-Content gradle.properties | Where-Object { ($_ -split "=", 2)[0].Trim() -notin $gradle.Keys }
  $wanted = @($kept) + ($gradle.GetEnumerator() | ForEach-Object { "$($_.Key)=$($_.Value)" })
  if (($wanted -join "`n") -ne ((Get-Content gradle.properties) -join "`n")) { Set-Content gradle.properties $wanted }

  $task = if ($Debug) { "assembleDebug" } else { "assembleRelease" }
  $gradleArgs = @($task, "-PreactNativeArchitectures=$abi", "--console=plain")
  if ($quick) {
    # On the command line, as these are for this build only: gradle.properties is also what the next full build reads.
    $gradleArgs += "-Pandroid.enableMinifyInReleaseBuilds=false", "-Pandroid.enableShrinkResourcesInReleaseBuilds=false"
    foreach ($lint in "lintVitalAnalyzeRelease", "lintVitalReportRelease", "lintVitalRelease") { $gradleArgs += "-x", $lint }
  }
  if ($env:CI -eq "true") { $gradleArgs += "--no-daemon" }
  Invoke-Step "Building the APK" { .\gradlew.bat @gradleArgs }
}
finally {
  Pop-Location
}

New-Item -ItemType Directory -Force "$mobile\dist" | Out-Null
Copy-Item "$work\apps\mobile\android\app\build\outputs\apk\$kind\app-$kind.apk" "$mobile\dist\$apk" -Force
if (-not $Debug) { Invoke-Step "Checking that R8 kept the code found by name" { node "$repo\scripts\check-apk.mjs" "$mobile\dist\$apk" } }
Write-Host "Done: $mobile\dist\$apk"
