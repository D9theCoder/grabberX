# Packaging grabberX as a Windows installer (Electron)

> **Status: implemented** on `feat/electron-packaging`. This file started as the handoff and still reads as
> the plan; the section below records how it was actually built and how to run it.

## As built

```powershell
npm ci; npm ci --prefix electron     # the workspace's packages, then the shell's own (electron-updater)
npm run dist                          # next build + standalone prep + gallery-dl and ffmpeg seed + NSIS installer
npm run pack                          # same, unpacked into release\win-unpacked (faster, for testing)
npm run electron                      # run the shell from source against apps/desktop/.next/standalone
```

Output: `release\grabberX-Setup-<version>.exe` (about 175 MB, ffmpeg included). Verified end to end: silent install into a temp
folder, a pass over the installed app (welcome screen, setup, every page, Host check, a real
download through the bundled gallery-dl, clean quit), then uninstall, which removed the app and kept
`%APPDATA%\gather`.

Differences from the plan below:

- **Two `package.json` files.** `electron/package.json` is the installed app (shell plus `electron-updater`),
  so the installer does not also carry Next's dependencies. It is outside the npm workspace (ADR-26). Keep its
  `version` equal to the root one.
- **The standalone output mirrors the workspace.** `next build` writes `apps/desktop/.next/standalone`, with
  `server.js` and `.next` in its `apps/desktop/` and the hoisted `node_modules` at its top. That folder is what
  becomes `resources/server.asar`.
- **The server is one archive, `resources/server.asar`**, beside the shell's `app.asar`. `scripts/after-pack.cjs` packs
  the whole standalone output into it after electron-builder has packed the app, keeping only sharp's `.node` file and
  the libvips DLLs it loads outside, in `server.asar.unpacked`. It used to be about 1,800 plain files, and they were
  what made an update slow: the installer unpacks every file to a temp folder and copies it in, the old version's
  uninstaller moves every old file out first, and each small file costs far more than its size (in the 1.1.12 update,
  the 1,700 small server files took 23 s to copy while 490 MB of large files took 2 s). Electron reads an asar in the
  server's utility process like a folder, so the server runs from it unchanged, except that no process can `chdir`
  into an archive. `scripts/prepare-standalone.mjs` deletes `.gather`, `src` and other folders the tracer can pull into
  the standalone output (`.gather` holds run history and must never be shipped), and checks that `sharp` loads.
- **The server starts through `boot.cjs`.** `prepare-standalone.mjs` copies `scripts/server-boot.cjs` to the top of the
  standalone output under that name. It requires `./apps/desktop/server.js` and skips that file's `chdir` into its own
  folder, which would fail inside the archive. Nothing reads a path relative to the working directory: Next is given
  its folder, and grabberX's own paths come from the `GATHER_*` variables. The shell starts the server in `resources`.
  Earlier builds read the server's files ahead at start (`boot-files.json`), because Windows scanned each loose
  module on its first read, one at a time. With one archive there is nothing to read ahead.
- **Logging lives in the shell**, not the server: `main.cjs` pipes the server's stdout and stderr into
  `%APPDATA%\gather\logs\gather.log` (one rotated copy). Settings has an "Open the logs folder" button.
- **Versions:** the shell sets `GATHER_APP_VERSION`; Settings shows it under About. gallery-dl's version is
  the existing Check button.
- **gallery-dl's source:** Settings → General → About links to <https://github.com/mikf/gallery-dl>, as its GPL-2.0
  licence calls for.
- **Shutdown:** the server runs as an Electron `utilityProcess`; `main.cjs` posts `"shutdown"` and
  `apps/desktop/src/server/shutdown-hook.ts` stops every run (taskkill, `.part` sweep) before exiting.
- **Closing the window** hides grabberX in the tray by default (`closeToTray` in `settings.json`, the
  "Window" group in Settings → General), so automatic runs and `electron-updater` keep working. With the switch
  off, closing quits (asking first while a run is active). The shell reads the setting at close time.
- **Shell bridge** (`preload.cjs`): `pickFolder`, `openLogs`, `trashItem`, `showItem`, `openItem`, `setTheme`.
  `trashItem`, `showItem` and `openItem` act only on a media file inside the library folder; `setTheme` keeps
  the window background in step with the page theme (saved in `userData/theme.txt` for the next start).
- **First run:** `/welcome` (library folder with a Browse button, cookie browser, gallery-dl check). Any page
  redirects there while `settings.json` does not exist and the app is packaged.
- **gallery-dl:** the standalone exe is published at `gdl-org/builds`, not the main repo. `scripts/fetch-gallery-dl.mjs`
  pins a tag and SHA-256 and refuses a mismatch. Settings has "Check for updates" / "Update now" (`gallery-dl
  --update-check` and `--update`), refused while a run is active.
- **Smooth motion ships in the installer** (`resources\smooth`, ADR-23): `npm run pack` and `npm run dist` build it
  with `npm run build:svpflow`, which needs Rust and git.
- **LSFG's programs ship in the installer** (`resources\lsfg`, ADR-25): `npm run pack` and `npm run dist` build them with
  `npm run build:lsfg`, which also needs Visual Studio's C++ tools. Nothing of Lossless Scaling is shipped.
- **RIFE ships in the installer** (`resources\rife`, ADR-57, about 15 MB on disk) with its weights inside the program: `npm run pack` and `npm run dist` build it with
  `npm run build:rife`, which needs Rust, git, CMake and Visual Studio's C++ tools. ncnn and the weights are pinned. The licences of RIFE (MIT), ncnn (BSD-3) and glslang lie beside it.
- **The page reader ships in the installer** (`resources\extractors`, ADR-42) as a plain file, because gallery-dl.exe loads it.
  The shell passes the folder as `GATHER_EXTRACTORS`.
- **The picture model ships in the installer** (`resources\similar`, ADR-54, 55 MB on disk): `npm run pack` and `npm run dist` get it with
  `npm run fetch:similar`, pinned by SHA-256. Its packages lie in `lib`, because electron-builder leaves out any folder called `node_modules`.
  The shell passes the folder as `GATHER_SIMILAR`. `LICENSES.txt` there has the licences of ONNX Runtime (MIT) and DINOv2 (Apache-2.0). `smoke-packaged.mjs` compares a picture with it.
- **ffmpeg ships in the installer** (`resources\ffmpeg\ffmpeg.exe`, about 30 MB more in the installer, 110 MB on disk).
  Offline video copies need it, and a person who has never heard of ffmpeg must not have to install it.
  `scripts/fetch-ffmpeg.mjs` downloads the gyan.dev 9.1 "essentials" build into `build/ffmpeg/`, pinned by SHA-256 like
  gallery-dl, and `npm run pack` and `npm run dist` run it. The shell passes the path as `GATHER_FFMPEG`. From source the
  order is `GATHER_FFMPEG`, the fetched copy, then PATH; the packaged app uses only `GATHER_FFMPEG` and never searches PATH.
  The build is **GPL** (it includes libx264 and libx265): its `LICENSE.txt` is installed next to it, and the source offer
  is the gyan.dev release page it comes from. Verified once: the real app, with every folder that holds an ffmpeg removed
  from PATH, converted an HEVC 10-bit video to H.264 yuv420p. CI's smoke test does not convert a video, so try that in a
  new installer by hand.
- **Auto-update of the app** is on in every installed app. One built on a PC (`npm run dist`) carries no `app-update.yml`,
  so at its start it writes one to `GATHER_HOME` (`updateConfigFile` in `lib.cjs`) and then takes the next release from GitHub
  as any other. Before 1.3.1 such an app answered every check with `ENOENT … app-update.yml`. The workflow passes this repository as
  the publish target (`-c.publish.*`), so the build writes `app-update.yml` and `latest.yml`, and a `v*` tag
  uploads the installer, its blockmap and `latest.yml` to the GitHub release. The installed app checks on
  launch and every 6 hours and downloads in the background. A downloaded update installs itself silently when
  nobody is using grabberX (`autoInstallDecision` in `lib.cjs`): within 2 minutes of launch it restarts straight into
  the new version (the window shows "Updating grabberX to X…"); while the window is hidden in the tray it restarts
  back into the tray; while the window is open, a download runs, or the server does not answer the health check
  in time (it may be busy with downloads) it waits, shows one "ready, click to restart"
  notification, and looks again every 5 minutes. Install-on-quit stays on as a fallback, but it never fired in
  practice: grabberX sits in the tray, and a killed process or a Windows shutdown skips the quit event. A version
  that was already tried (recorded in `update-attempt.json`) is not retried for 6 hours, so a failing installer
  cannot restart grabberX in a loop. If the installer does not start within 30 s, grabberX starts its server again,
  reloads the window and asks with the notification instead. It can also be checked by hand from
  Settings → About or the tray menu ("Check for updates"); once downloaded, "Restart and update" stops the
  server's runs and runs the installer. The shell keeps one updater state (`nextUpdateState` in `lib.cjs`) and
  pushes it to the page over `gather:update-state`. Verified locally: a build with a publish target
  contains both files, and the app's check runs against GitHub and survives a 404. Not yet verified: a full
  update from one released version to the next, which needs two real releases.
- **Code signing** is optional and secret-driven. With `CSC_LINK` (a base64 `.pfx`) and `CSC_KEY_PASSWORD` set
  as repository secrets, electron-builder signs the installer and `grabberX.exe`; without them the build is
  unsigned and SmartScreen warns on first run. Verified: empty values build fine and skip signing. Not
  verified: an actual signed build, because it needs a purchased code-signing certificate. A new
  certificate also starts with little SmartScreen reputation, so a warning can persist for a while.
- **CI:** `.github/workflows/build.yml` (Node from `.nvmrc`) runs these jobs side by side. On a push to `main` or a `v*`
  tag, a short first job (`prepare`) sets the version and creates the GitHub **pre-release** they upload to.
  - `windows-checks`: typecheck, lint and unit tests.
  - `windows-pages`: the page tests, against a finished build.
  - `windows`: builds the installer, smoke-tests the unpacked app (`scripts/smoke-packaged.mjs`) and uploads it.
  - `mobile-check`: installs only the phone app's workspace (`npm ci -w apps/mobile`) on Linux and runs its typecheck and
    tests.
- **What CI keeps between runs** (GitHub's cache: 10 GB for the repository, and what a week goes by without using is
  dropped). A pull request can read what `main` saved, but `main` can't read what a pull request saved.
  - Downloads: npm's packages, Playwright's Chromium, FFmpeg, gallery-dl, and Gradle's packages and results.
  - The programs and libraries of smooth motion, LSFG and RIFE, for the PC and for the phone. They are built again when
    `scripts/native`, `scripts/svpflow`, `scripts/lsfg` or `scripts/neural`, Rust's version or the NDK changes. The build scripts check
    their stamps too (`buildOnce`), so a damaged cache is built again.
  - The phone app's compiled C++ (ccache).
  - Next's build cache, for `windows-pages` only. The installer's job builds Next from nothing on purpose: what is
    released must not depend on an older build.
- **Pictures of the phone app:** `.github/workflows/phone-screens.yml` has no part in any release. It runs only for a commit with `[screens]` in its
  message on a branch other than `main`, or by hand, and `build.yml` waits for nothing of it (`docs/OFFSCREEN-SHADER-RENDERING.md`).
- **Android app:** once the release exists, the `android` job runs beside the Windows one, on Linux. From the
  release's tag it builds the phone's native libraries (or takes them from the cache), installs the phone's workspace (`npm ci -w apps/mobile`), runs
  `expo prebuild` and Gradle in `apps/mobile` (not `npm run apk`, which is the script for building on a Windows PC),
  checks the APK's signing key and package id, and attaches it to the same release. It runs twice, for `grabberX.apk`
  and for `grabberX.beta.apk`, the app for pre-releases that installs beside the normal one (ADR-28).
  Its version comes from the root `package.json`, so there is nothing to bump by hand. If the job fails, the desktop
  release is unaffected; re-run the job to add the APK. Phones install it through Obtainium (`apps/mobile/README.md`,
  ADR-22).
- **Releasing:** installed apps only see GitHub's "latest release", which skips pre-releases. On a push to `main`,
  a last job (`promote`) makes the release the latest one once the installer and both APKs are on it and
  `windows-checks`, `windows-pages` and `mobile-check` have passed, so every green build on `main` reaches installed apps
  and phones. If a build or a check fails or is skipped, the release stays a pre-release, even with the installer and the
  APKs on it. A `v*` tag pushed by hand also stays one; promote it with
  `gh release edit v<version> --prerelease=false --latest`.
- **Start with Windows:** the switch in Settings writes the user's `Run` registry entry through Electron, with
  `--at-login`, which starts grabberX hidden. `scripts/installer.nsh` removes the entry on an uninstall, not on an update.
- **Beta first:** put `[beta]` in the message of the last commit you push (for a pull request, in the merge or squash
  commit's message). The release then stays a pre-release: only grabberX Beta on the phone is offered it. Promote it
  with the command above when it is good, or push a later version without `[beta]`.
- **Not done:** a real signed build and a real release-to-release update (both need accounts outside this
  repo), and an automated test of the tray flow.

Handoff for whoever implements this. Goal: a user downloads `grabberX-Setup-x.y.z.exe`, runs it, and gets a
Start-menu app that opens in its own window. No Node, no `npm`, no terminal. Windows 10/11 x64 only.
Everything stays on the user's machine. The plan was written before the app moved to `apps/desktop/` (ADR-26): its
`src/…`, `next.config.ts`, `playwright.config.ts` and `.next/…` paths are the ones under `apps/desktop/`.

Decision record: Electron + `electron-builder` (NSIS, per-user). Alternatives considered and rejected:
portable zip + Edge `--app` launcher (smaller, but updates and installer are hand-rolled) and Tauri +
Node sidecar (Rust glue, still ships Node). Add the outcome to `docs/ARCHITECTURE.md` as **ADR-9** and
amend ADR-7 ("Not deployable; local `next start`"), which this work changes.

## Target shape

```
%LOCALAPPDATA%\Programs\grabberX\      installed app (replaced on update, never holds user data)
  grabberX.exe                         Electron main process
  resources\app\                       Next standalone output (server.js, .next, node_modules subset)
%APPDATA%\gather\                      GATHER_HOME: settings.json, runs\, queue.lock, bin\gallery-dl.exe
<library folder, user-chosen>\         default %USERPROFILE%\Pictures\grabberX
  <account>\Image, Video, archive.sqlite3
```

Process model: Electron main takes port 47821 (any free one if that is taken), starts the Next standalone server as a child process
bound to `127.0.0.1`, waits until it answers, then loads `http://127.0.0.1:<port>` in a `BrowserWindow`.
The server still spawns `gallery-dl.exe` exactly as `src/server/runner.ts` does today.

## What already helps

- `GATHER_HOME` is already honoured (`src/server/store.ts`, `gatherHome()`), so app state can live in `%APPDATA%\gather`.
- Cookie browser is already a setting (`firefox | chrome | edge | none`) in the form and the schema.
- `galleryDlPath` and `mediaRoot` are already settings, only their defaults are developer-specific.
- `outputFileTracingExcludes` in `next.config.ts` already keeps media out of the traced output.

## Work items

Do them in this order; each one is shippable and testable on its own.

### 1. Make the app location-independent (no Electron yet)

| File | Change |
|---|---|
| `src/server/store.ts` `defaults()` | `galleryDlPath` default from `GATHER_GALLERY_DL` env, else `<GATHER_HOME>\bin\gallery-dl.exe`, else keep `C:\tools\gallery-dl.exe` for dev. `mediaRoot` default from `GATHER_MEDIA_ROOT` env, else `process.cwd()` for dev. |
| `src/server/hosts.ts` | Replace the hard-coded `3210` with a port read from `GATHER_PORT` (default `3210`). Keep it free of `server-only`: `src/proxy.ts` imports it. Confirm the env var is read at request time, not inlined at build. |
| `src/proxy.ts` | The 403 message names `127.0.0.1:3210`; build it from the same port value. |
| `src/server/paths.ts` | No change needed for a dedicated library folder (reserved names are harmless there). Keep `resolveAccountDir` as the only path gate. |

Update `packages/shared/src/lib/command.test.ts` only if the default command changes (it should not). Add unit tests for
the env-driven defaults and for `isAllowedHost` with a non-default port.

Also in this step (code changes that make the app safe to package):

- **One env module.** Create `src/server/env.ts` that reads and exposes port, `GATHER_HOME`, media root,
  gallery-dl path and an `isPackaged` flag. `store.ts` and `hosts.ts` import from it instead of reading
  `process.env` themselves. Keep it free of `server-only` because `src/proxy.ts` needs the port.
- **No silent `process.cwd()` fallbacks when packaged.** `defaults()` in `store.ts` uses
  `mediaRoot: process.cwd()` and `gatherHome()` falls back to `<cwd>\.gather`. Installed, `cwd` is the
  install directory, which the updater replaces. When `isPackaged` is true and `GATHER_MEDIA_ROOT` or
  `GATHER_HOME` is missing, throw a clear error. Keep the `cwd` defaults for dev only.
- **First-run signal.** Add `isConfigured()` in `store.ts` (true once `settings.json` exists) so the UI can
  send a new user to the setup screen (step 4) instead of guessing from folder contents.
- **Create the media root if missing.** The runner spawns with `cwd: settings.mediaRoot`
  (`run-queue.ts`); a deleted folder makes the spawn fail with a confusing error. `mkdir` it first.
- **Validate the library folder.** `listAccounts()` in `src/server/library.ts` already lists only folders
  that contain an `archive.sqlite3`, so picking `Documents` does not turn its subfolders into accounts.
  What is still missing is `assertSafeMediaRoot()` in `src/server/paths.ts`, called from `saveSettings`:
  reject a media root inside the install directory (`GATHER_APP_DIR`) or the state folder (`GATHER_HOME`).
  The function exists as a stub; the rule itself is the open decision.
- **Log to a file.** Server errors go to `console.error`, which is invisible in a packaged app. Write to
  `%APPDATA%\gather\logs\` (rotate or cap the size) so users can send it with a bug report.
- **Expose versions.** A server function returning the app version (from env, set by the shell) and the
  `gallery-dl --version` output, used by Settings, About and the update check.
- **Playwright base URL.** `playwright.config.ts` assumes `127.0.0.1:3210`; read a port env var so the
  same specs can run against the packaged build (step 7).

### 2. Standalone build

- Add `output: "standalone"` to `next.config.ts`. Read `node_modules/next/dist/docs/` first (see AGENTS.md:
  this Next version differs from what you know), including how `public/` and `.next/static` must be copied next to `server.js`.
- Script `npm run build:standalone`: `next build`, then copy `public` and `.next/static` into the standalone folder.
- The standalone `server.js` reads `PORT` and `HOSTNAME`; the launcher must pass `HOSTNAME=127.0.0.1`.
- Verify by running `node .next/standalone/server.js` with a clean `GATHER_HOME`, on a machine path with spaces.
- Check the "Cache Components off" and `force-dynamic` constraints (ADR-8) still hold in the standalone build.

### 3. Electron shell

New folder `electron/` (not under `src/`; it must not be bundled by Next). Add `electron` and
`electron-builder` as dev dependencies. Main process responsibilities:

1. `app.requestSingleInstanceLock()`; a second launch focuses the existing window.
2. Use port 47821, or a free one if it is taken (listen on port 0, read it, close, hand it to the server). It has to
   stay the same between launches: `localStorage` (look, theme, library view, player volume) belongs to the origin.
3. Start the server with Electron's bundled Node (`utilityProcess.fork` or `spawn(process.execPath, ["server.js"])` with `ELECTRON_RUN_AS_NODE=1`), so no separate `node.exe` ships.
   Check the Electron Node version satisfies Next's minimum engine.
4. Env for the server: `GATHER_HOME=%APPDATA%\gather`, `GATHER_PORT`, `GATHER_MEDIA_ROOT` (from saved choice), `GATHER_GALLERY_DL`, `HOSTNAME=127.0.0.1`.
5. Poll the port until it answers, then `loadURL`. Show a small splash/"Starting…" page meanwhile; on timeout show an error page with the log path.
6. Security: `contextIsolation: true`, `nodeIntegration: false`, no preload unless needed. Block navigation away from `http://127.0.0.1:<port>`; open external links with `shell.openExternal`. This keeps the `src/proxy.ts` Host check meaningful.
7. On quit: shut the server down gracefully. Windows has no SIGTERM, and `child.kill()` is a hard kill that
   leaves `*.part` files and an orphaned `gallery-dl.exe` (the same reason `runner.ts` uses
   `taskkill /T /F`). Start the server with `utilityProcess.fork` and send it a shutdown message; the server
   side handles it by running the existing Stop logic for every active run (`taskkill /T /F`, then delete
   `*.part`) and then exits. If you use `spawn` instead, expose a shutdown endpoint protected by the Host
   check, the Origin check and a per-launch random token. Give the server a few seconds, then force-kill it.
   Closing the window while a download runs should ask first, or minimise to tray.
8. Optional but recommended: tray icon so long downloads survive closing the window.

### 4. First-run setup

Shown inside the app (a Settings-like screen) when `settings.json` does not exist yet:

1. Choose library folder (folder picker via Electron `dialog.showOpenDialog`, exposed through a minimal preload and IPC; default `Pictures\grabberX`, created if missing).
2. Verify `gallery-dl.exe` runs (`--version`); show the version.
3. Pick cookie browser; do a `--simulate --range 1-1` check against a public account and surface the result with the existing error kinds (`src/lib/error-kind.ts`). Chromium cookie reading can fail on recent Windows builds, so keep a clear "use a cookies.txt file" fallback in the copy.

### 5. gallery-dl as a separate, updatable component

X breaks scrapers often, so a frozen copy will rot. Ship the exe inside the installer as a seed, copy it on first run to `%APPDATA%\gather\bin\gallery-dl.exe`, and point `galleryDlPath` there.
After an update of grabberX, the first start puts the bundled gallery-dl over an older copy (`seedGalleryDl`, once for each release; `gallery-dl.exe.seed` names it). One that is newer stays.
To pin another build, change `BUILD_TAG` and `SHA256` in `scripts/fetch-gallery-dl.mjs`, then run `npm run fetch:gallery-dl` and `npm test -- page-reader tiktok-updates`.
Add "Check for updates" in Settings. Confirm with `gallery-dl --help` whether the standalone exe supports `--update`; otherwise download the latest release asset from the gallery-dl GitHub releases into `bin\` (write to a temp name, then rename). Show the version in Settings.
Licence: gallery-dl is GPL-2.0. Include its `LICENSE` in the installer and link to its source in an About screen.

### 6. Installer and updates

`electron-builder.yml`:

- `win` target `nsis`, `oneClick: false`, `perMachine: false`, `allowToChangeInstallationDirectory: false` (installs to `%LOCALAPPDATA%\Programs`, no UAC).
- `extraResources`: the seed `gallery-dl.exe` and its licence; `asarUnpack` anything the server must read as real files.
- **Uninstaller must not delete the library folder or `%APPDATA%\gather`.** Set `deleteAppDataOnUninstall: false`. Test it with a populated library.
- `electron-updater` with GitHub Releases as the provider; check on launch, download in the background, apply on quit.
- Code signing: unsigned builds trigger SmartScreen. Fine for a first friends-and-family release, add a certificate before wider distribution. Document the "More info → Run anyway" step in the README.

### 7. Tests and CI

- Keep `npm test` and `npm run test:e2e` unchanged and green; the second runs against a finished build.
- Add a packaged smoke test: install into a temp dir (or use the unpacked build), launch with a throwaway `GATHER_HOME`, assert the four pages load without `pageerror`, then quit and check no `gallery-dl` or `node` process remains.
- Use the existing `fake-gallery-dl.mjs` fixture to test a run end to end inside the packaged app without network.
- CI on `windows-latest`: `npm ci`, test, `build:standalone`, `electron-builder --win`, upload the installer as an artifact. Tag-triggered job publishes a GitHub Release.

## Deliberately left unchanged

- `explorer.exe` in `src/app/api/open-folder/route.ts` (Windows-only is in scope).
- `taskkill /T /F` in `runner.ts`; do not replace it with `child.kill()`.
- JSON state files and the pid-based `queue.lock` (a stale pid after a crash is already handled).
- The `src/lib` (pure) and `src/server` (server-only) split.

## Risks to check early

- **Next standalone file tracing** may miss files the server reads at runtime (anything via `fs`). Smoke-test every page and a real run.
- **Electron's Node vs Next's engine range.** If it does not match, fall back to shipping a pinned `node.exe`.
- **Antivirus false positives** on a freshly built, unsigned Electron app that spawns `taskkill` and `gallery-dl.exe`. Test on a clean Windows VM.
- **Port reuse race** between "pick free port" and the server binding it. Retry with a new port on `EADDRINUSE`.
- **Terms of service.** The app drives X with the user's own session. Keep it local-only, never log or transmit cookies, and include a short disclaimer on first run.

## Definition of done

A clean Windows 11 VM with no Node, Python or gallery-dl: install, complete first run, download one public account's images and videos, close and reopen (state kept), update gallery-dl from Settings, uninstall (library and `archive.sqlite3` files intact).
