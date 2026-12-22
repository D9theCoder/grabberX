# The phone app was built without its page reader

- **Release:** 1.2.13, which stayed a pre-release. It has the Windows installer and no APK, and 1.2.12 stayed the latest
  release, so no phone got a broken app.
- **Effect:** both Android builds failed on GitHub, and with them the release of everything else in that push.

## Cause

The phone runs the PC's own page reader, `scripts/extractors/grabberx_page.py` (ADR-42), which lies outside the Android
project. `apps/mobile/scripts/build-apk.ps1` copied it in before it started Gradle. CI doesn't run that script: it calls
`expo prebuild` and Gradle itself, so there the file was never copied.

## Why nothing caught it before the push

- The release APK was built and checked on the PC, through the script that made the copy. That build could not fail.
- A new step was added to one of the two ways the APK is built, and the other way was not read.
- CI builds the APK only after a push to `main`, not on a branch or a pull request.

What did catch it is `scripts/check-apk.mjs`, which got a line for the file when the page reader was added. Without that
line the app would have been released, and page reading would have failed on every phone.

## Fix

- `apps/mobile/modules/phone-downloads/android/build.gradle` names `scripts/extractors` as a source folder, so Gradle takes
  the file from where it lives, whoever starts it.
- `build-apk.ps1` only mirrors that folder to its short build path, as it does with the other sources.

## Prevention

- `apps/mobile/phone-python.test.mjs` fails when a Python file that `check-apk.mjs` asks for is in no folder Gradle reads. It
  fails on the old `build.gradle`, and runs with `npm test`, before a push.
- What the APK needs is declared in Gradle or in the Expo config, never prepared by `build-apk.ps1` alone. After a change to
  that script, compare it with the `android` job in `.github/workflows/build.yml`.
- Anything new that is packed into the APK gets a line in `check-apk.mjs`.
