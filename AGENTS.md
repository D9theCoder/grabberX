# AGENTS.md

Media-scraping workspace that also holds **grabberX**: a small Next.js app for the PC (`apps/desktop`) and its
Android app (`apps/mobile`). Content is media downloaded from X/Twitter and other sites
(`packages/shared/src/lib/sites.ts`), per account, with `gallery-dl` (in a terminal or through grabberX). The repo
root is the media root of a run from source.
Git versions the code (`apps/`, `packages/`, `electron/`, `scripts/`, `build/`, `docs/`, `.github/`, the root config
files) and `AGENTS.md`. All media folders are git-ignored via `/*/` in `.gitignore` (the code folders are re-included
one by one), so never `git add -A` blindly and never assume account folders are tracked.

## Past mistakes

Read `docs/postmortems/README.md` before changing the phone's native code, its connection to the PC, or the release
build. When a mistake reaches a release, add a post-mortem there and a check that would have caught it.

- R8 removes code that is only found by name (reflection, a security provider, a call from Python or JNI) and says
  nothing. Such code needs a keep rule in its module's `consumer-rules.pro` and a line in `scripts/check-apk.mjs`. Debug and
  `apk:fast` builds skip R8: try such a change in a release APK (`npm run apk -w apps/mobile`).
- CI builds the APK without `apps/mobile/scripts/build-apk.ps1`. Declare what the APK needs in Gradle or the Expo config, never only
  in that script (`apps/mobile/phone-python.test.mjs`).
- Never read `navigation.getState()` or `canGoBack()` while rendering a screen: the stack may not hold the new screen yet.
  Read it in an effect or an event.
- Settings and what opens from it (`apps/mobile/src/app/(settings)`) lie over the tabs, never in one: leaving it must find every tab as it was
  (`way-back.property.test.mjs`). expo-router has no `beforeRemove`, and listening for it fails in silence. To leave Settings for a tab, use
  `router.dismissTo`: `navigate` would open a second set of tabs.
- Open a screen with `openScreen` (`apps/mobile/src/ui/go.ts`), never `router.push`: two quick taps opened it twice.
- Never draw the whole page into a piece of the phone's glass: Android walks every view of it again for each piece, in every
  frame. After a change to the glass, run `npm run frames -w apps/mobile` on a real phone, on a grid of the smallest tiles, and
  with `-- --open` while pages open.
- Android empties every `RenderNode` when the app leaves the screen. Ask `hasDisplayList()` before skipping a recording
  (`LensLayers.kt`), and after a change to the glass, go to the Home screen, come back and look.
- Whose account a folder is comes from `settleFolderSources` (`apps/desktop/src/server/folder-site.ts`), never from its runs alone:
  the history is pruned. Pass its answer as `from` to `buildUpdateSpec`.
- The phone draws nothing until its start is over (`booting` in `apps/mobile/src/state/library-context.tsx`). What the first
  screen can do without is waited for only through `within` (`core/start.ts`).
- Animate `transform` or `opacity` on the phone, not a size, a place or a `filter` (`apps/mobile/layout-motion.test.mjs`).
- A run that ended well doesn't mean nothing is missing under the newest post. Where a download may stop is decided only by `stopPoint`
  (`apps/desktop/src/lib/stop-point.ts`). A new kind of run goes into `update-model.property.test.ts` as an event.
- A half file that is continued later needs a name that says which file it is half of (`partOf` in `apps/mobile/src/core/keep-engine.ts`).
- Read and replace a state file only through `readText`, `statOf` and `replaceFile` (`apps/desktop/src/server/fs-retry.ts`): on a busy Windows a rename is
  refused for almost a second, and the file can look missing meanwhile.
- A run of one post (`isOnePostRun`) says nothing about its account: no update may take its settings.
- After an `await`, read again what was decided before it. A saved time later than it could be says that the clock was wrong.
- An update relies on the order of the list gallery-dl reads, and gallery-dl can change it (`listsPhotosFirst` in
  `packages/shared/src/lib/gallery-dl-version.ts`). Before pinning another build in `scripts/fetch-gallery-dl.mjs`, see `docs/PACKAGING.md` §5.
- gallery-dl ends with 0 although a post or a page of a list couldn't be read. TikTok's lists go through `scripts/extractors/grabberx_tiktok.py`, which
  fails or notes the post down in the archive (ADR-51). After a change there run `npm test -- tiktok-updates` with a gallery-dl and `scripts/proofs/tiktok.py`.
- Giving up a request doesn't close its connection. Everything on the phone that talks to the PC uses `PcConnections.kt`, or it stays detached
  after the PC slept.
- Whether an update or a check for updates runs on the phone is asked of `useUpdatesHere` (`apps/mobile/src/state/use-updates-here.ts`), never of whether the PC is away.
- The phone's own check (ADR-58) gets gallery-dl's arguments only through `checkArgv` (`AccountCheck.kt`): on the account's own archive it would mark files as downloaded that aren't here.
- Whatever is kept by an account's name goes into "all that is kept of an account follows its folder" (`state.property.test.ts`).
- When CI fails, first compare the time of each test with the last green run. A glass test must not need WebGL: CI has no graphics card. After changing words on
  the screen, search `apps/desktop/e2e` for the old ones.
- Never switch EGL surfaces inside Media3's GL thread, park Vulkan/SVPFlow handles across players, or use GLES 3.0 PBO readback on Android. Key `clip` in `apps/mobile/src/gallery/viewer.tsx` by `(id, smoothKey)`, and keep bounded burst waits on start/loop so smooth frames throttle ExoPlayer from frame 1 (`apps/mobile/viewer-and-gestures.test.mjs`).
- Never set `zIndex` on views inside a mobile `Portal` (keep `collapsable={false}` on `PortalHost` slots), and give every floating chrome bar over a full-bleed `GestureDetector` a faint `backgroundColor` (`catchTouch`) so Android RNGH never leaks taps through to the stage (`apps/mobile/viewer-and-gestures.test.mjs`).
- Mobile pinch gestures claim strictly `numberOfTouches === 2`, release on `> 2` and `onTouchesCancel`, and guard async `onShown` frame callbacks with `uncovering` so 3-finger screenshots never blank the grid (`apps/mobile/viewer-and-gestures.test.mjs`). Use `GrabberxSystemModule.kt` (`VibrationEffect`) for distinct Android haptic strengths, never `expo-haptics` alone.
- Floating tracks on `<Glass>` capsules (`lens-track.tsx`, floating `GlassSegmented`) use `overGlass` with a translucent pill that contrasts on both pure `#ffffff` and `#000000` in every glass type, and `LensLayers.kt` never chains a `RuntimeShader` before Gaussian blur (`apps/mobile/glass-render.test.mjs`).
- In-flight server cache coalescers (`store.ts`, `media.ts`, `media-index.ts`) must check that their job is still current before writing back into the cache after an `await` (`apps/desktop/src/server/cache-invalidation.property.test.ts`).
- ncnn without `RUNTIME_CPU` is compiled for the newest processor the compiler knows, and the first use of it ends the app on any other. Keep `ARM82` and `AVX` off (`scripts/neural/build.mjs`); `scripts/check-apk.mjs` looks for SVE.
- On the phone count smoothed frames only through `FrameClock.kt`: a number made at one rate means another moment at another, and the picture stands still.
- On the PC the glass pictures the page itself, and leaves out a box that lies outside it with all in it: a wrapper with no height round placed children (the
  grid's sections) is `contents`, or glass over them shows a blank page. Never draw a ground under a `[data-toolbar]` (`look.spec`).
- Marks on the phone's tiles and covers are placed only by `apps/mobile/src/core/badges.ts`, and their words drawn by `BadgeWord` (`ui/badge.tsx`).

## Look at what you changed

You can see the phone app without a phone, on a PC and in a cloud session alike. Read `docs/OFFSCREEN-SHADER-RENDERING.md` before you change
a phone screen or its Liquid Glass, then make the pictures and **open them** (Claude Code: Read the file):

- `npm run glass -w apps/mobile` draws the glass from the app's own shaders and Kotlin in a minute, with no emulator. Look at both types (`surface=liquid`).
- `npm run screens -w apps/mobile -- glass dark album` photographs the real screens on the emulator of this PC.
- `npm run snap -w apps/mobile -- glass album` photographs **every page on the user's own phone** in about two minutes a look, for when one is connected.
  Use it before `screens` then, and always for a comparison of looks or of before and after:
  1. Once, and after a change to native code: `$env:GRABBERX_VARIANT = "test"; npm run apk:debug -w apps/mobile`.
  2. `npm run phone -w apps/mobile` in the background, until it says `Ready:`. Leave it running: it is what takes the time, and it empties `.artifacts`.
  3. `npm run snap -w apps/mobile -- <looks> <parts> </address>`, as often as you like. Looks: `classic`, `glass`, `material`. Parts: `library`, `album`, `viewer`, `tabs`,
     `settings`, `inner`. None means all. Open the sheets, `apps/mobile/e2e/.artifacts/snap/<look>-<part>.jpg`.

  It asks the running app through Metro's debugger where things are and opens pages by their address (`e2e/lib/live.mjs`), so don't go back to `uiautomator`
  or a restart for each page, which took 13 s a picture. Add a new page to `PARTS` in `e2e/snap.mjs`. Don't edit `apps/mobile/src` meanwhile (Fast Refresh), and
  after stopping one halfway run `adb kill-server`, or the next `adb` hangs. It only ever drives grabberX Test: another app in front stops it, and it leaves
  the phone's own settings alone, so it shows light or dark as the phone is.
- `npm run screens:github -w apps/mobile -- glass dark album` does the same on GitHub, for a session without an emulator. It needs only git, never
  touches `main` and makes no release.

## Skills

Step-by-step guides for recurring jobs, for any AI agent, are in `.agents/skills/<name>/SKILL.md`. Read the one that fits
before you start such a job, even if your tool does not load skills by itself:

- `liquid-glass-update`: update the desktop's Liquid Glass kit and keep our changes to it.
- `mutation-hunt`: find hidden bugs with rules and mutation testing (Stryker), prove that a rule notices a bug, delete tests that say nothing new.

`.agents/skills` is the only real copy. A tool that wants its own folder gets a symlink to it, as Claude Code has in
`.claude/skills`; never copy a skill. Add a new skill to the list above. Git on Windows makes the symlink only with
`git config core.symlinks true` and Developer Mode on; without them `.claude/skills` is a small text file.

## The grabberX app

Local front end that builds the `gallery-dl` commands below from a form and runs them. Read
`docs/DESIGN.md` (screens, copy, states), `docs/ARCHITECTURE.md` (data model, ADRs) and
`docs/design-system/` (tokens and component specs) before changing it. Read `docs/DESIGN-RULES.md` before designing or
changing any screen or user-facing copy; where it disagrees with `docs/DESIGN.md`, `DESIGN-RULES.md` wins.

The code is **one npm workspace** (root `package.json`, one `package-lock.json`):

| Folder | What it is |
| --- | --- |
| `apps/desktop` (`@grabberx/desktop`) | The Next.js app: `src/`, the Playwright specs in `e2e/`, its Next, TypeScript, Vitest and Playwright configs |
| `apps/mobile` (`grabberx-mobile`) | The Android app (Expo) |
| `packages/shared` (`@grabberx/shared`) | The code both apps use |
| `electron/` | The Windows shell. **Not** in the workspace: it has its own `package.json` and lockfile |
| `scripts/`, `build/`, `docs/` | Build and packaging scripts, packaging assets and fetched binaries, documents |

Run these from the root:

```powershell
npm run dev        # next dev -H 127.0.0.1 -p 3210 apps/desktop
npm run build; npm start   # production, same host and port
npm test           # vitest: rules (*.property.test.ts) and examples, for apps/desktop, packages/shared and electron
npm run test:e2e   # playwright: builds the app, then real pages in Chromium
npm run lint       # eslint (flat config, eslint-config-next); names its folders, never the media root
npm run typecheck  # next typegen && tsc --noEmit, ignoring the vendored kit's own errors (scripts/typecheck.mjs)
```

- **Tests say rules, not examples** (`docs/INVARIANTS.md`: what always holds, how sure that is, and which rule guards each bug
  ever fixed). Write a fix's test as `holds(...)` from `@grabberx/shared/testing/property`, for every input, and add its line to the ledger
  there. Add an example only for what a rule can't say: a real file or line of another program, exact words, a clock change. Before adding
  a test, look for one that would fail already. `PROPERTY_RUNS=100 npm test -- <file>` searches deeper with new inputs, `PROVE=5` tries every
  short history of updates, and `scripts/proofs/*.py` prove the queue and the arithmetic and try the TikTok reader. No test may need the internet.
- `-w <folder>` (`npm run apk -w apps/mobile`, `npm ci -w apps/mobile`) works only from the repo root. Run from
  inside `apps/mobile` it fails with `npm error No workspaces found: --workspace=apps/mobile`. A shell often starts in
  `apps/mobile` (or stays there after a `cd`), so move to the repo root first (`Set-Location` to the folder with the
  root `package.json`, the one that has `workspaces`), or drop `-w` and run `npm run apk` inside `apps/mobile`.

- Packaging (Windows installer): `npm run dist` builds `release\grabberX-Setup-<version>.exe`; `npm run pack` makes the
  unpacked app. Read `docs/PACKAGING.md` first. The shell is in `electron/` (own `package.json`, `npm ci
  --prefix electron`), outside the workspace so that `app.asar` carries only the shell's own packages. In the packaged
  app every path comes from `GATHER_*` variables (`apps/desktop/src/server/env.ts`): a missing `GATHER_HOME`,
  `GATHER_MEDIA_ROOT` or `GATHER_GALLERY_DL` is an error, never a `process.cwd()` fallback.
- A run from source keeps its media, `.gather` and `build/` at the repo root, whether Next is started from the root or
  from `apps/desktop`: `devRoot()` (`apps/desktop/src/server/dev-root.ts`) walks up to the `package.json` that has
  `workspaces`. Use it, never `process.cwd()`, for a path under the repo. It throws in the packaged app.
- E2E tests live in `apps/desktop/e2e/` and drive the running app with Playwright (dev dependency). The config
  (`apps/desktop/playwright.config.ts`) builds the app (about 100 s) and starts it on `127.0.0.1:3290` with empty temporary `GATHER_*`
  folders. The build replaces `apps/desktop/.next`, so stop `npm start` first. `$env:E2E_DEV=1` uses a dev server instead, to work on one spec
  (stop `npm run dev` first: Next allows one per app folder); all specs at once fail there with timeouts. First run on a
  new machine needs `npx playwright install chromium` (browsers live outside the repo, in
  `%USERPROFILE%\AppData\Local\ms-playwright`). Traces and reports go to git-ignored folders.
- A flow runs whole in Classic only. In `OTHER_LOOKS` a spec opens the dialog and presses its main button, and whatever that look draws with a
  component of its own (the Undo bar, the bar of selected accounts). What a step does on the disk belongs in a Vitest rule. `pages.spec.ts` stays in
  every look.
- A spec makes every account and setting it needs (`withAccount`): the library starts empty, and CI runs the specs in another order. After
  adding, merging or deleting specs, run each spec file by itself.
- Playwright exists because a page can render correct HTML on the server and still crash in the
  browser: `apps/desktop/e2e/pages.spec.ts` asserts no `pageerror` and no Next `global-error` fallback ("This page
  couldn't load") on every page in every look. Add a page to `PAGES` there, and a case whenever a component starts
  or stops receiving a new prop shape, and use it to reproduce any report that `curl` cannot.

- Background that isn't needed to use a setting goes behind an ⓘ (`info` on `Group`, `Row`, `SwitchRow`; `InfoTip`), not in a strip
  under the group. `foot` is for what must be seen, such as a total with its button.
- The look is in `docs/DESIGN.md` §2-3 and the design system: grouped rows (`apps/desktop/src/components/ui/group.tsx`), Base UI for
  menus and dialogs, one accent. `:focus-visible` sits in `@layer base` so `outline-none` works on a field whose box
  draws the ring.
- The desktop also has a **Liquid Glass** look (`docs/DESIGN.md` §2.1, ADR-20). Its glass is the vendored kit in
  `apps/desktop/src/components/liquid-glass` (upstream's files, version 4.0.7, `https://liquidglass.onemorethink.dev/changelog.md`), used through `apps/desktop/src/components/ui/glass.tsx`.
  Update it only with the `liquid-glass-update` skill. Seven things in those files are ours, and the kit's own install command
  (`npx shadcn … add`) would overwrite them: the frame cap (`createFrameCap` from
  `apps/desktop/src/lib/frame-cap.ts`, in `engine.ts` and `controls/glass/runtime.ts`), `glass={false}` on `GlassButtonGroup`, `data-glass-src`, a small picture in place of a big
  one (`dom-snapshot.ts`, ADR-33), **Magnify** on Hybrid (one line of the shader in `engine.ts`), `compiled` in `engine.ts` (ask it through `isListGlassReady` before a list opens), and no shader program with every part (`LAST` in `engine.ts`:
  Direct3D takes over half a minute to compile it, and the next page waits). Without a graphics card the kit's plain CSS look is used
  (`onGraphicsCard` in `apps/desktop/src/lib/software-gl.ts`): the shader would freeze each page for up to 20 s. CI has none, so there only one test in
  `look.spec` draws real glass. A new change to those files also goes in `CUSTOM` in the skill's `scripts/kit.mjs`.
  The video player's buttons draw no glass on purpose; its sliders keep the glass thumb. Build a dialog on
  `PaneDialog` (`components/ui/glass.tsx`), the kit's pane on solid ground with a part inside that scrolls, never on `GlassDialogContent` itself.
- The desktop's third look is **shadcn** (`docs/DESIGN.md` §2.1, ADR-34): shadcn/ui's own components, unchanged in
  style, in `apps/desktop/src/components/shadcn`, used through `apps/desktop/src/components/ui/shadcn.tsx`. Its colours
  are in `apps/desktop/src/app/shadcn.css`. Use a component as it is: `className` is for layout only, colours come from
  its variants, and an icon in a button has `data-icon`. Icons come from `icons.tsx` in that folder, never `lucide-react`.
  To add one, take the Base UI version with the Nova style from shadcn's repository and put its class names in; the
  `components.json` here belongs to the Liquid Glass kit. `accent` is shadcn's name, so the app's blue is `link`.
- A change to a shared control has to work in all three looks. `InLook` and `useShadcn` (`look-provider.tsx`) choose.
- The phone has three looks: Classic, Liquid Glass and Material 3 Expressive (`docs/DESIGN.md` §8.2-8.3). A change to a shared
  phone control (`apps/mobile/src/ui`) has to work in all three, waiting is always `Loading` (`ui/loading.tsx`), and Material's own controls are in
  `apps/mobile/src/ui/material.tsx`. `npm run screens` shows all three.
- **Glass is only for what floats** (toolbars, tab bars, menus, selection bars) **and for controls over photos and video**, in both apps, in every type of glass. A control on a
  page or in a dialog or sheet is a painted capsule, a button without an edge and a field with a hairline: `PaintedButton` and `PaintedField` in `components/ui/glass.tsx`, `Select` (the default
  outside `GlassBar`), `useCapsuleFill` and `useFieldFill` on the phone. What opens or arrives over the page by itself is a `FloatingPanel`, and a bar of tabs lies on `BarGlass`. Switches, sliders and segmented controls are glass only while held. `look.spec` and `glass-place.test.mjs` check it.
  A painted control moves with the kit's motion in its own flat colour (`data-flat`, `flatten` in `glass-tuning.tsx`); it never changes between paint and glass, which shows on the last frame. What scales with words in it needs `will-change: transform`
  and an end on whole pixels.
- Every piece of glass must follow the user's **Settings → Glass** choices (transparency, blur, bending, tint, shine,
  shadow…). `GlassTuning` (`apps/desktop/src/components/glass-tuning.tsx`, `tuneGlass` in
  `packages/shared/src/lib/glass-settings.ts`) applies them to each piece on top of the values the piece starts from.
  The user picks the glass (`surface`, given to the kit by `GlassSurfaceProvider` in `look-provider.tsx`):
  - **Hybrid**, the default, and **Frosted**: the kit's own preset is the standard, so where glass belongs use a component as it comes, with no `tint`, `blur`, `optics` or painted
    ground (`useClearTint` gives none). Its tone, frost, bend and light are its `face`, which only `tuneFace` changes; a kit update that adds a
    field there needs a look at it. The tint goes over that tone, never through `--glass-tint`, which turns the glass dark under dark words.
  - **Liquid**: every piece starts from clear glass at `tint={CLEAR_TINT}` (`glass-tuning.tsx`) and `blur={0}`, even where the kit's own
    default is heavier (`GlassInput`), or the kit covers and blurs text behind it by itself.

  Don't hard-code a look the settings can't reach; any other `optics` override needs a comment saying why. Check a new piece in every type and against a
  non-standard Glass setting before finishing.
- **The phone draws the same glass with code of its own** (ADR-19): every type, from `glassMaterial` in `apps/mobile/src/core/glass-settings.ts`. A change to the PC's glass is
  finished when the phone has it too, compared piece by piece. The light that follows the phone's tilt is the only thing a sensor may move; `SHEEN` there says how much of
  it a kind of glass takes.
- Open desktop pages stay current through `AutoSync` and `/api/sync` (`apps/desktop/src/server/page-version.ts`). A page reloads only
  when its fingerprint changes, so add anything new a Library, account or History page shows to that fingerprint, and
  never something that changes while the user watches (resume points are left out). F5 and the sidebar button go
  through `requestRefresh` (`apps/desktop/src/lib/refresh.ts`).
- Nothing may move except as the direct result of an input (`docs/DESIGN.md` §4.2). Never swap a hint for "Saved"
  (pass `saved` to `Row`/`InputRow`/`Switch`), wrap a changing button label in `SwapLabel`, and give anything that
  arrives late its place first. `html` keeps `scrollbar-gutter: stable`; a full-screen layer locks scrolling with
  `lockPageScroll`, a dimming backdrop carries `data-scrim`. Headless Chromium hides scrollbars, so a check for
  sideways movement needs `ignoreDefaultArgs: ["--hide-scrollbars"]`, which `apps/desktop/playwright.config.ts` sets.
- It binds to `127.0.0.1:3210` only. `apps/desktop/src/proxy.ts` rejects any other `Host`. With a `src/` folder,
  Next ignores a `proxy.ts` at the app's root (`apps/desktop`), so keep it inside `src/`.
- An Update stops at the newest saved post (`cutoffSiteOf` in `packages/shared/src/lib/twitter-id.ts`): by post id from
  `archive.sqlite3` for X, Instagram, Fapello, Pixiv and TikTok, by the last full run's date for Bluesky and Reddit
  user pages. Add a site only if its listing runs newest first; likes, reposts, albums and feeds sorted any other way
  must stay out, or an update misses files. When a run was cut off above posts that aren't here, it stops below them instead
  (`stopPoint`). What a run that leaves the history still says of that is `HistoryGap` in `gallery.json` (`gapToKeep`).
- **Check for updates** (`apps/desktop/src/server/update-check.ts`) runs each account's update command with `--no-download`,
  which also records every new file in the archive. It must only ever see a throwaway copy of `archive.sqlite3`
  (`checkSteps`; its test guards this). `--simulate` cannot do the job: it marks new and held files the same.
- A push to `main` publishes a **pre-release**, which CI promotes once every build and check passes; `[beta]` in the pushed
  commit's message leaves it one, for grabberX Beta on the phone only (`docs/PACKAGING.md`, ADR-28). The two phone apps
  are one code base told apart by `GRABBERX_VARIANT` in `apps/mobile/app.config.js`. Never change either package id. CI also runs `scripts/smoke-packaged.mjs` against the packaged app.
- **A site gallery-dl doesn't know** has its page read (ADR-42): after "Unsupported URL" the same command runs again through
  `scripts/extractors/grabberx_page.py`, loaded into gallery-dl with `-X`. It has to work with the Python and yt-dlp inside gallery-dl.exe, so
  import nothing else there. Its file names and archive keys must not change. The phone runs the same file. `page-reader.test.ts` runs it in the real
  gallery-dl against a small site of its own.
- **A page that needs a browser** is read in a hidden window of the shell (`electron/browse.cjs`, ADR-43). Never solve or get around a site's check
  for the user: open it in their own browser (`server/own-browser.ts`), and only when they pressed Download on this PC, or show it with **Open the
  site** on the phone (`PageActivity.kt`). Both windows run `electron/page/page.js` in the page. Electron refuses to start with a web address on
  its command line.
- **Requests to a site are counted in one place** (`apps/desktop/src/server/request-budget.ts`, ADR-29): downloads,
  checks, the post count lookup and the X List. Anything new that asks a site must call `spend`, `limited` when the
  site says no, and `heldUntil` first unless the user is waiting for it.
- Who is asked first and how soon is decided in one place (`apps/desktop/src/lib/update-pace.ts`, ADR-32), for scheduled
  updates, **Check for updates** and opened accounts. What the last check found is kept in `update-checks.json` (`last`), so anything that
  changes an account's name or takes it away must go through `renamedResults` and `dropCheckResult`.
- **Account folders are read in one place** (`apps/desktop/src/server/media-tree.ts`, ADR-30). Don't walk an account
  with `readdir` elsewhere. An open account page gets changes from `/api/library/changes`, not a new render: what it
  shows besides its files goes in `AccountFacts` (`apps/desktop/src/lib/gallery-changes.ts`).
- Import boundaries are lint errors (`eslint.config.mjs`): `apps/desktop/src/lib` reaches no layer above it, `packages/shared` imports
  nothing from an app, components load no server code. CI caps lint warnings at 50.
- The packaged server is one archive, `resources\server.asar` (`scripts/after-pack.cjs` packs Next's standalone
  output), with only sharp's `.node` and DLLs beside it in `server.asar.unpacked`. Never ship it as loose files again:
  an update installs, copies and deletes every file of both versions, and the ~1,800 small files made it take a minute
  or two, while large files cost almost nothing. Whatever the server reads from its own folder must work from inside
  an asar (no `chdir`, no child process or `worker_threads` script there, no writes). It starts through `boot.cjs`
  (`scripts/server-boot.cjs`), which skips `server.js`'s `chdir` into the archive. Next mirrors the workspace in its
  standalone output, so `server.js` is in `apps/desktop/.next/standalone/apps/desktop/`, while `boot.cjs` and the
  hoisted `node_modules` are at the top of `standalone/`.
- **Workspace installs** run from the root: `npm ci` for everything, `npm ci -w apps/mobile` for the phone's packages
  only, as CI does. `overrides` work only in the root `package.json`. The PC app has React 19.3.1 and the phone 19.3.0,
  so both are installed (the phone's in `apps/mobile/node_modules`) and the phone's bundle must hold only its own
  (`experiments.autolinkingModuleResolution: true` in `apps/mobile/app.json`). `@babel/runtime` 7 must stay where the
  phone resolves it, although a PC package brings 8 (`apps/mobile/dependencies.test.mjs`). Never add the repo root to
  Metro's `watchFolders`: a media library of many gigabytes can sit there.
- `apps/desktop/AGENTS.md` holds only the upgrade reminder that `next dev` writes into the project it runs. It is
  committed, so a dev run leaves the tree clean. Instructions for this repository go in this file; `agentRules: false`
  in `apps/desktop/next.config.ts` stops Next from writing its other block there.
- **`packages/shared` (`@grabberx/shared`)** holds the code both apps use, imported as
  `@grabberx/shared/lib/<module>` and `@grabberx/shared/gallery/<module>`. It may use only `zod`: no DOM, React, Next
  or Node (its `tsconfig.json` and a lint rule reject them).
- `apps/desktop/src/lib/` is pure and the PC's own (`command.ts` in `packages/shared` builds argv and `parse-line.ts` there
  reads output). `apps/desktop/src/server/` is `server-only` (queue, runner, `.gather/` state). Run records live in
  `.gather/` (git-ignored). The app writes `archive.sqlite3` in only two places: `server/phone-sync.ts` (to add the
  entry of a file a phone sent) and `server/archive.ts` (`writeArchiveFile`, called by `server/account-split.ts` when
  splitting a mixed-site folder).
- Cache Components is off on purpose (ADR-8). Every page that reads live state exports
  `dynamic = "force-dynamic"`, otherwise Next prerenders it at build time.
- A promise passed from a Server Component to a Client Component arrives as a Flight thenable whose
  `then()` returns `undefined` and which has no `.catch()`. Read it with `use()` or wrap it in
  `Promise.resolve()` before chaining; chaining directly crashes the page on hydration.
- Relative timestamps must come from a `now` value the page passes down, not from `new Date()` inside
  a client component: server render and hydration land on different minutes and React reports a
  hydration mismatch. Library and History take `now={Date.now()}` and refresh it after mount.
- `buildCommand` output for the default settings must equal the commands under "Command shape", except that it
  adds `-d <media root>` and `--no-colors` and makes the archive path absolute (`packages/shared/src/lib/command.test.ts` checks
  this). Change one, change the other.
- Stop runs `taskkill /T /F` on the gallery-dl process tree, then deletes `*.part` files; do not
  replace it with `child.kill()` (the PyInstaller bootloader would survive).
- `apps/desktop/src/app/globals.css` limits Tailwind's class scan to `apps/desktop/src/` (`source("../")`). Without it
  the scan can reach the media folders, and the first page of `npm run dev` takes 30-40 s to compile. Classes used
  outside `apps/desktop/src/` are not generated.
- Account folders and code folders share the repo root. The reserved names (`RESERVED` in
  `apps/desktop/src/server/paths.ts`) are `apps`, `packages`, `electron`, `scripts`, `build`, `docs`, `node_modules`,
  `release`, `test-results`, `playwright-report`, every dot-folder, and `src`, `public`, `e2e` and `mobile`. Nothing
  tracked is in those last four any more, but a checkout from before `apps/` still holds ignored files in them.
- **Experimental Google Drive sync** (`apps/desktop/src/server/drive/`, `packages/shared/src/lib/drive.ts`, ADR-21): off
  by default (`drive.json`, `enabled: false`). When off, no Drive engine runs and no network calls happen. Credentials/tokens live in
  `GATHER_HOME/drive-auth.json` and leave the PC only as the next bullet but one says, remote catalog in `drive-index.json`, and LRU file/chunk/thumbnail cache in
  `drive-cache/`. Uploads are strictly additive media-only (`isDriveSyncableFile` hard-refuses `archive.sqlite3`,
  journals, `.part`, and dotfiles), never delete local files, and pause during active `gallery-dl` runs.
  A copy leaves Drive only through `server/drive/removals.ts`, to Drive's trash: deleted in grabberX, gone from the PC, and every paired phone that
  downloads said it has none (`drive.removals`). A file that is merely missing here is never a reason.
  Uploads run side by side (`uploadConcurrency`, at most two large files); anything new in `uploadAccount` must
  survive several files at once, and whatever ends a pass must go through its `uploads` controller.
  `paused` in the settings is the user's; the engine's state `paused` means a download holds the uploads. The words and figures of
  the sync status come from `driveSyncView`, for both apps.
  Tests override endpoints with `GATHER_DRIVE_API_BASE`, `GATHER_DRIVE_AUTH_BASE`, and `GATHER_DRIVE_TOKEN_URL`
  (fake server in `apps/desktop/src/test/fake-drive.ts`).
- **Drive encryption** (ADR-21, `apps/desktop/src/server/drive/{crypto,keys,sealed}.ts`): uploads are encrypted by default and wait
  until there is a key; never fall back to a plain copy. Keys live in `GATHER_HOME/drive-key.json`, are only ever
  added, and a damaged file is never rewritten. Only the route in the next bullet may carry one. The file format and the `appProperties`
  names are what existing copies on Drive are made of: change them only with a new format version that still reads the
  old one. Plain copies already on Drive must keep reading. Drive must learn no name or path of an encrypted file.
- **Drive on the phone without the PC** (ADR-37; read it before touching any of this). `POST /m/api/drive/access` is the only
  way the Google sign-in and the encryption keys leave the PC, only for a phone with `canUseDrive` (off by default), and
  only sealed to that phone's own pinned key (`server/drive/phone-access.ts`). Never send them, or part of them, any other way,
  put them in a log, or widen who gets them. `readDriveSignIn` and `exportDriveKeys` have that one caller. On the phone
  they stay in Kotlin (`apps/mobile/modules/drive-viewer`) and never reach JavaScript. Google has no read-only form of this sign-in,
  so `DriveApi.kt` must never send Drive anything but a `GET`. `fixtures/format-v1.json` there is read by the PC's and the phone's
  tests; a change that breaks it breaks files already on Drive. The Kotlin tests run in the folder the APK is built in:
  `gradlew :grabberx-drive-viewer:testDebugUnitTest`.

## Smooth motion (frame interpolation)

Read ADR-23 first. open-svpflow is built from a pinned commit; nothing of it is in git.

- `npm run build:svpflow` builds `build/svpflow/bin` (needs Rust and git); `node scripts/svpflow/build.mjs --android`
  builds the phone's libraries into `apps/mobile/modules/smooth-motion` (needs the NDK; `npm run apk -w apps/mobile`
  runs it). `npm run dist` and `pack` build the PC's and install it as `resources\smooth` (`GATHER_SMOOTH`).
- On the PC, `grabberx-smooth` runs both ffmpegs itself. Never pipe raw frames through Node: they are gigabytes a second.
- The library reads ahead of the frame asked for. A source that can't block until a frame exists (the phone's) must
  bound it with `set_end`, or wrong frames are drawn and cached.
- Settings are `packages/shared/src/lib/interpolation.ts`, shared by both apps: add an option to `OPTION_FIELDS` and both screens show
  it. `matchSpeed` (default on) scales open-svpflow's rate to `target / speed` (capped at 600 fps on PC, and on the
  phone at its `speedLimit` setting, 480 unless changed; `keepSpeeds` in
  `packages/shared/src/lib/smooth-cache.ts` defaults off). Both players have an algorithm / method picker
  (`motion-menu.tsx` on PC, **Method** in `apps/mobile/src/gallery/viewer.tsx`).
  `SMOOTH_FULL=1 npm test -- src/server/smooth` runs every option through the real library.
- The PC keeps them in `interpolation.json` in the state folder, the phone in its own `smooth.json`.
- `scripts/svpflow/smooth/src/android.rs` and `apps/mobile/modules/smooth-motion` share the JNI names; change both together.
- The phone's players and native module have no tests and no emulator runs them: check them on a device.
- A phone can hand the work to the PC (Settings → Motion → **Made on**, ADR-24 "For a phone"). The phone picks the
  algorithm, frame rate and speed matching (`packages/shared/src/lib/phone-smooth.ts`); everything else is the PC's settings. A copy is
  kept at 1× whatever the PC's own `keep` says, and never at another speed. `apps/mobile/src/core/pc-smooth.ts` decides
  what plays. `apps/desktop/src/server/mobile/hooks.smooth.test.ts` runs the PC's side through the real library.
- Saved copies are made on the PC (the phone lists, plays and deletes them). The first RIFE and EMA-VFI are gone (ADR-24): keep reading
  settings, phone requests and saved copies that name them, and never call today's RIFE `rife` in a setting or a request.
- Don't download with `fetch` in the server: Next's copy of it holds the whole response in memory.
- **LSFG** (ADR-25) runs the shaders in the user's own `Lossless.dll`. Never commit, package or log the DLL, its DXBC,
  the translated SPIR-V or anything taken from them. `npm run build:lsfg` builds the PC helper and the shader translator
  into `build/lsfg/bin` (needs Rust, git and Visual Studio's C++ tools; packaged as `resources\lsfg`, `GATHER_LSFG`);
  `node scripts/lsfg/build.mjs --android` builds the phone's library (`npm run apk -w apps/mobile` runs it). The pass graph of 3.1
  in `scripts/lsfg/src/plan.rs` follows lsfg-vk **1.0.0** (MIT); don't copy later lsfg-vk code, which has another licence.
  `scripts/lsfg/src/android.rs` and `LsfgNative.kt` share the JNI names (`INPUTS` is in `FrameMaker`, for RIFE too); change both together. A phone gets the shaders
  from `GET /m/api/smooth/lsfg` (session only) and deletes them on unpair, or makes them itself from a `Lossless.dll` the user picks (`LsfgImports.kt`, `import.rs`), which stay.
  Tests use made-up DLLs and shaders only. The phone's library needs `--features vulkan,translate`; `cargo test --features vulkan,translate` runs all of it that a PC can.
- **Smooth motion on the phone has no protection against heat or a slow phone**, by the user's wish (ADR-23): it runs at the settings chosen. Don't add anything that makes it lighter or stops it. A frame that isn't ready
  in time is left out, never waited for. LSFG and RIFE both run in `VulkanShaderProgram.kt`; what differs is behind `FrameMaker`.
- **RIFE** (ADR-57, `rife4`) is in `scripts/neural`, with its weights inside. `npm run build:rife` builds the PC helper into `build/neural/bin` (needs Rust, git, CMake and Visual Studio's C++ tools; packaged as `resources\rife`,
  `GATHER_RIFE`); `node scripts/neural/build.mjs --android` builds the phone's library (`npm run apk -w apps/mobile` runs it). `scripts/neural/src/android.rs` and `RifeNative.kt` share the JNI names; change both together. With the
  environment `node scripts/neural/build.mjs --prepare` prints, `cargo test --features ncnn` runs its tests, and `neural-bench` the phone's way of drawing on the PC's card. The phone's library has the network in fewer programs (`fold.mjs`, `core/gather.cpp`): after a change there, compare
  `neural-bench --save` with the network as it was and as the phone has it (`--prepare --phone-network`). Other weights need another `RIFE_MODEL` (`rife.ts`).
- **LSFG has two versions, 3.1 and 4** (ADR-50, `scripts/lsfg/src/plan4.rs`), both supported and chosen by the user (`lsfgVersion`, 3.1 unless set). Never run or name one as the
  other: without a version `/m/api/smooth/lsfg` is 3.1's, and between phone and PC 4 is the method `lsfg4`. 4 has no performance mode. Ask `lsfgQuality`, never the raw settings.
  The cache key of 3.1 must stay as it is (`request.property.test.ts`). `grabberx-lsfg --dll PATH --versions` says which versions a DLL has.
- Changing what shapes a smoothed picture means changing `baseOf` in `apps/desktop/src/server/smooth/request.ts`, or an old copy is
  served for the new settings.

## Library gallery

Read `docs/DESIGN.md` §6 and ADR-14 before changing the Library or where runs put files.

- An account is one flat stream of files, whatever folders hold them (dot folders and links skipped); there is no
  folder browsing. A file's account-relative path is its identity (`?file=`, selection, resume points); a favorite
  is a post key.
- Post keys and dates come from file names (`postInfoOf`, per site). Changing what it returns for a site changes
  stored favorite keys. `parseRelativePath` refuses names with `%`, so such a file is invisible in the gallery.
- `Settings.groupPosts` (on by default) stacks a post's files into one tile; `splitPosts` in `packages/shared/src/lib/gallery.ts`
  turns that off. The phone has its own switch.
- Favorites, seen marks, resume points and the user's own albums (`albums`, posts by account and post key) are in
  `gallery.json` in the state folder, written only by
  `apps/desktop/src/server/gallery-state.ts`. The desktop reaches it through Server Actions in
  `apps/desktop/src/app/library/`; a phone
  reaches it through the gateway (see Mobile gallery). Whatever is kept of an account by its name, there or in another
  file, is renamed in `moveAccountRecords` (`server/library.ts`), and forgotten with a file in `forgetFile`.
- A link that gave one file moves to the shared account `Singles` when its run ends (`server/singles.ts`, ADR-44; read it first). Which links may
  is decided only by `mayBeSingle`. It has no account, so it is never updated: ask `holdsNoAccount` (`apps/desktop/src/lib/update-spec.ts`), which also
  knows the user's own folders.
- **The user's own files** (`server/own-files.ts`, ADR-45; read it first) are never written to the archive, or an update could miss posts. A folder without an
  account is marked `own` in `gallery.json`; compare accounts only with `accountIdentity`. `/api/library/files` is not for phones, which have `POST /m/api/own/file` and the
  `own.*` actions behind "Can add folders and files"; both apps send with `packages/shared/src/lib/own-upload.ts`.
- The user does not choose a folder layout. A new run gets `resolveFolderLayout` (the latest real run's, else what
  is on disk, else by type) through `prepareNewRunSpec`, which overrides whatever the client sent; `Run again`
  keeps the recorded layout.
- **Captions** (ADR-53): `captionStep` is added in `run-queue.ts`, never in `buildCommand`. `told` in `captions.sqlite3` is the only copy, so never clear it, and take a run's
  notes in (`takeCaptionNotes`) before its files move.
- **More like this** (ADR-54, `server/similar/`): `npm run fetch:similar` gets the model and its runtime into `build/similar`. The worker is a plain file outside the asar, and its packages
  lie in `lib`, not `node_modules`. Close `similar.sqlite3` and `captions.sqlite3` (`closeLooks`, `closeCaptions`) before a test deletes their folder.
- What is new is decided only by `isNewPost` (`packages/shared/src/lib/gallery.ts`), from the marks in `gallery.json` (ADR-55).
- Press and hold to select is `apps/desktop/src/components/gallery/use-hold-select.ts` on the PC and
  `apps/mobile/src/gallery/use-select-gesture.ts` on the phone. Both take their numbers from
  `packages/shared/src/gallery/hold-select.ts`; the rules are in `docs/DESIGN.md` §6.5. No timer while select mode is on.
- The specs create accounts, delete files and save favorites. `apps/desktop/playwright.config.ts` gives them temporary folders;
  keep it that way, because the repo's `.gather` holds the real settings and library path.

## Mobile gallery (opt-in)

Settings → Phones shares the library with an Android phone on the same network (or Tailscale). Read
ADR-11, ADR-12, ADR-13 and ADR-15 in `docs/ARCHITECTURE.md` and `docs/DESIGN.md` §8.1 before changing it.

- The phone side is the native app in `apps/mobile/` (Expo, own `package.json`; read `apps/mobile/README.md` and
  ADR-18). The PC serves no web pages to phones any more, so parts of those ADRs and of `docs/DESIGN.md` about them are
  history. The app shares code with the PC only through `packages/shared`, so keep that free of DOM and Node APIs, and
  run `npm run typecheck` in `apps/mobile/` after changing it. It has local native modules, missing in Expo Go, among them
  `apps/mobile/modules/liquid-glass` (the glass) and `apps/mobile/modules/system` (Android's share sheet, Battery Saver, fast
  file names). A shared link is read by `packages/shared/src/lib/shared-link.ts`; a run of one post is never what Update repeats
  (`isPostLinkRun`). Offline saving pauses in Battery Saver unless the phone says otherwise. Installed phones talk to installed PCs: do not change a gateway
  route's shape without keeping the old one working.
- **USB hot reload, mirroring, and capture on a real phone:** Look at the app on the user's phone with `npm run phone -w apps/mobile` (grabberX Test, a made-up library,
  never their files), and photograph or film the screen only while that app is in front. Never use Expo Go (it lacks the 6 local native modules).
  Use a plain Debug APK (`assembleDebug` in `C:\gx\apps\mobile\android`, `-PreactNativeArchitectures=arm64-v8a`, matching
  root `package.json` `versionCode`/`versionName`; both debug and release sign with `debug.keystore`, so `adb install -r`
  swaps between debug and release while keeping pairing, Drive keys and offline cache). Point `$adb` at
  `%LOCALAPPDATA%\Android\Sdk\platform-tools\adb.exe`, forward Metro over USB with `& $adb reverse tcp:8081 tcp:8081`
  (works even with Wi-Fi / Mobile Data off for offline testing), and run `npx expo start --localhost --port 8081` inside
  `apps/mobile`. JS/TS edits Fast Refresh immediately; only Kotlin/native edits need an incremental `assembleDebug`
  reinstall. For live screen mirroring on the desktop, launch `scrcpy` with `$env:ADB = $adb` (`scrcpy --stay-awake`) so
  it shares the same `adb` daemon and never drops `adb reverse`. To inspect grabberX live while it is in the foreground,
  capture stills with `& $adb exec-out screencap -p > shot.png`, record transition/playback clips with
  `& $adb shell screenrecord --time-limit 10 /sdcard/grab.mp4` (then `adb pull` and delete `/sdcard/grab.mp4`), dump UI
  trees with `uiautomator dump`, and read errors from Metro stdout and `adb logcat`.
- **Safe edit order & state protection during Metro Fast Refresh:** While Metro is live against a real phone, always
  save new exports in callee/core modules (e.g. `core/library.ts`) **before** saving callers that import them (especially
  `state/storage.ts` and `state/library-context.tsx`), so Fast Refresh never reloads a caller with an `undefined` import.
  Never let a failed `loadPrefs()` silently fall back to `DEFAULT_PREFS` and overwrite an existing `prefs.json` on disk:
  keep the `prefsProtected` guard in `apps/mobile/src/state/storage.ts` and the `wantedReady` guard in
  `apps/mobile/src/core/keep-engine.ts` so neither a transient read error nor a startup race can wipe `prefs.json` or
  `files/kept/`.
- Every warning, alert, notice, snackbar or banner on either app must leave by itself after a set time or have a close
  button, and a closed one must not come straight back while nothing has changed. On the phone, a floating notice goes
  through `ProblemNotice` (`apps/mobile/src/ui/bars.tsx`), which gives every notice a close button and keeps a closed
  trouble closed until it clears; a passing result goes through `useMessage`, which times out; a note over the viewer
  gets its own close button. A state the person chose on purpose (a switch turned off, a pause) is not a fault:
  say it quietly where the setting is, never as a notice. An inline line that stands in place of missing content on a
  page (a list that couldn't load, with Try again) is part of the page, not a notice.
- The phone's saved thumbnails, its Google Drive cache, files kept on the phone and smooth-motion copies are separate, with
  separate settings and no shared on/off or pause. On the phone the PC's saved smooth copies are kept three
  ways inside `CopyStore` (`apps/mobile/modules/smooth-motion`): pieces under the smooth-motion limit, copies cached on
  purpose (`pin`), and copies kept because they were played (`markPlayed`, own limit and Clear). Pinning always wins: a
  played copy that is pinned stops being one, and nothing that trims or clears played copies touches a pinned one.
  Copies the phone makes of its own smoothing (`PhoneExports` in `SmoothExport.kt`, `apps/mobile/src/state/phone-copies.ts`)
  join the played ones through `CopyStore.adopt`, named `phone|account|path|version` (`phoneCopyId`), so they share that
  limit and Clear. "Which copy wins" is decided only in `apps/mobile/src/core/smooth-copies.ts` (`copyOfFile`,
  `stepsAside`, `phoneCopyWanted`, `pcKeepWanted`, `losersTo`): keep the viewer, `prepare` and both keepers on those.
- The smooth programs' `offline` mode (making a file) waits for every frame and fails rather than
  passing frames through; keep it that way. An export never runs beside a screen engine: it
  waits while a player for the screen is active (`ScreenGates`), holds or opens an engine (`ScreenEngines`, pooled
  players included) or smoothed a frame lately (`LiveSmoothing`), and a screen player that finds one running
  (`ExportGate`) lets go of its engine and asks it to stop before it smooths again.

- A gateway (`apps/desktop/src/server/mobile/gateway.ts`) is the only thing that listens on the network (`GATHER_MOBILE_PORT`,
  default 3211). The app itself listens only on `127.0.0.1:3210`. Do not add a route a phone should reach without adding
  it to the allowlist in `classifyRoute` and its test.
- The packaged server answers only requests with the shell's per-launch key (`GATHER_LOCAL_KEY`, header `x-gather-local`,
  `proxy.ts`). Anything new that calls it from outside its window must send it; `/api/health` is the one open route.
- Phones talk HTTPS and trust only the pinned root in `.gather/mobile-ca.json` (ADR-18). Never make a new root while the old
  one still works: every phone would have to pair again. A phone paired over HTTPS is never served over plain HTTP.
- Pairing is a single-use 5-minute token carried in the URL fragment, with the pin of the PC's root; each phone then holds a hashed, revocable
  session cookie (`.gather/devices.json`, hashes only). Sharing state is `.gather/mobile.json`, off by default.
  When a Tailscale address (`kind: "tailnet"`) exists, pairing prefers it by default so one address works at home
  and away.
- Gateway and pairing state live on `globalThis` (`Symbol.for("gather.mobile.*")`, plus `Symbol.for("gather.offline.*")`
  for offline index/thumbnail caches) because `instrumentation.ts` and Server Actions can load separate module copies.
- Phones are read-only by default: browse, sort and filter, multi-select, single-file download (`download=1`),
  zip download (`POST /api/media/zip`, same-origin + session cookie, 1 MB cap), and run status (`GET /m/api/downloads`).
- Favorites from a phone are opt-in per device (`canFavorite`, "Can change favorites"): `GET`/`POST
  /m/api/favorites` is the only way a phone changes favorites. Deleting files or renaming an account from a phone
  (`files.delete`, `account.rename` on `/m/api/act`) also updates gallery state. `files.restore` is Undo after a delete:
  it renames the `$R` file back from the Recycle Bin (`restoreFromRecycleBin`) and puts back the favorite and resume
  point the delete took. `account.delete` and `account.restore` do the same for a whole folder, and `files.delete` answers
  `folderRemoved` when the last file took its folder with it (**Remove empty accounts**). `GET /m/api/post?account=&path=` returns the post's caption, date and link from gallery-dl's
  `<file>.json` (`packages/shared/src/lib/post-metadata.ts`).
- History, one run, the settings and one account's pause state are read from `GET /m/api/history`,
  `/m/api/history/<id>`, `/m/api/settings` and `/m/api/account?account=` (session only, in `apps/desktop/src/server/mobile/hooks.ts`;
  without `account` it lists every account's state, for the phone's List view). The PC's processed videos come from
  `GET /m/api/smooth` (session only) and play from `/m/api/smooth/file`. Smoothing made for a phone is
  `GET /m/api/smooth/info` and `/m/api/smooth/stream`, and `POST /m/api/smooth/make` (only older phone apps ask it): session only,
  no switch, because they add copies to the PC's cache and change nothing in the library.
- `GET /m/api/new`, `/m/api/search?q=`, `/m/api/captions` and `/m/api/similar?account=&path=` (session only) are the phone's New, search by words, Get captions and More like this. The phone's
  `similar` screen lies over the tabs, as Settings does.
- **Storage** (ADR-39, `docs/DESIGN.md` §8.4) is the one home for sizes, limits and Clear on both apps; other tabs link to it.
  Anything new that is stored gets a row there with words from `packages/shared/src/lib/storage.ts`, and is cleared by the code
  that owns it. Never make the library, `archive.sqlite3`, Drive keys, run records or a phone's own downloads clearable there.
- What a phone holds of the library (ADR-40, read it first; it replaces ADR-13 and ADR-38's automatic copies). Nothing makes
  copies of the whole library any more, so don't bring back a plan or a lane that does:
  - PC: `CopyMaker` (`apps/desktop/src/server/offline/copy-maker.ts`) makes a smaller copy only when a phone asks for one
    with `GET /m/api/media/copy`. Copies live in `.gather/offline-files/` (`cache.ts`), under the limit in
    `.gather/offline.json` (`pcCacheMB`, Settings → **Storage**). `images.ts` makes AVIF with a block-SSIM guard;
    `videos.ts` passes, remuxes or encodes H.264 with ffmpeg. `retireAutomaticCopies` deletes the old automatic copies
    once, and only files with grabberX's own names.
  - `GET /m/api/offline/index` always lists the whole library (ETag, `?since=`), and `GET /m/api/offline/thumb` always
    serves thumbnails. Older phone apps still ask for `/m/api/offline/plan` and `/m/api/offline/file` and send
    `offline.save`: keep their answers in `mobile/hooks.ts` (an empty plan, `403`, refused).
  - Phone: `ThumbEngine` (`apps/mobile/src/core/thumb-engine.ts`) saves every thumbnail after **Save all thumbnails**, and
    keeps them up to date. It asks only the PC: never make it fetch thumbnails from Google Drive in bulk. A saved
    thumbnail is used first, with or without the PC; one that is not saved still comes from the PC or Drive when seen.
  - `state/saving.ts` holds the phone's one set of engines and says when they run: on the screen, behind it, or in a job with the
    app closed (ADR-41, read it first). Call `takeOver` before making others, never start an engine anywhere else, and wrap any
    other long save in `asWork` (`state/work.ts`) so it goes on in the background. A job must stay `onlyAdds` and never use
    mobile data. The task's name is in both `src/entry.ts` and `Saving.kt`.
  - How many files go at once is `packages/shared/src/lib/at-once.ts` for both apps, up to 128. The PC tells a phone its limits
    with `/m/api/access`; raise them there and in `gateway.ts` together.
  - The phone keeps files by itself (`core/keep.ts`, `core/keep-engine.ts`, `Paths.document/kept`), from the PC
    or, while away, Google Drive's provider. It must never be given an empty wanted list before the library is read. A
    smaller copy is not the file itself: use `isWholeHere`/`wholeSource` for Save and Share, never `keptCopyOf`.
- Every other phone write goes through `POST /m/api/act` (ADR-16): add an action to `phoneActionSchema` with its switch in
  `PHONE_ACTION_PERMISSION`, and a switch to `DEVICE_PERMISSIONS` plus Settings → Phones. Call the server functions
  (`apps/desktop/src/server/run-commands.ts`, `RunQueue`, `store`), never a Server Action. Phone
  deletes go to the Recycle Bin through `apps/desktop/src/server/recycle.ts`; set `GATHER_TEST_RECYCLE_DIR` when trying deletes so
  they land in a temp folder instead of the real bin. That folder mimics the real bin (`$R`/`$I` pairs), so Undo works there too.
- Remote downloads are opt-in per device (`canDownload` in `.gather/devices.json`, off by default, toggled via
  "Can start downloads" in Settings → Phones). Only when enabled for that session cookie may a phone call
  `POST /m/api/downloads` (the desktop Download form's full `JobSpec` for any site, a site account, a link, or a single X
  post) or `POST /m/api/downloads/stop` (stops phone-started runs only via `RunQueue.stop`). Every start goes through
  `prepareRunSpec` (`apps/desktop/src/server/run-request.ts`), the same check the desktop `startRun` action uses, so the phone can
  never queue what the desktop form would refuse. `GET /m/api/downloads/hint` (session only) serves the Download form's account
  hint. The only POSTs the gateway accepts are the ones in `classifyRoute`: pair, logout, download start and stop,
  favorites, `/m/api/act`, `/m/api/own/file`, the three under `/m/api/phone/`, `/m/api/drive/access`, `/m/api/smooth/make`, and the read-only zip. Desktop Server Actions and every other write stay blocked, and
  proxying strips cookies/origin.
- A phone that downloads by itself (ADR-36, read it first) uses `/m/api/phone/accounts`, `archive`, `lease`, `run` and `file`
  (`server/phone-sync.ts`, `server/phone-hold.ts`); the three writes need `canDownload`. Keep the order in `Sync.kt`: the run as
  `arriving`, its files, then the run with its real status. Marking it done sooner makes updates skip posts for good.
  How far its own downloads got, and so where the next one begins, is `phone-walk.ts` with `grabberx_walk.py` (ADR-52). After a change to either, or
  with another gallery-dl, run `phone-walk.test.mjs` with a gallery-dl in `build/phone-gallery-dl` (`docs/INVARIANTS.md`).
  Anything that changes file names, folders or archive keys must change on both sides: `phoneSteps` wraps `buildCommand`.
- The gateway sends `Referrer-Policy: same-origin`, not `no-referrer`: Chrome sends `Origin: null` on a same-origin
  form POST under `no-referrer`, which the Origin check rightly rejects.
- Try the gateway with `GATHER_HOME` and `GATHER_MEDIA_ROOT` in temp folders and spare ports, so nothing touches the
  real `.gather` or library.
- Windows Firewall may block the port; Settings shows the `netsh` command that opens it on private networks.

## Environment (verified)

- `gallery-dl` = standalone exe `C:\tools\gallery-dl.exe`, v1.32.19 (bundled Python 3.14). `pip`/`python`
  on PATH is a *different* interpreter (3.11) without gallery-dl installed — do not try to `pip install` it.
- `yt-dlp` is **not installed** and is not needed: gallery-dl downloads X MP4s natively.
- `ffmpeg` ships with the app (`build/ffmpeg/ffmpeg.exe`, fetched by `npm run fetch:ffmpeg`, gyan.dev 9.1 essentials, GPL,
  SHA-256 pinned; `resources\ffmpeg` when packaged, passed as `GATHER_FFMPEG`). Offline video copies need it. From source
  the order is `GATHER_FFMPEG`, `build/ffmpeg`, then PATH (the chocolatey 8.1.1 on this machine); the packaged app uses only
  `GATHER_FFMPEG`, never PATH. Thumbnail posters work without it.
- Auth is always `--cookies-from-browser firefox` (profile `a1b2c3d4.default-release-*`).
  Requires the user to be logged into x.com in Firefox; cookies are read fresh each run.
- Global config `%APPDATA%\gallery-dl\config.json` sets `base-directory: D:/Photos/p/scrapper/` and
  `extractor.twitter.directory: ["{user[name]}"]`. That default writes straight into `<name>/`, ignoring
  this repo's `Image`/`Video` convention — **always pass an explicit `-o directory=[...]`**.

## Layout convention

```
<account>/
  Image/            images (flat, or <YYYY>/ subfolders for a year-grouped account)
  Video/            videos (always flat)
  archive.sqlite3   gallery-dl download ledger, one per account
```

- A year-grouped account (e.g. `yearacct`) = `Image\{2024,2025,2026}\` + flat `Video\`.
- All other accounts = flat `Image\`, flat `Video\`.
- Filenames are `{tweet_id}_{n}.{ext}` — collision-free across any regrouping, so merging/renaming
  folders is safe and needs no de-duplication pass.

## Command shape

```powershell
# images
gallery-dl -o 'directory=["<acct>","Image"]' -o extractor.twitter.videos=true `
  --filter "extension in ('jpg','jpeg','png','webp','gif')" `
  --download-archive "<acct>/archive.sqlite3" --cookies-from-browser firefox "https://x.com/<acct>/media"

# videos
gallery-dl -o 'directory=["<acct>","Video"]' -o extractor.twitter.videos=true `
  --filter "extension in ('mp4','webm','mov','m4v')" `
  --download-archive "<acct>/archive.sqlite3" --cookies-from-browser firefox "https://x.com/<acct>/media"
```

grabberX runs both as **one pass** where it can (`inOnePass` in `command.ts`, ADR-29): the two filters joined, and
`-o 'directory={"locals().get(''extension'') in (''mp4'',''webm'',''mov'',''m4v'')":["<acct>","Video"],"":["<acct>","Image"]}' -P directory`.
Without `-P directory` gallery-dl picks the folder once per post, before it knows the files.

A site's options need the `extractor.` prefix. `-o twitter.retweets=true` is accepted and does nothing. Keep
`extractor.twitter.videos=true` for photos too: a file's number counts every file of its post, so turning videos off
renumbers photos and downloads them again.

PowerShell quoting: `-o` takes JSON, so use single quotes outside and **double** quotes inside
(`'directory=["a","b"]'`). Single quotes inside the list make gallery-dl fail with
`Single '{' encountered in format string`.

## Gotchas that cost time

- **Archive is path-independent** (verified: moved files still report `#` skipped). Keys are source URLs.
  Never delete `<acct>/archive.sqlite3` — it is the only thing preventing full re-downloads.
- **A whole account folder is only deleted through `apps/desktop/src/server/account-removal.ts`** (ADR-35), which moves it
  to the Recycle Bin or leaves it. Never add a path that deletes a folder for good, and never call `rm` on one. Don't
  ask Windows to recycle a file or a folder: it deletes for good, and reports success, when a path is over 260 characters or
  the bin has no room. `recycle.ts` renames it into the bin instead, with the record Windows keeps. `recycle.test.ts` tries it on the real Recycle Bin on Windows, with folders of its own.
- Images and videos share one archive per account; run two passes **sequentially**, never concurrently,
  to avoid SQLite lock contention. The exception is grabberX's **parallel downloads** (ADR-10): workers of
  one step share the archive safely (gallery-dl opens it with a 60 s lock timeout and commits one row per
  file; audited and stress-tested), because each takes a disjoint `--range i::N` slice and its own
  `downloader.part-directory`. Never run parallel workers with a date-based folder layout.
- `--sleep` paces *file downloads*; `--sleep-request` paces the *API pagination calls*. Only the latter
  throttles rate limits. The user prefers **no `--sleep`**. gallery-dl auto-retries `429` (`-R`, default 4).
- Cookies do **not** exempt from rate limits — same internal GraphQL endpoints as the web client, higher quota only.
- Execution order per account: images first, then videos (video posts are skipped by the image filter, so
  neither pass interferes).
- Killing a run mid-file leaves `*.part` files (renamed only on completion). After any kill:
  `Get-ChildItem -Recurse -Force -Filter *.part | Remove-Item` before restarting, otherwise stale `.part`
  files linger and unrelated downloads resume cleanly but the debris stays.
- `-o directory=[...]` changes where files land but does **not** move existing ones — restructure with
  `Move-Item`, then rely on the archive so nothing re-downloads.
- Media is bulky (one account hit 3.14 GB / 103 videos). Never open, read, or diff binary media; report
  counts, byte totals, and dimensions instead (`System.Drawing` for images; Windows Shell COM
  `GetDetailsOf($item, 330)` / `328` for video width/height; ffprobe is on PATH too, but the app never depends on it).

## Verification commands

```powershell
gallery-dl --config-status                      # which config files are active
gallery-dl --simulate --range 1-2 ...           # what would download (prints `#`, no writes)
gallery-dl --range 1-2 ...                      # 2-file smoke test incl. folder layout
gallery-dl -K "https://x.com/<acct>/media"      # available metadata keys for --filter
```

Resolution sanity check for images (proof of `name=orig`, X caps at 4096 px):

```powershell
Add-Type -AssemblyName System.Drawing
Get-ChildItem "<acct>\Image" -File | ForEach-Object { $i=[System.Drawing.Image]::FromFile($_.FullName); "{0} {1}x{2}" -f $_.Name,$i.Width,$i.Height; $i.Dispose() }
```

## This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read
the relevant guide in `node_modules/next/dist/docs/` (at the repo root, where the workspace installs `next`) before
writing any code. Heed deprecation notices.

## Next.js upgrade reminders

Upgrade reminders emitted by this project's installed Next.js CLI during `next dev` or `next build` are part of the
`experimental.agentUpgrade` workflow. Follow these reminders' instructions while respecting user instructions declining
upgrades.
