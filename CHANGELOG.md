# Changelog

All notable changes to **grabberX** (desktop app, Android app, shared engine, and native smooth-motion modules) from its first release to today.

## Codebase Growth at a Glance

| Era | Versions | Major Milestones |
| --- | --- | --- |
| **Foundation** | `v0.1.0` – `v0.1.20` | Next.js 16 + Electron Windows installer, `gallery-dl` queue, account gallery & thumbnails, dark theme, scheduled updates, parallel workers, custom video player, local-network mobile web PWA, rebrand to **grabberX**. |
| **Offline & Redesign** | `v0.2.0` – `v0.2.4` | Bundled FFmpeg, PC-planned offline sync, Apple-style UI redesign, check-for-updates without downloading, experimental Google Drive sync, **native Android app** & **Liquid Glass** look. |
| **Native Mobile 1.0** | `v1.0.0` – `v1.0.6` | Automated Android APK releases (Obtainium), 1:1 desktop Liquid Glass shaders on Android, HTTP/2 mobile TLS gateway, SSE live sync, swipe-back transitions, Share to grabberX. |
| **Smooth Motion & Workspaces** | `v1.1.0` – `v1.1.43` | Frame interpolation (`open-svpflow`, `LSFG 3.1`), encrypted Google Drive uploads, npm monorepo (`apps/desktop`, `apps/mobile`, `packages/shared`), `server.asar` packaging, **Material 3** & **shadcn** looks, custom albums, duplicate finder, **grabberX Beta**, on-phone downloads, detached Drive browsing & offline Keep on phone. |
| **Security, AI & Polish** | `v1.2.0` – `v1.2.41` | Pinned HTTPS phone pairing, unified Storage page, generic web page reader, 23 property-test bug fixes, Stories & TikTok extractor, **LSFG 4**, **Hybrid Liquid Glass** + **Material 3 Expressive**, **DINOv2 More like this**, FTS5 caption search, **New** feed & Quick sort, **RIFE** neural smooth motion. |
| **Full Offline Phone** | `v1.3.0` | Queue edits, renames, deletes, uploads, settings, captions, Duplicates, and More like this on the phone while the PC is away. |
| **Calm UI & 100% Quality Audit** | `v1.4.0` – `v1.4.3` | Calmer desktop & phone layouts, faster mobile RIFE, full-codebase security/concurrency/native audit (SSRF, Drive auth, JNI/C++/Kotlin safety, FTS5 trigram index, race-free caches, CA backup, 0 ESLint warnings, 0 high/critical npm advisories). |

---

## [v1.4.3](https://github.com/D9theCoder/grabberX/releases/tag/v1.4.3) — 2027-01-03

### Security

- **SSRF guards hardened across PC and phone:** local-host checks in the Electron page reader, `gallery-dl` page extractor, and Android `PageActivity` now strip trailing dots, reject shorthand/octal/hex/decimal IPv4 encodings (`127.1`, `0177.0.0.1`, `0x7f000001`, `2130706433`), block IPv6 unspecified/multicast/Teredo/6to4/NAT64 ranges (`::`, `ff00::/8`, `2001::/32`, `2002::/16`, `64:ff9b::/96`), and block `.home` and `file:` requests.
- **Google Drive thumbnail auth isolation:** `fetchDriveThumbnail` only sends Google OAuth credentials to verified HTTPS `*.googleusercontent.com` / `*.googleapis.com` hosts and inspects redirect hops manually instead of following redirects to arbitrary domains.
- **Electron page reader & shell hardening:** scoped exported cookies strictly to the visited site and its stream hosts instead of all persisted browser cookies; ref-counted temporary local-host allowlists per browse session; cleared `onResponseStarted` listeners on close; and HTML-escaped all error messages and file paths rendered in Electron status pages.
- **CI & release supply-chain hardening:** lowered the Windows build job to `contents: read` with a separate write-scoped `windows-publish` job; added optional secret-driven Android release keystore signing (`ANDROID_KEYSTORE_*`, `ANDROID_CERT_SHA256`) with an explicit warning when falling back to the debug key; pinned `gallery-dl`'s `LICENSE` download to tag `v1.32.19` with SHA-256 verification; and upgraded `minimatch` to `^11.0.33` (0 high/critical `npm audit` advisories).

### On the PC

- **Faster caption search with exact wildcards:** caption search now uses SQLite's FTS5 trigram index (verified via `EXPLAIN QUERY PLAN`) while post-filtering literal `%` and `_` characters accurately.
- **Bounded request & ZIP memory:** `/api/library/files` now streams uploads with an immediate size cap instead of buffering oversized payloads in memory, and `/api/media/zip` checks total size before downloading Drive-only files.
- **Reliable AutoSync & SSE streams:** `pageVersion` now tracks `seenPosts` and album changes; run event streams detach abort listeners, stop heartbeats on write failure, and handle already-aborted requests cleanly.
- **Race-free caches & similarity index:** hardened `gallery-state`, `library`, and `similar/index` against concurrent read/write/clear/rename races; moved `own-files` dedup state to a global singleton across Next route bundles; wrapped multi-statement SQLite updates in rollback-safe transactions.
- **Smooth-motion cache & phone sync cleanup:** smoothed copies now follow renamed accounts (including across multiple renames) and never count a missing video as the last-watched file; refused phone uploads clean up empty folders and zero-byte part files.
- **Mobile TLS CA backup & recovery:** `mobile-ca.json` now maintains a `mobile-ca.json.bak` copy and preserves corrupted files as `mobile-ca.json.damaged-<time>` so paired phones keep trusting the PC.
- **Zero ESLint / React Compiler warnings:** resolved all 32 React Compiler warnings across desktop components and tightened CI's lint cap to `--max-warnings 0`.

### On the phone

- **Native smooth-motion crash & leak fixes:** added null-handle and dimension guards across the Rust JNI bridges (RIFE, LSFG, open-svpflow); fixed C++ Vulkan allocator and Gather pipeline leaks in RIFE; prevented `SmoothingProgram` work dimensions from rounding to zero; and fixed partial FBO cleanup and `GlException` handling in `VulkanShaderProgram`.
- **Android UI & sign-in fixes:** guarded `PageActivity` JSON parsing on the UI thread against malformed payloads; scoped `SignInActivity` cookie/WebStorage cleanup strictly to sign-in origins; cancelled pending `requestAnimationFrame` callbacks when gallery grids unmount; and added `PinFallbackTrustManager` to `scripts/check-apk.mjs`.

### Extractors

- Fixed `UnboundLocalError` in `grabberx_page.py` when `yt-dlp` fails before naming a stream, and guarded `grabberx_tiktok.py` against recording `0` as the oldest post timestamp when a post lacks a date.

## [v1.4.2](https://github.com/D9theCoder/grabberX/releases/tag/v1.4.2) — 2027-01-01

### Fixed

- **Android release APK check:** updated `scripts/check-apk.mjs` to verify the smooth-motion functions the phone app still ships after the v1.4.1 RIFE cleanup.

### Build & CI

- Kept desktop test temp files on the Windows runner's faster `D:` disk to speed up CI runs.

## [v1.4.1](https://github.com/D9theCoder/grabberX/releases/tag/v1.4.1) — 2027-01-01 *(pre-release)*

### On the phone

- **Faster RIFE startup:** compiled far fewer RIFE Vulkan shader programs on the phone.
- **Pinch-to-zoom & transitions restored:** brought back grid pinch-to-zoom, album open/close transitions, distinct haptic strengths, and motion-table timing for pinch fades.
- **Respect smooth-motion settings:** the phone's smooth motion now always runs at the settings chosen by the user.

## [v1.4.0](https://github.com/D9theCoder/grabberX/releases/tag/v1.4.0) — 2027-01-01

### On the PC

- **Download** is one column, with its buttons right under the form. With long options they stay in reach at the bottom of the window.
- **Library** has one toolbar. New folder, Find posts, Duplicates, Storage and Tidy up are under **More**.
- **Updates** has its own row in the sidebar, and **Refresh** is beside the name again.
- The viewer covers the whole window, and menus open from the button that was pressed. Slideshow and Show in folder are back in its bar.
- These apply to all three looks: Classic, Liquid Glass and shadcn.

### On the phone

- **Settings** has its sections as tabs at the bottom, each one tap away.
- A video's ⋯ menu has Loop, smooth motion and Autoplay together. Made on, Method and Frame rate are two steps away.
- When a phone can't smooth a video, the viewer now says why.

### Fixed

- **LSFG 4** is found again in a `Lossless.dll` that has it. Versions 1.2.40 to 1.3.0 said that it wasn't there.
- **RIFE** no longer freezes the phone app when a video starts.
- Checking for updates works in an app that was built on a PC.

### Known problem

- RIFE made on the phone is still too slow for real time, also on a fast phone: the video then plays as it is, and the viewer says so. Use LSFG or another method until #95 is solved.

## [v1.3.0](https://github.com/D9theCoder/grabberX/releases/tag/v1.3.0) — 2026-12-31

### On the phone (full offline & detached mode)

- **Keep using the app while the PC is away:** change PC settings and account options, rename, split, and delete accounts or files, and add new folders and files — changes queue locally and sync automatically when the PC returns.
- **Offline captions, history, and discovery:** keep every post caption, PC run history, and account status on the phone, and use **Duplicates** and **More like this** while away from the PC.
- **Offline schedule, New, and widget:** keep scheduled checks, the **New** feed, and the home screen widget working without the PC.

### Fixed

- Stopped **RIFE** from crashing the phone app when starting a video.
- Made the phone report PC state accurately while the PC is unreachable.

## [v1.2.41](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.41) — 2026-12-31

### Build & CI

- Stabilized the **New** page E2E specs by running them after the other suites and giving each retry its own isolated account.

## [v1.2.40](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.40) — 2026-12-31 *(pre-release)*

### Smooth motion

- **RIFE smooth motion** on both PC and phone, **LSFG** loading directly from a `Lossless.dll` picked on the phone, and a shared thermal/frame-time governor for hot or slow phones.

### On the phone

- **Check for updates** can now run on the phone without the PC.
- Only posts you explicitly open, favorite, or mark count as seen (scrolling past no longer clears New).

## [v1.2.39](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.39) — 2026-12-29

### On the phone

- **Liquid Glass polish:** made the viewer's glass sample the underlying photo/video (including processed videos), styled grid/list toolbars and **Quick sort** / **Mark all seen** with glass, marked pressed tabs immediately, and animated painted buttons.
- **Fixed:** removed the stray photo edge line beside details and fixed touch/lifecycle regressions by restoring standard screen mounting for covered screens and Library views.

## [v1.2.38](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.38) — 2026-12-29

### On the PC

- **Liquid Glass kit 4.0.7:** real glass for floating toolbars, tooltips, Updates, and Undo bars, with off-white pages, borderless painted buttons with kit motion, and clickable dropdowns above dialogs and toolbars.
- **Fixed:** glass now samples grid tiles reliably, keyboard/month jumps stay clear of floating bars, Delete sits on its own glass capsule, dark-mode red text has higher contrast, and glass ignores Windows transparency unless opted in.

### On the phone

- **Material 3 Expressive** replaces Material 3 on the phone.
- **Fixed:** badges sit cleanly inside rounded corners without clipping `99+` counts, and Quick sort buttons stay clear in narrow layouts.

## [v1.2.37](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.37) — 2026-12-29

### On the PC and phone

- **More like this:** find visually similar photos and videos across your library using DINOv2 embeddings.
- **Post captions everywhere:** save every post's caption, backfill captions for older posts, and search captions on both PC and phone.
- **New page & Quick sort:** review newly downloaded posts in one feed and triage them quickly.
- **Video duplicate detection:** detect the same video saved in different sizes or qualities.

### Fixed

- Cleaned up half-written temp files left behind when the app closes unexpectedly.
- Kept phone smooth-motion frames flowing when a video's measured frame rate changes, and centered phone badges cleanly inside rounded corners.

## [v1.2.36](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.36) — 2026-12-29

### Build & CI

- Isolated `own-files` linking property tests into fresh media roots to eliminate cross-test interference.

## [v1.2.35](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.35) — 2026-12-29 *(pre-release)*

### Downloads & TikTok reliability

- **Smarter TikTok updates:** list TikTok posts only as far back as needed, run a one-time backfill for posts older versions skipped, detect truncated/refused TikTok pages instead of treating them as the end of an account, and re-check doubtful ends once a day.
- **Phone update accuracy:** run the phone's TikTok updates through the custom extractor, read only new posts during phone updates, keep the PC's stopping point below late phone files, handle future-dated posts and moving ends, and detect/correct skewed phone clocks.

### Build & CI

- Added real `gallery-dl` test coverage for the phone's downloader in CI.

## [v1.2.34](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.34) — 2026-12-27

### Fixed

- **On-phone smooth motion:** added bounded burst waits on video start and loop so smooth frames throttle playback cleanly from frame 1.
- **Viewer touch handling:** prevented floating chrome bars from leaking taps through to the underlying viewer gesture stage, with new post-mortems and property tests.

## [v1.2.33](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.33) — 2026-12-27

### Fixed

- **On the phone:** fixed an Android smooth-motion crash, added distinct native haptic strengths via `VibrationEffect`, guarded 3-finger screenshot gestures from breaking grid pinch-to-zoom, improved Liquid Glass pill contrast, and fixed portal menu stacking.
- **On the PC:** fixed concurrent cache invalidation races in server coalescers.

## [v1.2.32](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.32) — 2026-12-27

### Performance

- Gzip-compressed the mobile library index, switched post parsing to zero-allocation paths, coalesced hot server I/O, and moved mobile grid selection state to per-tile subscriptions.

## [v1.2.31](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.31) — 2026-12-27

### Fixed

- Always check folder modification time in idle `walkOf` scans so newly added files appear immediately.

## [v1.2.30](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.30) — 2026-12-27 *(pre-release)*

### Fixed

- Fixed a smooth-motion crash, aligned Liquid Glass motion and settings 1:1 between PC and phone, improved performance and haptics, and sped up CI runs.

## [v1.2.29](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.29) — 2026-12-26

### Fixed

- Added bottom breathing room for lone-video viewer controls and updated smooth-motion E2E coverage.

## [v1.2.28](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.28) — 2026-12-26 *(pre-release)*

### On the PC and phone

- **Choose where updates run:** pick whether the PC or the phone runs account updates.

### Fixed

- The phone now reconnects reliably to the PC after a dead connection or changed port.
- PC updates no longer skip an X account's videos.

## [v1.2.27](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.27) — 2026-12-26 *(pre-release)*

### Liquid Glass overhaul

- **Hybrid glass by default** on both PC and phone (updating the desktop kit from 3.4.26 to 4.0.5), with tilt-reactive specular lighting on the phone and every Settings → Glass slider reaching Hybrid glass.
- Restricted glass strictly to floating chrome and controls over media, with plain CSS fallback when no GPU is available and faster shader startup.

### On the phone

- **Full-bleed viewer overlays** with idle auto-hide across all themes and richer haptic feedback.
- **Smooth-motion caching:** live-tee mobile smooth caching, warm engine cache, and split cache settings.

### Fixed

- Fixed Hybrid selection-bar glass, Frost 0 rim NaN, Transparency 0 tab lens, rapid double glass-setting updates, and lens highlight centering.

## [v1.2.26](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.26) — 2026-12-25

### On the PC and phone

- **Album covers** now show the newest post instead of a story.

### Fixed

- Kept smooth motion active after seeking in a video, and enabled pinch-to-zoom on processed videos on the phone.

## [v1.2.25](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.25) — 2026-12-25

### Smooth motion

- **LSFG 4 support** alongside LSFG 3.1 on Direct3D (PC) and Vulkan (phone), with a version picker in Settings on both apps showing which versions are available in your `Lossless.dll`.

## [v1.2.24](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.24) — 2026-12-24

### On the PC and phone

- Solid dialogs, dedicated **Update** settings, one-row album toolbars, and coordinated Google Drive file removal.

### Build & CI

- Added one-command cloud build scripts and precompiled native phone caches for cloud sessions.

## [v1.2.23](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.23) — 2026-12-24

### On the PC and phone

- **Account identity & links:** track accounts by permanent ID (not just username), set/edit which site and account an album belongs to, display each account's site, open shared links directly, and keep single-post downloads isolated from account update settings.
- **Posts & stories filter:** filter any album to show posts, stories, or both.

### Fixed

- Fixed updating an account when another account shares a similar folder name.

## [v1.2.22](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.22) — 2026-12-24

### Downloads

- **Stories & TikTok:** added dedicated TikTok site support and story downloading (including highlights-only accounts and per-account story preferences).

### Testing & CI

- Added offscreen Liquid Glass shader rendering without a phone, emulator screenshot capture in CI, and updated mobile E2E tests.

## [v1.2.21](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.21) — 2026-12-23 *(pre-release)*

### Build & CI

- Fixed CI cache key lookup so page-test build caches are reused across releases.

## [v1.2.20](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.20) — 2026-12-23 *(pre-release)*

### Build & CI

- Split Windows checks, Playwright page tests, and installer builds into parallel CI jobs with persistent caches for Next builds, native smooth-motion binaries, `gallery-dl`, Gradle, and ccache.

## [v1.2.19](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.19) — 2026-12-23

### On the PC and phone

- **Add folders & files from the phone:** create custom folders and upload your own photos/videos directly from the phone app.
- **Singles grouped by site:** group the Singles folder by source website instead of per-tile badges.
- **Clear all History** on both PC and phone.

### Fixed

- Plain Liquid Glass dialogs on desktop, keeping **New folder** open while an empty library populates, rejecting case-duplicate folder names, scoping folder undo to the phone that created it, leaving phone Settings back to the tab it opened from, and reading History once while another process holds the queue.

## [v1.2.18](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.18) — 2026-12-23

### On the PC and phone

- **Your own photos and videos:** create custom folders and add local photos/videos directly into the library, alongside faster updates.

### Fixed

- Updates list now tracks renamed and deleted accounts, both apps auto-refresh cleanly, and mobile glass buttons keep normal height beside two-line labels.
- Page E2E tests now run against a production build.

## [v1.2.17](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.17) — 2026-12-23

### Testing

- Gave the look-switching test its own isolated account to eliminate flakiness.

## [v1.2.16](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.16) — 2026-12-23 *(pre-release)*

### On the PC and phone

- **Singles folder:** save single-post downloads into one shared folder.
- **Property-based testing overhaul:** added invariant rules (`docs/INVARIANTS.md`) and fixed **23 bugs** uncovered across downloads, state, library, and mobile sync.

### Build & CI

- Removed retired smooth-motion engines from the Windows installer.

## [v1.2.15](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.15) — 2026-12-22

### Downloads & Google Drive

- **Page video playback & browser checks:** start embedded video players automatically when reading custom web pages, and reuse cookies from a check passed in the user's own browser.
- **Faster Google Drive uploads:** upload up to 32 files in parallel while automatically backing off when Google rate-limits.

### Fixed

- Redraw phone Liquid Glass cleanly after returning from the Android Home screen.

## [v1.2.14](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.14) — 2026-12-22

### Fixed

- Bundled the custom page-reader extractor into CI-built Android APKs as well as local builds.

## [v1.2.13](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.13) — 2026-12-22 *(pre-release)*

### Downloads

- **Generic web page reader:** download photos and videos from sites `gallery-dl` does not natively support, on both PC and phone.
- **Up to 128 parallel downloads** via a slider in Settings, and background saving on the phone.

### Performance & fixes

- Capped desktop Liquid Glass rendering to 60 fps on high-refresh displays, and avoided full-page mobile glass redraws except during list overscroll.

## [v1.2.12](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.12) — 2026-12-22

### On the phone

- **Clear file status badges:** mark cached files with a clock badge and kept files with a phone badge.
- Hide PC-only settings while the PC is unreachable, and preserve half-typed PC settings across brief disconnects.

### Fixed

- Prevented unknown or Instagram folders from being misidentified as X accounts; fixed split-album tracking, duplicate favorite keeping, Drive first-load offline display, slow keystore/Drive cold start, and immediate refresh after desktop file edits.

## [v1.2.11](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.11) — 2026-12-22

### On the PC

- Change the smooth-motion algorithm, method, and target frame rate directly from the video player.
- Updated the Liquid Glass kit to 3.4.26.

### On the phone

- **Liquid Glass performance & controls:** draw only the strip behind each glass element (including menus and sheets), stop redundant glass work during scroll, keep held lenses sharp and aligned with sliders, and add glass page controls, blurred headers, and a playback speed slider.

### Fixed

- Preserved the processed-videos cache limit when changing other cache settings.

## [v1.2.10](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.10) — 2026-12-21

### On the phone

- **Save all thumbnails locally** on the phone and drop automatic offline media copies in favor of explicit **Keep on phone**.

### Fixed

- Restored the album cover-to-grid flying transition.

## [v1.2.9](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.9) — 2026-12-21

### Fixed

- Fixed HTTPS pairing in Android release builds (R8 keep rules for the pinned trust manager).

## [v1.2.8](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.8) — 2026-12-21

### Fixed

- Clearly explain why Google Drive is unavailable on phones paired before HTTPS and offer a one-tap **Pair again** button.

## [v1.2.7](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.7) — 2026-12-21

### On the phone

- **Save phone-smoothed videos** locally and let the user choose which smoothed copy (PC or phone) takes precedence.

## [v1.2.6](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.6) — 2026-12-20

### On the phone

- Cache played PC-smoothed videos on the phone so replays start instantly, plus review fixes.

## [v1.2.5](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.5) — 2026-12-20

### Fixed

- Completed the opened-files cache on the phone and immediately drop cleared video copies from playback.

## [v1.2.4](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.4) — 2026-12-20

### On the phone

- Show opened files as a manageable cache in **Storage**.

### Fixed

- Stopped newly opened videos from restarting a couple of seconds into playback.

## [v1.2.3](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.3) — 2026-12-20

### Fixed

- Prevented **Storage → Kept files** from freezing the phone app on large libraries.

## [v1.2.2](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.2) — 2026-12-20

### On the PC and phone

- **Mixed-folder safety:** prevent cross-site folder collisions and add a **Split folder** tool for mixed-site folders.
- **Video durations everywhere:** ensure the phone always receives accurate video durations from file headers, Google Drive metadata, and playback.

## [v1.2.1](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.1) — 2026-12-20

### On the PC and phone

- **Unified Storage page:** view sizes, set limits, and clear caches from one Storage screen on both PC and phone.

### Performance & fixes

- Faster cold startup on Android, dismissible Storage error alerts, and look-matched dialogs on desktop.

## [v1.2.0](https://github.com/D9theCoder/grabberX/releases/tag/v1.2.0) — 2026-12-20

### Security

- **HTTPS phone pairing with certificate pinning:** pair phones over TLS pinned to the PC's local root CA, and lock the local server strictly to the app.

### Reliability

- Comprehensive audit hardening across both PC and phone so library state, Google Drive sync, run history, and kept phone files stay intact when transfers or connections fail.

## [v1.1.43](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.43) — 2026-12-19

### On the phone

- Keep individual files and whole albums in a chosen quality, act on kept files while away from the PC, and faster APK builds.

## [v1.1.42](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.42) — 2026-12-19

### On the phone & Drive

- Added offline gallery mode, cached smoothed video playback, faster Google Drive sync, and faster builds.

## [v1.1.41](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.41) — 2026-12-19

### Fixed

- Separated offline copies cleanly from normal browsing, Google Drive, and smooth motion, and made phone notices dismissible.

## [v1.1.40](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.40) — 2026-12-19

### Fixed

- Stopped creating smaller offline copies for files the phone already keeps in full quality.

## [v1.1.39](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.39) — 2026-12-19

### On the PC and phone

- Full offline copy settings on both PC and phone, and explicit **Keep on phone** controls.

## [v1.1.38](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.38) — 2026-12-19

### Performance

- Keep smoothed video copies on the phone, prefetch them ahead of playback, and remove artificial Google Drive data limits.

## [v1.1.37](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.37) — 2026-12-19

### Performance (detached Google Drive)

- Show the cached Drive list immediately, sync only incremental changes, load Drive photos in one request with disk caching, prefetch previews ahead of scroll, and share/compress HTTP connections with retries.

## [v1.1.36](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.36) — 2026-12-18

### Google Drive

- **View Google Drive directly on the phone** without the PC, with faster uploads and pause support.

### Fixed

- Fixed Drive account picker horizontal scrolling and double-toggles, stopped status poll actions from piling up in Settings, and stabilized E2E and Windows CI tests.

## [v1.1.29](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.29) — 2026-12-18

### Fixed

- Prevented CheckList rows from shrinking on desktop, and added the GitHub Pages project site.

## [v1.1.28](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.28) — 2026-12-17

### On the phone

- Added a **Search** button to the Classic and Material tab bars, and added saving the PC's smoothed copy of a video to the phone.

## [v1.1.27](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.27) — 2026-12-17

### Fixed

- Placed the desktop sidebar's theme toggle and **Updates** icon neatly side by side at the bottom.

## [v1.1.26](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.26) — 2026-12-17

### Fixed

- Long-press an album cover on the phone for its context menu, and keep the Material update-limits **Files** label unclipped.

## [v1.1.25](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.25) — 2026-12-17

### On the PC and phone

- **Updates menu & screen:** dedicated Updates menu on PC and Updates screen on phone, with update limits and a first-file prompt.
- **Most viewed sort** on both PC and phone, and PC-powered **Duplicates** view on the phone.
- **Phone storage management:** mark files kept on the phone, manage phone storage per account, long-press accounts for menus, and keep the glass viewer's photo unobstructed.

### Fixed

- Fixed detached-mode banner dismissal, album title clipping, back navigation from other tabs, and Drive account lists.

## [v1.1.24](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.24) — 2026-12-16

### On the phone

- **Download directly on the phone** when the PC is away, with server support to ingest phone-downloaded accounts back onto the PC.
- Tailored controls and layouts for each of the phone's looks.

### On the PC

- Reworked the video player controls for Classic, Liquid Glass, and shadcn.

## [v1.1.23](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.23) — 2026-12-16

### On the phone

- Closing an album now flies back into its cover card on the Library screen.

## [v1.1.22](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.22) — 2026-12-16

### On the PC

- **shadcn look:** added a third desktop look alongside Classic and Liquid Glass.
- **Delete account folders** from the Library, and automatically remove empty folders when their last file is deleted.

## [v1.1.21](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.21) — 2026-12-15

### On the PC and phone

- **Start with Windows** option in desktop Settings, smarter account update-check ordering, and a smoother viewer filmstrip.

## [v1.1.20](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.20) — 2026-12-15

### On the PC and phone

- **grabberX Beta** Android app (installs side-by-side for pre-releases), safer update cutoffs, a faster library, and library search.

## [v1.1.19](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.19) — 2026-12-15

### Fixed

- Smoothed out the video seek bar in the phone's Classic and Material looks.

## [v1.1.18](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.18) — 2026-12-15

### On the PC and phone

- **Custom albums, Duplicate finder, and Storage view** in the Library.
- **Undo after delete**, post captions in file details, loading placeholders, and a **New** badge on albums.
- **On the phone:** slideshow mode, download notifications, biometric/PIN app lock, home screen widget, and account health indicators.

## [v1.1.17](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.17) — 2026-12-15

### On the PC and phone

- **Pinch-to-zoom the Library grid** across 2, 4, or 6 columns with a lighter fade pinch option.

## [v1.1.16](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.16) — 2026-12-15

### On the phone

- **Material 3 look** added alongside Classic and Liquid Glass.

## [v1.1.15](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.15) — 2026-12-15

### Fixed

- Kept the phone grid's scroll position synced with the list after zooming.

## [v1.1.14](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.14) — 2026-12-15

### Performance

- Sped up Library list scrolling on the phone.

## [v1.1.13](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.13) — 2026-12-15

### Performance & packaging

- **Single `server.asar` archive:** packed the desktop standalone server into one archive for much faster installs and updates, and skipped native svpflow/LSFG rebuilds when unchanged.

### On the PC and phone

- Custom date ranges now default to the last 30 days; desktop Liquid Glass uses the kit's input and date reel and opaque context menus; phone Library list gains a glass toolbar, grid-style album opening, and repaint-free scrolling.

### Fixed

- Restored the saved path when a Settings path input is cleared.

## [v1.1.12](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.12) — 2026-12-15

### Refactor & reliability

- Broad codebase simplification across desktop server modules, Drive sync, offline copies, UI primitives, mobile viewer/lens/menus, native modules, and test helpers, plus fixing an LSFG shader fetch cancel on unpair and several Drive/viewer bugs.

## [v1.1.11](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.11) — 2026-12-14

### Architecture

- Reorganized the repository into an npm workspace (`apps/desktop`, `apps/mobile`, `packages/shared`) and added mobile checks to every pull request in CI.

## [v1.1.10](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.10) — 2026-12-14

### Fixed

- Shortened desktop video player buttons, updated dependencies, and cleared `npm audit` warnings.

## [v1.1.9](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.9) — 2026-12-14

### On the phone

- Made the phone's slow-motion frame-rate limit configurable (480 fps by default).

## [v1.1.8](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.8) — 2026-12-14

### Smooth motion

- **LSFG 3.1 support** on both PC and phone using the user's own `Lossless.dll`, improved open-svpflow settings, and PC-backed video smoothing for phones.

### Fixed

- Better scene-cut detection and frame pacing in RIFE/EMA-VFI, and fixed opening the player's algorithm menu after another glass menu.

## [v1.1.7](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.7) — 2026-12-14

### On the phone

- Manage processed/smoothed videos from the phone with a dedicated list page, and fixed Android smooth motion startup and pacing.

## [v1.1.6](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.6) — 2026-12-14

### Build & CI

- Automatically promote a `main` pre-release to **Latest** once both Windows and Android builds pass.

## [v1.1.5](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.5) — 2026-12-14 *(pre-release)*

### On the phone

- Added bottom Settings tabs with a Liquid Glass lens and a sheet editor for extra parameters; fixed the one-row album toolbar, glass segment slides, and video pinch zoom.

## [v1.1.4](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.4) — 2026-12-14 *(pre-release)*

### Fixed

- Kept `open-svpflow` loaded on Android and let it release its frame feed cleanly.

## [v1.1.3](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.3) — 2026-12-14

### Performance & fixes

- Cached archive tips, batched thumbnail warmer stats, and kept the library grid fast with large selections and favorites.
- Fixed stopped queued runs starting anyway, queue position counts, byte-size reporting, two slow leaks, phone drag-select scrolling, filmstrip settling, undone stars, and deleting already-missing files from the phone.

## [v1.1.2](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.2) — 2026-12-13 *(pre-release)*

### On the PC and phone

- Grouped phone Settings into tabs, added an album toolbar and account list on the phone, synced per-account update state to paired phones, and adopted matching checkboxes across desktop Liquid Glass and phone.

### Fixed

- Fixed Windows Drive upload typecheck and rendered the desktop player's algorithm picker as a solid menu.

## [v1.1.1](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.1) — 2026-12-13 *(pre-release)*

### Security & fixes

- **Encrypted Google Drive uploads** on the PC, and kept the phone's smoothing engine alive while frames are being rendered.

## [v1.1.0](https://github.com/D9theCoder/grabberX/releases/tag/v1.1.0) — 2026-12-14

### Smooth motion

- **Frame interpolation** with playback-speed matching and an in-player algorithm picker.

### On the PC

- Bulk updates now skip paused accounts and automatically pause gone/deleted accounts.
- Kept the desktop app on a consistent local port so saved preferences survive restarts.

## [v1.0.6](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.6) — 2026-12-12

### On the PC and phone

- **Share to grabberX**, post-grouping toggle, hardware-accelerated video prep with pause support, clearer non-glass video player controls, updated Liquid Glass kit, and a round of UI fixes.

### Performance & fixes

- Stopped the phone app from relisting/regrouping the whole library during active use, and fixed a desktop `npm run dev` reload loop.

## [v1.0.5](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.5) — 2026-12-12

### On the phone

- Added **Google Drive settings** on the phone and matched desktop Liquid Glass press, lens, and menu physics.

### Fixed

- Resumed interrupted Drive uploads, survived individual file failures, and clearly reported a full Google Drive.

## [v1.0.4](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.4) — 2026-12-12

### On the phone

- Brought 1:1 desktop Liquid Glass controls, spring physics, and gallery animations to the Android app.

## [v1.0.3](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.3) — 2026-12-11

### Performance & CI

- Switched the mobile TLS gateway to **HTTP/2**, added desktop **SSE live sync**, concurrent thumbnail warming, compact phone listings, faststart MP4s with poster hold until first frame, and parallel Windows/Android CI builds with caching.

### Fixed

- Prevented closing SSE controllers after client abort.

## [v1.0.2](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.2) — 2026-12-11

### On the phone

- Interactive Apple-style swipe-back navigation, branded splash screen, redesigned Download UX, instant media preloading, zero close ghosting, and Apple Photos pinch morph.

### Performance & CI

- Served phone media directly from the gateway, cached hot server reads, added Ubuntu Android APK builds with Gradle caching, and hid the Windows close-to-tray balloon notification.

## [v1.0.1](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.1) — 2026-12-11

### On the phone

- Rewrote mobile Liquid Glass 1:1 from the desktop shader, switched to 480px online thumbnails, added instant viewer open with token-owned flights and UI-thread gestures, removed the legacy mobile web UI in favor of `/m/api` JSON routes, and added Android E2E and performance benchmarks.

## [v1.0.0](https://github.com/D9theCoder/grabberX/releases/tag/v1.0.0) — 2026-12-11

### Native Android app milestone

- **Official Android APK releases:** CI now builds and attaches `grabberX.apk` to every GitHub release (versioned from the root `package.json`) with Obtainium auto-update documentation.

## [v0.2.4](https://github.com/D9theCoder/grabberX/releases/tag/v0.2.4) — 2026-12-11 *(pre-release)*

### Major features (pre-release)

- **Native Android app** (Expo) and **Liquid Glass** look on both PC and phone with full Glass settings and shader/snapshot optimizations.
- **Experimental Google Drive sync** with on-demand streaming cache.

### Fixed

- Improved offline gallery fallback when the PC is unreachable, large-selection deletes, offline video prep, video seek responsiveness, and Drive deletes/renames.

## [v0.2.3](https://github.com/D9theCoder/grabberX/releases/tag/v0.2.3) — 2026-12-08

### Redesign

- **Apple-inspired UI redesign** across desktop and phone with unified design tokens, a manual Refresh button, and calmer auto-sync.

### Fixed

- Eliminated layout shifts, made check buttons always respond, kept album update status off titles, and kept the Download page within 1280×820 without `gallery-dl`.

## [v0.2.2](https://github.com/D9theCoder/grabberX/releases/tag/v0.2.2) — 2026-12-08

### On the PC

- **Check for updates without downloading**, alongside a broad speed and safety overhaul.

## [v0.2.1](https://github.com/D9theCoder/grabberX/releases/tag/v0.2.1) — 2026-12-03

### On the PC and phone

- Choose the folder for offline copies in Settings, and grant paired phones desktop controls behind per-device permission switches.

## [v0.2.0](https://github.com/D9theCoder/grabberX/releases/tag/v0.2.0) — 2026-12-02

### Major features

- **Bundled FFmpeg** in the Windows installer.
- Rewrote **offline sync** around a PC-side plan and added Apple Photos-style motion to both galleries.

### Fixed

- Cleaned up legacy `.jpg` offline copies on upgrade, and allowed CI to ship hand-set versions without auto-bumping.

## [v0.1.20](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.20) — 2026-12-02

### On the PC and phone

- Turned the Library into a visual gallery, redesigned the phone gallery with **favorites** and offline sync fixes, auto-hid fullscreen video controls until interaction, collapsed viewer chrome in fullscreen, and limited double-click zoom to images.

## [v0.1.19](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.19) — 2026-11-23

### Fixed

- Preserved zoom level when double-clicking video sides to skip.

## [v0.1.18](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.18) — 2026-11-23

### On the phone

- Brought the full desktop Download form to the phone and added sharing any link directly into grabberX.

## [v0.1.17](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.17) — 2026-11-23

### On the phone

- Added remote downloads from the phone, an offline phone gallery, and local HTTPS fixes.

## [v0.1.16](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.16) — 2026-11-20

### On the PC and phone

- Added a **custom video player** with zoom-safe controls and playback tests across desktop and phone.

## [v0.1.15](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.15) — 2026-11-20

### Fixed

- Resolved audit bugs across the server runtime, gallery, and mobile view, and added quality-of-life improvements.

## [v0.1.14](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.14) — 2026-11-20

### Downloads & Library

- Extended smart update cutoffs to non-X sites, auto-advanced the Run panel to the next queued job, and added an **Up to date** marker in the Library.

## [v0.1.13](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.13) — 2026-11-20

### Downloads

- Bounded X/Twitter updates by the newest archived post ID and reconciled completed progress totals.

## [v0.1.12](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.12) — 2026-11-13

### Mobile PWA

- Added local **HTTPS** and a downloadable Root CA certificate for installing the mobile gallery PWA.

## [v0.1.11](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.11) — 2026-11-13

### Mobile PWA

- Added a mobile gallery PWA install prompt and offline fallback page.

## [v0.1.10](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.10) — 2026-11-13

### Mobile web gallery

- Brought mobile gallery parity, pinch/element zoom, and video controls.

## [v0.1.9](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.9) — 2026-11-12

### Downloads

- Counted run progress in posts, added live transfer speed for large files, and cached library totals.

## [v0.1.8](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.8) — 2026-11-12

### Rebrand & progress

- Renamed the app from *gather* to **grabberX** and added live download speed, data total, ETA, and an estimated progress bar.

## [v0.1.7](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.7) — 2026-11-12

### Fixed

- Loaded mobile video thumbnails without needing a desktop visit first, raised the phone ZIP limit, and hid virtual network adapter addresses.

## [v0.1.6](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.6) — 2026-11-12

### Mobile access

- Shared the desktop library read-only with phones over the local network.

## [v0.1.5](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.5) — 2026-11-12

### Downloads & updates

- **Parallel downloads:** download a single profile with up to 4 concurrent workers.
- **Auto-update reliability:** install downloaded app updates automatically instead of waiting for quit, show live counts in History during runs, and keep segmented controls on one row from 640 px up.

## [v0.1.4](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.4) — 2026-11-12

### On the PC

- **Dark theme**, compact Run page, gallery multi-selection, top-bar active-tasks bubble, close-to-tray support, and manual **Check for updates** from Settings and the tray menu, plus gallery/run-panel responsiveness improvements.

## [v0.1.3](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.3) — 2026-11-11

### Major features

- **Account media gallery** with range-request streaming and `sharp` thumbnails.
- **Scheduled automatic updates** with per-account pause and completion notifications.
- **Cookie health checks** before runs and in Settings.

### Polish & fixes

- Unified control heights, aligned headers, prevented horizontal scrolling on phones, wrapped long command lines, and added a desktop app download link when opened in a browser.

## [v0.1.2](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.2) — 2026-11-11

### Build & CI

- Automated patch version bumping and GitHub release publishing on every push to `main`.

## [v0.1.1](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.1) — 2026-11-12

### Release

- Patch release verifying the automated release pipeline.

## [v0.1.0](https://github.com/D9theCoder/grabberX/releases/tag/v0.1.0) — 2026-11-12

### Initial release

- **Desktop web app & Electron Windows installer:** Next.js 16 front end (`Run`, `Library`, `History`, `Settings`) wrapped in an Electron shell with first-run setup, bundled `gallery-dl`, graceful shutdown, and NSIS installer with auto-update support.
- **Download engine:** strict single-folder queue, site registry, job schema, live SSE log streaming with secret masking, and error classification.
- **Library management:** multi-layout media counting, safe folder validation, and in-place account folder rename/move.
