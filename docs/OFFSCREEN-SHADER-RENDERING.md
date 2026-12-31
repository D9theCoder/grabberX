# Offscreen shader rendering, and seeing the phone app

How an AI agent (or a person) without a phone looks at grabberX for Android: its Liquid Glass drawn straight from the shader,
and its real screens on an emulator. Every way ends in pictures on disk. **Open them and look** (Claude Code: the Read tool
on the file's path). A command that ended well only says that a picture was made.

## Which way

| You changed | Use | Time | Works in |
| --- | --- | --- | --- |
| The glass shader, `GlassLens.kt`, or a glass setting | `npm run glass` | seconds | PC and cloud |
| Any screen, and you are on the PC | `npm run screens` | a build, then minutes | PC only: it needs an emulator |
| Any screen, and you are in the cloud, or the PC is busy | `npm run screens:github` | 7 minutes for a few screens, 5 more after a change to the app | PC and cloud: it needs only git |

Start with the glass command for glass: it is by far the quickest. Before you call a change to the glass finished, look at it once
on an emulator too, because only that is Android drawing the app. Name just the screens you need: all of them, in every look and theme, take
about half an hour.

What each one shows, and what it can't:

| | `glass` | Emulator, on the PC or GitHub |
| --- | --- | --- |
| Bend, tint, frost, rim, shadow, flash of a press, melting, droplet | Yes | Yes |
| Your screens, text, icons, layout, the real page behind the glass | No, a made-up page | Yes |
| Movement: springs, scrolling, frame drops | No, only moments of it | `motion` films it and lays the film out frame by frame; an emulator's speed says nothing about a phone |
| The light that follows a tilted phone | Yes, the scene `tilt` | `motion-tilt`, whose emulator is leaned to each side |
| Android 12 and older (blur without the bend) | No | No, it runs Android 15 |
| Smooth motion, LSFG, RIFE | No | No, their libraries are for real phones |
| Code that R8 takes out of a release | No | No on GitHub: it builds without R8 (`docs/postmortems/2026-12-21-phone-pairing-https.md`) |

Speed is measured on a real phone only: `npm run frames -w apps/mobile`.

Run every command from the repo root, after `npm ci`. They are the same in PowerShell and in bash.

## The glass: `npm run glass`

```shell
npm run glass -w apps/mobile                                  # every scene, light beside dark
npm run glass -w apps/mobile -- press dark                    # one scene, one theme
npm run glass -w apps/mobile -- rest surface=liquid           # the other glass type
npm run glass -w apps/mobile -- bends surface=liquid bendStyle=bezel transparency=90 tint=#ff375f
npm run glass -w apps/mobile -- rest behind=some-screenshot.png density=3
npm run glass -w apps/mobile -- help
```

The pictures are `apps/mobile/e2e/.artifacts/glass/<scene>.png`:

| Scene | Shows |
| --- | --- |
| `rest` | Every kind of glass, untouched: buttons, over photos, field, menu, segmented control, tab bar |
| `press` | A finger on a button, the tab bar's lens, a switch and a slider |
| `travel` | The lens of a tab bar and of a segmented control on its way to the next option |
| `page` | The toolbar, tab bar and a menu on a page of one colour, where only the glass's own shading is seen |
| `menu` | A menu swelling out of its button and letting go of it, a moment at a time |
| `melt` | Neighbours that run into each other, and the search field's droplet |
| `tilt` | The light of a phone that is leaned to each side |
| `bends` | Rim, bezel and radial. Only Liquid has them |
| `settings` | Each of Settings, Glass far from standard |
| `preview` | The preview in the app's own Settings, Glass, to lay beside an emulator's picture |

Name any setting of `packages/shared/src/lib/glass-settings.ts` as `name=value`. The glass is Hybrid unless you say `surface=liquid`: look at both after
a change. `behind=` puts your own picture behind the glass. Hybrid's shader does more, so all scenes of it take a minute or more, not seconds.

### How it works

Android draws with Skia. Its shaders are written in AGSL, which is nearly the same language as Skia's own SkSL, and
CanvasKit is Skia built for WebAssembly. So Node can compile the app's shader as it stands and draw with it.

| File | What it does |
| --- | --- |
| `modules/liquid-glass/android/…/HybridGlassShader.kt`, `DesktopGlassShader.kt` | The shaders of the two types (`SOURCE`) and which value goes to which uniform. Read, never copied |
| `modules/liquid-glass/android/…/GlassShapes.kt` | What both shaders share: the shapes, how they melt, the light of a tilted phone |
| `modules/liquid-glass/android/…/GlassLens.kt`, `GlassFace.kt`, `TiltLight.kt` | Work the values out from size, settings, touch and tilt. Run as they are, by `kotlin.mjs` |
| `scripts/glass/kotlin.mjs` | Runs the plain arithmetic of a Kotlin file in Node |
| `scripts/glass/app-glass.mjs` | One piece of glass, from settings to uniforms. Presses, neighbours and the droplet are written again here |
| `scripts/glass/paint.mjs` | The layers of `LensLayers.kt` (what is behind, frost at a quarter of the size, the shader) |
| `scripts/glass/scenes.mjs` | What is on each picture. Add a scene here when you need another one |

(All under `apps/mobile/`.) So a change to a shader or to those values shows at once. Two things can stop it, and both say so:

- **"doesn't know …, teach it to kotlin.mjs"**: `GlassLens.kt` uses Kotlin that the reader hasn't met. Add it there, with a line in
  `glass-render.test.mjs`. Don't copy the numbers out by hand.
- **"Changed in Kotlin since it was copied"**, also a failing test: `GlassSurfaceView`, `GlassPressView`, `GlassTrackView` or
  `LensLayers` changed where `app-glass.mjs` or `paint.mjs` says the same in JavaScript. Bring the JavaScript in line, then put the new fingerprint in
  `HAND_COPIED`.

A new uniform needs nothing here. If a shader and its Kotlin disagree about one, the command stops and names it.

## The screens: `npm run screens`

It starts a throwaway grabberX with a made-up library, pairs the app with it on an emulator, and photographs the screens. It never
touches your own library or an installed grabberX.

Say which pictures in words. Looks, themes and screens each narrow the choice, and leaving one out means all of it:

| Words | |
| --- | --- |
| Looks | `classic` `glass` `material`, and `liquid`: Liquid Glass of the Liquid type, which only comes when you name it |
| Themes | `light` `dark` |
| Screens | `library` `album` `photo` `video` `favorites` `download` `history` `search` `settings` `press` `tune` `motion` `away` `pair`, or one picture by its name, such as `library-menu` |
| An address in the app | `/storage-kept`, `/updates`, `/duplicates`, `/account/aurora`: any screen under `src/app`, opened directly |
| `test` | The tests of `npm run test:e2e` instead; `test sideways, glass` runs those with that in their name. On GitHub the two that depend on speed are left out, and the rest take 30 to 60 minutes |

`press` holds a finger on the glass, `tune` changes its settings and `motion` films it, so only Liquid Glass has them. `motion` comes only when you name it
(or one film, such as `motion-menu`), as its 18 films take about half an hour a theme. Each is one picture of the frames in order, with their times: look for a
jump, a flash, the wrong glass, or a piece that is gone for a moment. Without a graphics card few frames are drawn in a second, so gaps say nothing, and Liquid
Glass is photographed and filmed on a screen 720 px wide. Hybrid gets the fewest frames there: SwiftShader works out every branch of a shader for every pixel, a phone's GPU only those it
needs (five times the work of Liquid there, at most twice on a graphics card). `away` is without the PC. The list is in
`apps/mobile/e2e/lib/ask.mjs`, and the way to each screen in `lib/tour.mjs`: add new screens in both.

### On this PC

Needs the `gx` emulator and an APK for it (`apps/mobile/README.md`, "`npm run test:e2e`"). In PowerShell:

```powershell
$env:GRABBERX_APK_ABI = "x86_64"; npm run apk:fast -w apps/mobile; Remove-Item Env:GRABBERX_APK_ABI   # after each change to the app
npm run screens -w apps/mobile -- glass dark library album
```

Pictures: `apps/mobile/e2e/.artifacts/`. The files named `sheet-….jpg` show up to twelve at once with their names: open those first, then the
full-size picture you need.

A cloud session can't do this: it has no emulator, and its machine doesn't offer the virtualization (`/dev/kvm`) one needs. Use GitHub's.

### On GitHub

```shell
npm run screens:github -w apps/mobile -- glass dark library album
```

It pushes your code to the side branch `phone-screens` with the words in the commit's message, waits, and puts the pictures in
`apps/mobile/e2e/.artifacts/github/`, with a `README.md` that says what worked. Your own branch and files stay as they are.

- **It makes no release and never touches `main`.** The repository is public, though, and what you changed but didn't commit is pushed too,
  except new files that git doesn't know yet.
- **If your tool stops long commands**, run it in the background, or let it stop and wait again with `npm run screens:get -w apps/mobile`.
  The run on GitHub goes on by itself.
- **One at a time.** A newer ask replaces one that is still running.
- **If a session may only push to its own branch**, the command says so and asks there instead, with an empty commit.

Without the command, git alone does it, from any branch but `main`:

```shell
git commit --allow-empty -m "test: look at the phone app [screens: glass dark library]"
git push origin HEAD:my-branch
git fetch origin phone-pictures/my-branch        # once it is there; its commit names the one it is of
git show FETCH_HEAD:README.md
git archive --format=tar --output=pictures.tar FETCH_HEAD
```

How long it takes, as measured in December 2026:

| | |
| --- | --- |
| Building the app: nothing kept, with what the last build kept, app unchanged | 7 minutes, 5 minutes, 20 seconds |
| Starting an emulator and a PC, and pairing them | 4 to 5 minutes |
| Each picture | 5 to 15 seconds, in Liquid Glass 10 to 30 |
| Everything (`npm run screens:github -w apps/mobile`): about 200 pictures, 60 MB | 15 to 27 minutes after the build |

With the GitHub CLI: `gh workflow run phone-screens.yml -f screens="glass dark"`, whose pictures come on `phone-pictures/main`.

How it works (`.github/workflows/phone-screens.yml`): one job builds the app for the emulator's processor, or takes it from the cache when nothing in
the app changed. Then one machine for each look and theme starts Android 15 (Pixel 7, 1080 × 2400, 2.625 px in a dp) and takes the pictures. It has no
graphics card, so the emulator draws with `-gpu lavapipe`: with `swiftshader_indirect`, which most guides name, the emulator itself stops without a
word as soon as Liquid Glass opens a menu. The last job puts them, as JPEG, on `phone-pictures/<branch>`. That branch is a single commit, replaced
every time, and is deleted after two weeks, so pictures never pile up in the history. A screen or test that fails is tried once more, and so is an
emulator that stops, because both happen by chance now and then. The README there says what needed it: a screen that only works the second time has
something to tell.

When it fails, the README has the reason, and the logs lie beside it: `build-build.txt` (Gradle), and for each look and theme, such as `glass-dark`,
`…-run.txt` (what it did), `…-logcat.txt` (Android), `…-emulator.txt` and `…-pc-server.txt`.

The first run after a change to the app's packages compiles everything and takes longest. What a build can reuse is kept for each branch apart, which
is why the command always uses the same one.

## Compare before and after

1. Take the pictures before your change, and copy them somewhere outside `.artifacts`, which the next run clears.
2. Change, and run the same words again.
3. Open both. For the glass, look at the rim, the bend at the short ends, the frost's edges, and light and dark.

For the glass itself, the `preview` scene and the emulator's `glass-light-settings-look` show the same thing: seven stripes, the word grabberX and
two pieces of glass. Drawn with `density=2.625`, they were the same to the eye in light and dark on 24 December 2026: the only differences were the
icons, which the scene leaves out, and less than a pixel along the edges. Do this again after a change to how either one draws:

```shell
npm run glass -w apps/mobile -- preview density=2.625
npm run screens:github -w apps/mobile -- glass settings-look
```

## Read more

- Our glass: `docs/DESIGN.md` §8.2, and the post-mortems on [frame drops](postmortems/2026-12-22-liquid-glass-frame-drops.md) and
  [glass that was gone](postmortems/2026-12-22-glass-gone-on-return.md)
- [AGSL](https://developer.android.com/develop/ui/views/graphics/agsl), Android's shader language, and
  [how it differs from GLSL](https://developer.android.com/develop/ui/views/graphics/agsl/agsl-vs-glsl)
- [SkSL and runtime effects](https://skia.org/docs/user/sksl/), the same in Skia
- [CanvasKit](https://docs.skia.org/docs/user/modules/canvaskit/), Skia for Node and the browser
- [Screenshot testing on Android](https://developer.android.com/training/testing/ui-tests/screenshot): what to do if these pictures should one day
  fail a build by themselves. Here nothing compares them; whoever asked looks at them
