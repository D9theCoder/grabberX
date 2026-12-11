# Builds the installable Android app on this PC, into mobile\dist\grabberX.apk. See ../README.md.
$ErrorActionPreference = "Stop"

# 64-bit ARM is what Android phones use; building the other three would take four times as long. An emulator on a PC
# needs x86_64, which gets a file of its own so it can't be mistaken for the phone's.
$abi = if ($env:GRABBERX_APK_ABI) { $env:GRABBERX_APK_ABI } else { "arm64-v8a" }
$apk = if ($abi -eq "arm64-v8a") { "grabberX.apk" } else { "grabberX-$abi.apk" }

$mobile = Split-Path -Parent $PSScriptRoot
$repo = Split-Path -Parent $mobile
# Android's C++ compiler fails on long Windows paths, so the build runs from a short folder.
$work = if ($env:GRABBERX_APK_DIR) { $env:GRABBERX_APK_DIR } else { "C:\gx" }

if (-not $env:ANDROID_HOME) { $env:ANDROID_HOME = "$env:LOCALAPPDATA\Android\Sdk" }
# Gradle wants Java 17, which may not be the PC's default Java.
if (Test-Path "$env:LOCALAPPDATA\Android\jdk-17") { $env:JAVA_HOME = "$env:LOCALAPPDATA\Android\jdk-17" }
if (-not (Test-Path $env:ANDROID_HOME)) { throw "No Android SDK at $env:ANDROID_HOME. Set ANDROID_HOME." }
$env:NODE_ENV = "production"

function Invoke-Step([string]$name, [scriptblock]$step) {
  Write-Host "== $name"
  & $step
  if ($LASTEXITCODE -ne 0) { throw "$name failed." }
}

Write-Host "== Copying the app to $work"
foreach ($dir in "mobile\src", "mobile\assets", "mobile\modules", "src\lib", "src\components\gallery") {
  robocopy "$repo\$dir" "$work\$dir" /MIR /NFL /NDL /NJH /NJS /NP | Out-Null
  if ($LASTEXITCODE -ge 8) { throw "Couldn't copy $dir." }
}
foreach ($file in "app.json", "app.config.js", "metro.config.js", "package.json", "package-lock.json", "tsconfig.json") {
  Copy-Item "$mobile\$file" "$work\mobile\$file" -Force
}
# app.config.js reads the version from it.
Copy-Item "$repo\package.json" "$work\package.json" -Force

Push-Location "$work\mobile"
try {
  Invoke-Step "Installing packages" { npm ci --no-audit --no-fund }
  Invoke-Step "Generating the Android project" { npx expo prebuild --platform android --clean --no-install }
  Set-Location android
  # The Android tools let object file paths reach 1024 characters, but their ninja stops at Windows' 260.
  # 250 makes CMake shorten the long names with a hash.
  Add-Content app\build.gradle 'android { defaultConfig { externalNativeBuild { cmake { arguments "-DCMAKE_OBJECT_PATH_MAX=250" } } } }'
  Invoke-Step "Building the APK" { .\gradlew.bat assembleRelease "-PreactNativeArchitectures=$abi" --console=plain }
}
finally {
  Pop-Location
}

New-Item -ItemType Directory -Force "$mobile\dist" | Out-Null
Copy-Item "$work\mobile\android\app\build\outputs\apk\release\app-release.apk" "$mobile\dist\$apk" -Force
Write-Host "Done: $mobile\dist\$apk"
