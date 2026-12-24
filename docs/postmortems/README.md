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
| [2026-12-23](2026-12-23-updates-skipped-posts.md) | Updates could skip posts for good (all up to 1.2.15) | "It ended well" is about a run, not the account. Ask `stopPoint`, and add every new kind of run to `update-model.property.test.ts`. |
| [2026-12-23](2026-12-23-half-of-another-copy.md) | A file kept in a smaller quality could be joined from two copies (up to 1.2.15) | What goes on from a half must have a name that says what it is half of. A right size proves nothing. |
| [2026-12-23](2026-12-23-record-lost-while-replaced.md) | On a very busy PC a finished download stayed "running", and settings could read as the defaults for a moment (0.1.0 to 1.2.15) | Replacing a file is not one step on Windows. State files go through `replaceFile`, `readText` and `statOf`. A rule that fails now and then has found something. |
| [2026-12-23](2026-12-23-choices-lost.md) | One post downloaded on the phone changed what an account's updates take; a rename forgot Drive's choices (up to 1.2.15) | What is kept by an account's name goes into the rename rule of `state.property.test.ts`. A run of one post (`isOnePostRun`) says nothing about its account. |
| [2026-12-23](2026-12-23-queue-out-of-turn.md) | Downloads could run out of turn, or show "running" after a Stop (0.1.0 to 1.2.15) | After every `await` in the queue, read again what was decided before it. |
| [2026-12-23](2026-12-23-clock-once-ahead.md) | A clock that was ahead once held updates back (0.1.3 to 1.2.15) | A saved time that is too far off says the clock was wrong. Decide what happens then where it is read back. |
| [2026-12-23](2026-12-23-kept-files-bookkeeping.md) | The phone fetched files nobody wanted any more, and left halves behind (1.1.39 to 1.2.15) | What is wanted can change during a round: ask before each file. |
| [2026-12-23](2026-12-23-own-address-spelling.md) | Other spellings of the PC's own address passed for public ones (1.2.0 to 1.2.15) | Bring a value to its one normal form before comparing it for security. |
| [2026-12-23](2026-12-23-settings-way-back.md) | Leaving Settings on the phone always ended in the Library (1.2.16 to 1.2.18) | An event that doesn't exist is listened to in silence. Open a screen where leaving it can only lead back, and move the real screens in a test (`app-routes.mjs`). |
| [2026-12-23](2026-12-23-history-comes-back.md) | Clearing History left runs behind, or they came back (up to 1.2.18) | What two devices hold is removed on both. Ask the queue what is running, never a record. A delete that failed must be counted. |
| [2026-12-23](2026-12-23-first-folder-lost.md) | In an empty library the first folder of one's own could close and stop its copy (1.2.18) | Work under way belongs to a component that no change of the data can take away. A test that passes on its second try has found something. |
| [2026-12-23](2026-12-23-rare-inputs.md) | Six small faults with rare inputs (up to 1.2.15) | Try four rules on every small function: twice is once, an order holds for three, shown is accepted back, and an edge belongs to one side. |
| [2026-12-24](2026-12-24-album-named-after-its-site.md) | An album called `claude_instagram` updated an account of that name, which doesn't exist (up to 1.2.22) | A folder's name is no record of its account. A run that failed must not become evidence. |
| [2026-12-24](2026-12-24-post-link-took-the-account.md) | A link to one post downloaded the whole account on the PC (0.1.0 to 1.2.22) | What a link says besides the account must not be dropped. Look for a fault of one app in the other, and fix it in `packages/shared`. |
| [2026-12-24](2026-12-24-one-failed-that-worked.md) | Instagram stories always said "1 failed" though all were saved (up to 1.2.22) | An error line of another program is about one try. Count a file once its last try is over. |
