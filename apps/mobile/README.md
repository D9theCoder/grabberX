# grabberX for Android (React Native)

The phone gallery as a native app, with these tabs: **Library** (browse, view, keep files,
select, save, share, delete, rename, and see what is **New**), **Favorites** across accounts, **Download** (the whole form, and run status;
without a connection **Offline** takes its place, with what is saved on the phone), **History** (every run, its log and its actions), and the PC's **Settings**. It talks to the gateway in grabberX on the
PC. Run logs and the PC's settings need a grabberX that has the `/m/api/history` and `/m/api/settings` routes, so
update the PC together with the app. See ADR-18 in `docs/ARCHITECTURE.md`.

The app lives in `apps/mobile/` of the repository's one npm workspace, and shares code with the PC app through
`packages/shared/`. Install from the repo root: `npm ci` for both apps, or `npm ci -w apps/mobile` for the phone app's
packages only (what CI does).

## Run it on a phone

On the PC, in grabberX:

1. Settings → **Phones**: turn phone access on.

To use the app, [install it with Obtainium](#install-and-update-with-obtainium). To try a change while developing, use a debug build. Expo Go
can't run this app: it lacks the app's own native modules (the glass, smooth motion, Google Drive, sharing…).

Connect the phone over USB, with USB debugging on. Then, in PowerShell, from the repo root:

```powershell
npm ci                                 # one workspace, so this installs both apps
npm run apk:debug -w apps/mobile       # once, and again after a change to native code; writes grabberX-debug.apk
$adb = "$env:LOCALAPPDATA\Android\Sdk\platform-tools\adb.exe"
& $adb install -r apps\mobile\dist\grabberX-debug.apk   # over the installed app; pairing and saved files stay
& $adb reverse tcp:8081 tcp:8081
cd apps/mobile
npx expo start --localhost --port 8081
```

A change to JavaScript shows at once. In the app, choose **Scan QR code** and point it at the code from grabberX → Settings → Phones → **Pair a phone** → **Show code**. Pasting the link works too.

What the phone may change is set per phone on the PC, in Settings → Phones: starting downloads, favorites, managing
runs and history, deleting and renaming, adding folders and files, and settings. Anything switched off stays dimmed and says which switch it
needs. Delete moves files to the PC's Recycle Bin. **New folder** (the Library's ⋯ menu) and **Add files** (an account's menu) copy
photos and videos from the phone to the PC while it can be reached.

## Install and update with Obtainium

[Obtainium](https://github.com/ImranR98/Obtainium) is an Android app that installs apps straight from their GitHub
releases and tells you when there is a new one. On the phone:

1. Install Obtainium: download `app-arm64-v8a-release.apk` from
   <https://github.com/ImranR98/Obtainium/releases/latest>, open it, and allow installing from that source.
2. In Obtainium, tap **Add app**, enter `https://github.com/D9theCoder/grabberX`, and set the options for the app you
   want:

   | App | Include prereleases | Filter APKs by regular expression |
   | --- | --- | --- |
   | **grabberX** (full releases) | off | `grabberX\.apk` |
   | **grabberX Beta** (also pre-releases) | on | `beta\.apk` |

3. Tap **Add**, then **Install**. If that app is already on the phone, this updates it and keeps the pairing and what
   is saved.
4. For both apps, add the same address a second time with the other row's options.

The two are separate apps with their own pairing, settings and saved files, so pair each with the PC. The PC lists
the second as "Android · grabberX Beta".

**If you added grabberX before there was a beta,** open it in Obtainium, and set its APK filter to `grabberX\.apk`. A
release now holds two APKs, and without the filter Obtainium asks which one to take.

grabberX gets a version when it is promoted, the same moment installed PCs do. grabberX Beta gets it as soon as its APK
is built, and is the only one to get a version pushed with `[beta]` in its commit message (`docs/PACKAGING.md`).

The repository is public, so no GitHub token is needed.

## Build the APK

An APK is the app as a file you install on the phone. CI builds one for every release; build it
yourself to try a change before pushing.

```powershell
npm run apk -w apps/mobile     # from the repo root; writes apps\mobile\dist\grabberX.apk
$env:GRABBERX_VARIANT = "beta"; npm run apk -w apps/mobile   # grabberX Beta, as grabberX.beta.apk
npm run apk:fast -w apps/mobile    # the same app built sooner, without R8 and lint: larger, for trying a change
npm run apk:debug -w apps/mobile   # reads its JavaScript from Metro over USB, as grabberX-debug.apk
```

Only what changed is built again: the native libraries, the packages and the Android project are each left alone while
what they are made from is the same. `pwsh apps/mobile/scripts/build-apk.ps1 -Clean` starts over.

Copy `apps\mobile\dist\grabberX.apk` to the phone, open it, and allow installing from that source when Android asks.
A newer build installs over the old one and keeps the pairing and what is saved.

It builds the libraries of smooth motion, LSFG and RIFE first (`build.mjs` in `scripts/svpflow`, `scripts/lsfg` and `scripts/neural`), which
needs Rust, git, CMake and the Android NDK.

It needs the Android SDK (`ANDROID_HOME`, by default `%LOCALAPPDATA%\Android\Sdk`) and Java 17 (taken from
`%LOCALAPPDATA%\Android\jdk-17` if it is there). Gradle downloads what else it needs on the first run. The build runs in
`C:\gx`, because Windows paths get too long from anywhere deeper; set `GRABBERX_APK_DIR` to use another short folder.

The version is the one in the repo's root `package.json`, and Android's `versionCode` is computed from it
(`app.config.js`): 0.2.4 is 2004.

The APK is for 64-bit ARM phones (`GRABBERX_APK_ABI = "x86_64"` builds one for an emulator, as
`apps\mobile\dist\grabberX-x86_64.apk`) and is signed with the Android template's shared debug key, the same on this PC
and in CI, so either one installs over the other. That is fine for your own phone, but not for the Play Store or for handing to
other people.

The app talks to the PC over HTTPS and trusts only the PC whose code it scanned (ADR-18). `app.json` still allows plain HTTP
for phones paired before that; Settings → Connection → **Pair again** moves them over.

### On your own phone, without your own files

`grabberX Test` is a debug app of its own beside your grabberX. It only sees a made-up library, and your app's files and pairing are never opened.

```powershell
$env:GRABBERX_VARIANT = "test"; npm run apk:debug -w apps/mobile   # once, and after a change to native code
npm run phone -w apps/mobile                # installs it, pairs it with a throwaway PC and starts Metro; Ctrl+C stops them
npm run snap -w apps/mobile -- glass album  # while it runs: pictures of the pages, in .artifacts/snap (no words: every page, every look)
npm run phone -w apps/mobile -- --remove    # takes it off the phone
```

## Check it

Run these in `apps/mobile/`; from the repo root, add `-w apps/mobile` to the `npm run` and `npm test` commands.

```powershell
npm run typecheck
npm test                              # saving thumbnails and files, flying pictures, zoom and grid pinch geometry, preloading
npm run bench                         # times the per-frame code in Node; no phone needed
npm run test:e2e                      # the installed app on an emulator; about 10 minutes
npm run screens                       # pictures of every screen, look and theme on that emulator, to look at
npm run screens:github                # the same on an emulator of GitHub's
npm run glass                         # the Liquid Glass alone, drawn from its shader in seconds; no phone needed
npx expo-doctor
npx expo export --platform android
```

Unit tests are only for what is hard to reach from the screen. Everything else is checked end to end.

### `npm run bench`

Fails if something that runs on every frame, scroll event or tap takes longer than its budget: which tiles wake when a
picture leaves the grid, the transforms of a flying picture, the scroll and pinch handlers, grouping a 2,000-file
album, and opening one account or the Library tab in a 10,000-file, 40-account library (it must cost what that account
does, not what the library does). It needs Node 22.15 or later and nothing else.

### `npm run frames`

Measures on a real phone what glass costs a scroll, and fails above 3 ms a frame. Connect the phone by USB, open a grid of
the smallest tiles in Liquid Glass, start it, and scroll until it says it is done. It reads only grabberX's frame times.
`ADB` names another adb than the Android SDK's. With `-- --open` it measures opening and closing pages instead: go in and out
of albums and Settings until it is done.

### `npm run glass`, `npm run screens` and `npm run screens:github`

Pictures to judge by eye, for people and for AI agents, which can open them. `docs/OFFSCREEN-SHADER-RENDERING.md` says which to
use when, what each can't show, and every word and setting they take.

### `npm run test:e2e`

Starts a throwaway grabberX with a made-up library in a temporary folder, installs the app on an emulator, pairs it and
drives it through adb: online thumbnails, History and the PC's settings, the Library list in every look, the Download screen
in Classic and Liquid Glass and both themes (with "Can start downloads" off and on), ten
quick open-and-Back cycles, and frame timing (`dumpsys gfxinfo`) of scrolling, opening and gestures. Screenshots, the
phone's requests, the log and `report.json` land in `apps/mobile/e2e/.artifacts/`.

It needs, once:

- `npm ci` and `npx playwright install chromium` in the repo root (it uses the PC app and its packages).
- The Android SDK and an emulator image named `gx`. A running emulator is used as it is; otherwise `gx` is started
  without a window and shut down afterwards.
- An APK for the emulator, again after any change to the app:
  `$env:GRABBERX_APK_ABI = "x86_64"; npm run apk -w apps/mobile`.

Stop `npm run dev` first (Next allows one dev server per folder). An installed grabberX can stay running. The test
erases the app's data on the device, so it refuses a real phone unless `E2E_ALLOW_PHONE=1`, or the app is grabberX Test.

| Variable | What it does |
| --- | --- |
| `E2E_AVD` | Which emulator image to start instead of `gx`. |
| `E2E_SERIAL` | Which adb device to use. |
| `E2E_APK` | Which APK to install instead of `dist\grabberX-x86_64.apk`. |
| `E2E_WINDOW` | Set it to see the emulator's window. |
| `E2E_GPU` | How the emulator draws: `host` (the PC's graphics card) unless set. `lavapipe` needs none, and is slow. |
| `E2E_SLOW` | `1` leaves out the tests that depend on when a frame comes. Set on GitHub, whose emulators have no graphics card. |
| `E2E_RETRIES` | How often a failed test is tried again: 0 unless set. The report names what passed only then. |
| `E2E_ONLY` | Comma-separated pieces of test names (`library list,glass`): only those tests run, after pairing and before the log check. |

## Layout

Paths are inside `apps/mobile/`.

- `src/app/`: screens (Expo Router). `(tabs)/(library)` holds the library and one account;
  `(tabs)/favorites`, `(tabs)/download`, `(tabs)/offline`, `(tabs)/history` and `(tabs)/search` are the others; `pair` is
  the pairing screen. `(settings)` holds Settings and its pages, which lie over the tabs. Favorites, History and Search have an account screen of their own, so an album opened there is
  pushed over that tab and the Library never shows on the way.
- `src/core/`: pure code: what the app asks the PC (`api`), the library
  listing, the engines that save thumbnails and kept files (they reach the disk and network only through small interfaces), drag
  selection, where everything in a grid is at each column count (`grid-geometry`), the preloader and video player pool
  (`media-ready` in `src/state/` fills them), and the rules of the Download form, runs and settings.
- `src/ui/`: what every screen is built from: the theme (colors, radii, spacing, type, bar heights), header, tab bar,
  action bar, sheets, grouped rows and buttons, and the shared movement (`motion`, `flight`, `portal`). A different
  look changes these, not the screens' logic.
- `src/gallery/`, `src/runs/`, `src/download/`: the parts of those screens. Gestures and animations run on the UI
  thread.
- `src/state/`: what is kept on the phone (session in secure storage, the last listing, preferences, offline files),
  saving to the gallery, and the hooks that read from and act on the PC.

Screens in the Library, Favorites, Search and History tabs are pushed and popped by the JavaScript stack (`expo-router/js-stack`), set up in
`src/ui/apple-stack.ts` to move as iOS's navigation controller does: the screen under the top one slides back a third of
the width behind a dim and a soft edge, and everything settles on the iOS spring. There is no swipe back of the app's
own, so sideways touches belong to the screen; the header's Back button and Android's Back take the slide. Albums are
the exception (`use-album-flight.ts`): one opened from its card fades in around the cover flying into its tile, and
every album goes back the same way, its tile flying into the cover while it fades off the Library. When the tile or the
cover isn't in sight, it only fades.

The launch screen is the app's "g" on the paper colour of each theme (`expo-splash-screen` in `app.json`, drawn from
`assets/splash-icon.png` and `splash-icon-dark.png`, the foreground of the launcher icon recoloured). `src/app/_layout.tsx`
keeps it up until the first screen has been laid out and two frames have followed, so Android never shows its own
unstyled window between the launch screen and the app.

Grouping, sorting, file name parsing, the API types, the icons' drawings (`lib/icon-paths`) and the springs and
durations (`lib/motion-core`) come from `packages/shared`, imported as `@grabberx/shared/...`, the same code the PC app
runs. `metro.config.js` keeps Expo's defaults, which watch this app, that package and the root `node_modules`.

## Looks

Settings → **General** → **Group a post's files** (on by default) shows a post's photos and videos as one tile.

Settings → **General** → **Look** switches between **Classic** (the default), **Liquid Glass**, Apple's current
design language, and **Material 3 Expressive**, Android's own. It applies at once and is kept on the phone, through unpairing too.

Liquid Glass changes more than the material: a floating tab bar with search that shrinks as you scroll down, toolbar
icons in floating capsules with content scrolling under them, menus and questions that grow out of the button you
pressed, and floating sheets. See `docs/DESIGN.md` §8.2.

Material 3 Expressive follows Google's design: colours from the wallpaper, controls whose shape answers the finger, button groups, a floating toolbar, wavy progress, menus and dialogs. It
has no settings of its own. See `docs/DESIGN.md` §8.3; its controls are in `src/ui/material.tsx`.

With Liquid Glass, **Glass** under the choice has the PC's settings (`docs/DESIGN.md` §2.1), among them **Glass type**: Hybrid, the default, or Liquid. The
phone adds switches for the light that follows its tilt and for the tab bar's shrinking, and the color of the selected tab (`src/core/glass-settings.ts`).

The glass is the app's own native module, `modules/liquid-glass`: the PC's shaders for both types
(`apps/desktop/src/components/liquid-glass/engine.ts`) ported to Android's AGSL. It bends what is behind it on Android 13 and later; Android 12 blurs without the bend; older
versions draw it nearly solid. With the phone's **High contrast text** on, surfaces are solid (Android has no "reduce
transparency" an app can read), and **Remove animations** stops the movement.

In code, the difference lives in `src/ui`: `look.tsx` holds the choice, `theme.ts` the two sets of sizes, `glass.tsx`
the material. Screens hand their header, floating parts and menus to `Screen` and `Menu` and don't ask which look is
on. `Glass` shows only what an active `Backdrop` drawn before it holds, so it is never put inside that `Backdrop`.
Glass over the whole app (tab bar, menus, sheets) finds the backdrop of the screen under it by itself.

## Thumbnails and kept files

Settings → Storage → **Save all thumbnails** saves a small picture of every file, about 8 KB each, and
from then on those of new files (ADR-40). **Kept files** are whole files or smaller sizes, by hand, by account or because
they are favorites (ADR-38). Both live in the app's own storage, survive restarts and go on where they stopped. Unpairing,
or removing the phone on the PC, deletes everything.

Saving goes on after the app leaves the screen, behind a notification, and with the app closed Android starts it about every
hour (ADR-41). `src/state/saving.ts` decides when the engines run, `modules/phone-services` (`Saving.kt`) is Android's side,
and `src/entry.ts` registers what runs without the app's screens.

## Downloads on the phone

With the PC out of reach the phone downloads by itself, at full quality, and sends the files to the PC when it is back
(ADR-36). The module `modules/phone-downloads` holds gallery-dl's runner (Python), the queue, the sign-in page and the sync
(Kotlin). `src/state/phone.ts` is its JS side and `src/core/phone-files.ts` lays its files over the PC's list.

- **Settings → Phone → Update accounts with** chooses who updates accounts when you ask for it on the phone: **Automatic** (the PC, or
  the phone while the PC is away), **PC** or **This phone**.
- **Check for updates** (Library → Updates) runs where the updates do. On the phone it downloads nothing (ADR-58). Its tests run in the folder the APK is built in:
  `.\gradlew.bat :grabberx-phone-downloads:testDebugUnitTest`.
- The phone signs in to X and Instagram itself, under Settings → Phone. Bluesky, Reddit and other links need no sign-in.
  Pixiv only downloads on the PC.
- Files are kept in the app, or in `Pictures/grabberX` with **Show in the phone's gallery** (Android 11 and later).
  Uninstalling the app deletes those kept in the app, so sync first: Settings says how many the PC doesn't have yet.
- Building the app needs Python 3.13 on the PC (`winget install Python.Python.3.13`), for Chaquopy to install `requests`.

## Google Drive without the PC

With **Can view Google Drive away from the PC** on for this phone, files on Google Drive that the phone hasn't saved open
straight from there while the PC can't be reached (ADR-37). The module `modules/drive-viewer` (Kotlin) keeps the sign-in and keys,
asks Google and decrypts; `src/state/drive.ts` is its JS side and `src/core/drive-files.ts` lays Drive's files over the
library. It needs Android 8. Save to phone and Share work from there too, and favorites
changed meanwhile are sent to the PC when it answers. Delete needs the PC. Its tests run on the PC, in the folder the APK is
built in:

```powershell
Set-Location C:\gx\apps\mobile\android; .\gradlew.bat :grabberx-drive-viewer:testDebugUnitTest
```

## Share to grabberX

The app is in Android's share sheet for links: sharing a post or profile fills the Download form. This and Battery
Saver need the app's own native module `modules/system`.

## Limits

- Share sends one file at a time.
- Save to phone adds the original files to the gallery. On Android 10 and later this asks for no permission, and the app never reads the
  gallery.
