# Post-mortems

Mistakes that reached a release, and what now stops them. Read the lessons before changing the same area. Add a file
named `YYYY-MM-DD-<slug>.md` for each new one (what happened, cause, why nothing caught it, fix, prevention), and a row
here.

| Date | What broke | Lesson |
| --- | --- | --- |
| [2026-12-21](2026-12-21-phone-pairing-https.md) | No phone could pair over HTTPS (1.2.0 to 1.2.8) | Code found by name needs an R8 keep rule and a line in `scripts/check-apk.mjs`. Test native changes in a release APK, not a debug or fast one. |
| [2026-12-21](2026-12-21-album-cover-ghost.md) | The album cover faded out instead of flying into its album | Never read `navigation.getState()` or `canGoBack()` while rendering: the stack can be one step behind. |
| [2026-12-22](2026-12-22-liquid-glass-frame-drops.md) | Liquid Glass dropped frames while a page scrolled (1.0.1 to 1.2.10) | Glass takes only the strip of page behind it, and animations move with transforms. Measure on a phone with `npm run frames -w apps/mobile`. |
| [2026-12-22](2026-12-22-account-changed-site.md) | An Instagram account turned into the X account of its name (0.1.0 to 1.2.11) | The run history is pruned, so it can't be the only record of anything. A guess must not become its own evidence. |
| [2026-12-22](2026-12-22-detached-first-start.md) | Away from the PC the app opened empty or without Google Drive (1.1.36 to 1.2.11) | Nothing the first screen can do without may hold up the start. A list read with less access is no base for reading only what changed. |
| [2026-12-22](2026-12-22-apk-without-page-reader.md) | GitHub built the phone app without its page reader (1.2.13, never promoted) | CI doesn't run `build-apk.ps1`. What the APK needs is declared in Gradle, never prepared by that script alone. |
| [2026-12-22](2026-12-22-glass-gone-on-return.md) | Glass controls were gone after the app came back (1.0.5 to 1.2.14) | Android empties every `RenderNode` when the app leaves the screen. Ask `hasDisplayList()` before skipping a recording, and look at the glass after coming back. |
