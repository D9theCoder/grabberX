# Post-mortems

Mistakes that reached a release, and what now stops them. Read the lessons before changing the same area. Add a file
named `YYYY-MM-DD-<slug>.md` for each new one (what happened, cause, why nothing caught it, fix, prevention), and a row
here.

| Date | What broke | Lesson |
| --- | --- | --- |
| [2026-12-21](2026-12-21-phone-pairing-https.md) | No phone could pair over HTTPS (1.2.0 to 1.2.8) | Code found by name needs an R8 keep rule and a line in `scripts/check-apk.mjs`. Test native changes in a release APK, not a debug or fast one. |
| [2026-12-21](2026-12-21-album-cover-ghost.md) | The album cover faded out instead of flying into its album | Never read `navigation.getState()` or `canGoBack()` while rendering: the stack can be one step behind. |
| [2026-12-22](2026-12-22-liquid-glass-frame-drops.md) | Liquid Glass dropped frames while a page scrolled (1.0.1 to 1.2.10) | Glass takes only the strip of page behind it, and animations move with transforms. Measure on a phone with `npm run frames -w apps/mobile`. |
