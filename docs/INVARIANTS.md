# What always holds

The rules grabberX depends on, how sure each is, and which one guards each bug that was ever fixed. A rule here is run by a test
or a proof; read those for the exact words.

## How sure is a rule

| Word used here | What it means |
| --- | --- |
| **Proved** | Holds for every input. An SMT solver (z3) found no way out, or every state of the model was visited. |
| **Every short history** | Every order of events up to a length was tried. Nothing that short is left out. |
| **Tried** | Held for many made-up inputs: 100 or more in every test run, and thousands in a deeper search. Not a proof. |

A proof is about the formula or the model in it, not about the code. The numbers in `arithmetic.py` are read from the code, and
`queue.py` has a test beside it that holds the real queue to the same rules. Change such a pair together.

## Running them

```powershell
npm test                                                   # the PC, shared code and shell
npm test -w apps/mobile                                    # the phone
$env:PROPERTY_RUNS = 100; npm test -- run-queue.property   # 100 times as many inputs, new ones each time
$env:PROVE = 5; npm test -- update-model -t "every short"  # 759,375 histories for each of three sites, a few minutes
pip install z3-solver; python scripts/proofs/arithmetic.py # 21 proofs, 1 s
python scripts/proofs/queue.py                             # every state of the queue, a few seconds
python scripts/proofs/queue.py --without                   # and what each of its guards is for
pip install gallery-dl; python scripts/proofs/tiktok.py    # 150 histories of a TikTok account, about a minute
pip install --target build/phone-gallery-dl gallery-dl     # once; then the phone's tests run its downloader too (`phone-walk.test`)
```

Without `PROPERTY_RUNS` a rule gets the same inputs every time, so a build never fails by luck. A failure prints the smallest input it
could find and a seed; `PROPERTY_SEED` plays it again. Put such an input into the rule's `examples`, where it is always tried first.

## Writing one

`holds(rule, [inputs], check, { runs, examples })` in `packages/shared/testing/property.ts` declares the test. Ready-made inputs
(files, posts, settings, runs) are in `arbitraries.ts` beside it.

- Say what must be true of the result, never how it is worked out. A rule that repeats the code can't fail.
- For something that goes on for long, write a model: the events that can happen, and what must be true after each.
  `run-queue`, `update-model` and `keep-engine` are the examples to follow.
- Break the code on purpose once, and see the rule fail. The skill `.agents/skills/mutation-hunt` has the tools and the traps.

## The rules

### Downloads and updates

| Rule | How sure | Where |
| --- | --- | --- |
| Two downloads never work in one folder at once, no more run than the limit, a stopped one never starts, each folder keeps its order, and every one ends | Proved for up to 4 downloads, 3 folders and limits 1 to 3 (548,721 states); tried on the real queue | `queue.py`, `run-queue.property` |
| A Stop ends a download whose page is read another way, whatever it waits for, and nothing starts after it | Tried | `run-queue.property` |
| After an update that ends well nothing is missing, whatever stopped, failed or was forgotten before it | Every short history (3 events; 5 with `PROVE`); tried on longer ones | `update-model.property` |
| The same with a gallery-dl that lists an X account's photos before its videos, and what one passed over before grabberX knew comes with the next update | Tried | `update-model.property`, `gallery-dl-version.property` |
| After an update on the phone nothing is missing that isn't noted down, whatever failed, stopped it, closed the app, was removed from the site, was dated ahead, forgot its place or had the phone's clock wrong, with a PC beside it or not; and once files come again, updates get them | Tried on the model, and on random histories in the real gallery-dl for all six sites it can stop early on | `phone-model.property`, `phone-walk.test` (the phone) |
| A page that a site refuses, or leaves empty, never passes for the end of an account's list: the update fails, or the end is looked at twice more, a day apart | Tried, with every kind of answer on each site | `phone-walk.test` (the phone), `phone-model.property` |
| The phone's next update reads what is new and a page or two, however few videos there are and however the last one ended | Tried, as above | `phone-model.property`, `phone-walk.test` (the phone) |
| The PC's gallery-dl never gets older by itself, is at least as new as the app's after an update of grabberX, and one the user updated further stays | Tried | `seed-gallery-dl.property` |
| A TikTok post that isn't here after a download that ended well is noted down, and the updates get it once it can be had, whatever was cut off, refused, blocked, ended too soon or came out late | Tried on random histories in the real gallery-dl; one example of each case | `tiktok.py`, `tiktok-updates.test` |
| A TikTok update asks for no more pages of the list than the new posts fill, and one | Tried, as above | `tiktok.py`, `tiktok-updates.test` |
| TikTok downloads at once open each post once, and a post that couldn't be had is never taken for one that is here | Tried | `command.property`, `cutoff.property`, `tiktok-updates.test` |
| A post made after a run began is newer than the point that run leaves | Proved for the ids of X and Instagram; tried with a slow clock | `arithmetic.py`, `cutoff.property` |
| Parallel workers share the files out: none is missed, none is taken twice | Proved for 1 to 128 workers | `arithmetic.py`, `command.property` |
| A site that counts requests is never walked by two workers, also when its page is pasted | Tried | `command.property`, `links.property` |
| The command shown reads back in PowerShell as the same arguments; nothing but digits reaches gallery-dl's Python | Tried | `command.property`, `cutoff.property` |
| A check for updates downloads nothing and writes only to its copy of the archive | Tried | `command.property`, `update-check.property` |
| It says of every account what is true or that it could not tell, and leaves a site alone that asked for a rest | Tried | `update-check.property` |
| Its answer names no account that left the library, deleted in the app or in Explorer, and loses none while the library can't be read | Tried | `update-check.property` |
| The phone's own check brings no file and changes no archive, and says exactly how many files the next update brings, on every site it can update | Example, in the real gallery-dl | `phone-walk.test`, `CheckTest.kt` |
| It asks each account the phone knows once, never a paused one, and goes on where it was after the app was closed | Tried; example for the second | `phone-check.property`, `CheckTest.kt` |
| Of the PC's check and the phone's one is shown and never a mixture, and an account that was updated since isn't on it | Tried | `phone-check.property` |
| Every account a check couldn't look at is in exactly one group, with the reason it was given | Tried | `run.property` |
| What the last check found is still there after a restart, without the accounts that got a download since | Tried | `update-check.property` |
| The downloads a user started make one notice, after the last of them, and the taskbar's bar is gone then | Tried | `queue-notice.property` |
| A link anywhere in pasted text fills in its own account, and text without one does nothing | Tried | `account-input.property` |
| An open page reloads at most twice for one version, and a second time only when the first brought back another | Tried | `refresh.property` |
| A phone gives files the same names and folders as the PC | Tried | `command.property` |
| Stories change nothing about how the posts are downloaded, nothing stops their listing early, and none is ever the account's newest post | Tried | `command.property`, `archive.test` |
| Stories that can't be read never keep the posts from being downloaded, and never pass for read | One example of each case | `run-queue.test`, `update-check.test` |
| Whatever "Stories in updates" was for a while, As downloaded gives every account what was chosen for it | Tried | `stories.test` |
| What is chosen for an account's updates changes that and nothing else, a choice for this once leaves no trace, and a later download is the newer word, on the PC and the phone. A limit that is kept shapes every update until it is taken away | Tried | `update-take.property`; `hooks.test` (through the gateway) |
| An album with stories opens on its posts, and one of stories alone hides nothing | One example of each case | `stories.test` |
| A username that is someone else's by now gets nothing saved, and a renamed account is found by its number | One example of each site | `account-id.test`, `run-queue.test` |
| A link leads to the account or the one post behind it, and only the site it belongs to is asked | One example of each kind | `open-link.test`, `typed-link.test` |
| Every mix of posts, stories and highlights gets its turn in a scheduled pass | One example of each case | `scheduler.test`, `check-history.test` |
| Daily looks at stories stay within the requests planned for a day | Tried; one example of a pass | `lib.property`, `scheduler.test` |
| A TikTok account from when it was a pasted link goes on in the folder it has, on the PC and the phone, and a new one gets its plain username | Tried, and one example of each case | `tiktok.property`, `folder-site.test`, `phone-folder.test` |
| A phone app from before TikTok and stories is told nothing it can't read | One example of each case | `hooks.test` |
| A file a phone sends arrives whole or not at all, never over one that is here, and never back after it was deleted | Tried | `phone-sync.property` |
| Every line gallery-dl prints is read, an error stays an error, and bytes are counted once | Tried, and on captured output | `run.property`, `parse-line` |
| The request budget stays in its bounds, and no site is held for more than a day and a window, whatever the clock does | Proved | `arithmetic.py`, `lib.property` |
| Every account gets its turn | Tried | `lib.property` |
| Automatic updates always have a next time, never further off than their interval | Tried | `time.property` |
| Getting captions asks for every post, however little the last download took, and touches neither the archive nor the media | Tried; one example with the real gallery-dl | `captions.property` |

### Accounts and files

| Rule | How sure | Where |
| --- | --- | --- |
| No path leaves its account, on the disk too, and no folder of the app is an account | Tried | `safety.property` |
| A phone reaches only the listed routes, however a path is written; no address of the PC's own network is public in any spelling | Tried | `safety.property` |
| Every route of a phone needs its session, and each one that changes something its switch; the gateway and the route both ask | Tried on all routes | `routes.property` |
| A paired phone may what was switched on for it, over the connection it paired on, until it is signed out or unused for 90 days | Tried | `phones.property` |
| A pairing code works once, within five minutes, whatever others guess meanwhile, and guesses are few | Tried | `phones.property` |
| All that is kept of an account, also Drive's lists with Drive off and what a check found, goes along when its folder is renamed and comes back when a delete is undone | Tried | `state.property` |
| An added file arrives whole, once, under a name the gallery shows, with a date a camera could have saved, and changes no archive | Tried | `own-files.property` |
| Over a connection that comes and goes an added file arrives once and whole, and Stop, a refusal or a PC that stays away leaves no half of one | Tried | `own-files.property` (the PC, and the phone) |
| A phone takes back only an empty folder that it made itself | One example of each case | `hooks.test` |
| Away from the PC, with its switch off or with an older PC a phone adds nothing and says which it is | Tried | `own-files.property` (the phone) |
| A new folder never takes the name of anything in the library, in whatever case | Tried | `own-files.property` |
| An account is linked to one folder only, however it is written | Tried | `own-files.property` |
| A folder of the user's own is never updated, and a linked one reads its whole account first | Tried | `own-files.property` |
| An album holds each post once under a name of its own and keeps their order | Tried | `state.property` |
| What was saved last is what is read, however busy Windows is while a file is replaced | Tried | `replace.property` |
| The wait a site asked for ends within a day and a window, however often it is looked at, also after a restart | Tried | `state.property` |
| Whose account a folder is stays settled, whatever runs come later or leave the history | Tried | `state.property` |
| An album gets the account the user sets, reads it whole once when it is a new one, and nothing from before holds it back | Tried on every kind of album, and one example of each refusal | `set-account.property` |
| Two accounts never look the same in a list, and a name is only shortened when its account is on record | Tried | `album-name.property` |
| An album is found by its folder's name and by its account's, on the PC and the phone | Tried | `album-name.property`, `quick-jump.property`, `set-account.test` |
| Many changes at once lose none | Tried | `state.property` |
| Clearing History takes out every run but those the queue really has, and says how many it couldn't | Tried, on a disk that refuses | `history.property` |
| A phone's run that was cleared stays out until it is there in full | Tried | `history.property` |
| Runs another process works on stay in History as it saved them, and are read once | Tried | `history-lock.property` |
| A delete from a phone says of each file once whether it is gone, and Undo brings back exactly those | Tried | `files.property` |
| Clearing copies removes only what grabberX made | Tried | `files.property` |
| The library, its archives, the keys and the records can't be cleared in Storage | Tried | `look.property` |
| A post's files, key and date stay the same however the page is sorted, grouped or filtered | Tried | `grid.property` |
| Two pictures at most 4 bits apart are always found together | Proved | `arithmetic.py`, `look.property` |
| An album's cover is never a story while it has a post, on the PC and the phone | Tried | `stories.test`, `library.test` (the phone) |
| A word finds exactly the posts whose newest known caption has it, wherever it came from and wherever the files went | Tried | `captions.property` |
| Videos of one group are all as long as each other and look alike; one video in two encodings is found | Tried | `look.property` |
| Only half-written files of grabberX's own that nothing can still be writing are deleted | Tried | `stale-temps.property` |
| New shows exactly the posts with a file that came after they were seen, and Undo brings back exactly what was marked | Tried | `new-posts.property` (both) |
| Only opening, favoriting or marking a post makes it seen; scrolling and taking a favorite away never do | Example | `new.spec`, `new-screen.test` |
| The files most alike are the best of all, best first, and none was skipped | Tried | `similar.property` |
| A file a phone sends and the PC refuses leaves no account and no working folder behind | Tried | `phone-sync.property` |
| A word with `%` or `_` in it finds the captions that have that sign, and a search reads the index, not every caption | Tried, and the plan SQLite makes | `captions.property` |
| A Library page is read again when what it shows of seen posts or albums changed, and not otherwise | Tried | `page-version.property` |
| A request whose body is larger than allowed is answered, and takes no memory for what is over the limit | One example of each route | `files/route.test`, `zip/route.test`, `mobile/body.test` |
| The root the phones trust is never replaced while it or its copy can still be read | Tried | `tls.property` |

### Smooth motion

| Rule | How sure | Where |
| --- | --- | --- |
| A copy made with LSFG 3.1 before there was a choice is still found, and LSFG 4 never gets it | Tried | `request.property` |
| Settings from before LSFG 4 stay with 3.1 and lose nothing; 4 never runs in performance mode | Tried | `lsfg.property` |
| The shaders of LSFG 3.1 and 4 lie side by side, and a new file replaces only its own version's | Tried | `lsfg.property` |
| The phone never takes one version's shaders for the other's, whatever the PC's age, puts those it made itself first, and has none of the PC's after unpairing | Tried | `lsfg.property` (the phone) |
| A phone app and a PC of different ages never make one version under the other's name | Tried | `lsfg.property` (the phone) |
| A Lossless.dll without the version chosen is refused by name; a phone that names no version gets 3.1's shaders | One example of each version, with the real programs | `lsfg.test`, `hooks.smooth.test` |
| RIFE's copies are named after its network and the detail chosen, and nothing chosen for another engine makes a second one | Tried | `request.property` |
| The phone smooths with the engine chosen wherever it can run it, with open-svpflow everywhere else, and names a copy after the one that did | Tried | `smooth.property` (the phone) |
| RIFE asked of a PC from before it says that the PC needs an update | Tried | `lsfg.property` (the phone) |
| LSFG and RIFE run on the phone at the quality asked for and at nothing else | All versions, scales and details | `QualityTest.kt` (Gradle) |
| A block of RIFE folded for the phone gives what its four programs gave, and the folded graph reads each blob once and only after it is made | Tried with small made-up networks | `rife-network` (the phone) |
| The phone's viewer says why a method smooths nothing, and only of the method chosen | Tried | `smooth-trouble.property` (the phone) |
| A frame RIFE made and gave back unshown never comes out in place of another | One example of each order of events | `line.rs` (`cargo test`) |
| A shader of LSFG that leaves out its first sampler still has the places its plan says | Example | `gpu.rs` (`cargo test`) |
| No pass of LSFG binds one texture to two outputs or reads what it writes, and every shader is used | Tried on 10 sizes at 5 flow scales | `plan.rs` (`cargo test`) |
| Passes of LSFG that run at the same time never need each other, and each picture whose use changes gets a barrier | Tried on the plans' sizes and flow scales | `schedule.rs` (`cargo test`) |
| A change of tier on the phone never draws from a frame that tier hasn't seen, and never gives back a picture still being read | Tried | `frames.rs` (`cargo test`) |
| A damaged Lossless.dll, shader or file of shaders is refused, never read past its end; one wrong shader leaves out only its version; a failed import changes nothing | Tried with files made up for it | `pe.rs`, `spirv.rs`, `bundle.rs`, `import.rs` (`cargo test`) |
| The Lossless.dll chosen on the phone never stays there, whatever becomes of the import | Tried | `LsfgImportsTest.kt` (Gradle) |
| Every build of the PC app finds the releases, and a failed check says what to do | Both kinds of build, five kinds of failure | `app-updates.property` |
| On the phone smoothed frames keep coming whatever the measured frame rate does, and never go back | Tried | `FrameClockTest.kt` (Gradle) |
| A kept copy goes along with a renamed account, however often, and is still the one found for its video | Tried for which accounts have one, and one example renamed three times | `state.property`, `smooth/cache.test` |

### Google Drive

| Rule | How sure | Where |
| --- | --- | --- |
| An encrypted file comes back whole, and one changed in any way is never called whole | Tried | `crypto.property` |
| The bytes asked of Drive hold the bytes wanted, in whole blocks, and no more of them than needed | Proved | `arithmetic.py`, `crypto.property` |
| One wrong symbol in a recovery key is noticed | Tried | `crypto.property` |
| Only finished photos and videos go to Drive | Tried | `look.property` |
| Whatever stops uploads on the way, Drive ends with each photo and video of the chosen accounts once, whole, and with nothing else | Tried | `uploads.property` |
| No more files go up at once than was set, and at most two large ones; nothing goes while paused; uploading deletes nothing on Drive | Tried | `uploads.property` |
| A copy leaves Google Drive only when it was deleted in grabberX a while ago, is still gone from the PC, and every phone that downloads said it has none | Tried | `removals.property` (PC and phone) |
| The Google sign-in goes only to Google's own addresses, whatever address a thumbnail has | Tried | `thumbnail-host.property` |

### The phone

| Rule | How sure | Where |
| --- | --- | --- |
| A kept file is never lost, joined from two copies or fetched twice, and in the end the phone holds what was asked for | Tried on 400,000 histories | `keep-engine.property` |
| The list after the PC's changes is the PC's list; damage only makes it older | Tried | `phone.property` |
| Clearing History takes out every run of the phone's own that is over, and forgets none the PC hasn't got in full | Tried | `phone.property` |
| A favorite pressed away from the PC reaches it as it was pressed last | Tried | `phone.property` |
| A smoothed copy kept on purpose is never removed, and the choice between copies settles | Proved: all 54 states by 3 choices | `phone.property` |
| The list's distance and the grid's turn into each other, whatever the list guessed | Proved | `arithmetic.py`, `phone.property` |
| Singles has one section for each website, by name, the unknown ones last, and shows every file once in its own. With no website known it is as any other account | Tried | `grid.property`, `phone.property` |
| Leaving Settings, by any way back and from any depth, finds every tab and every screen in it as it was | Tried, in expo-router's own reducers | `way-back.property` |
| A tab pressed in the bar closes Settings, and finds every tab as it was | Tried, in expo-router's own reducers | `way-back.property` |
| Something shared to the app opens Download in the same tabs, also over Settings | Tried, in expo-router's own reducers | `way-back.property` |
| A dragged picture never leaves its finger inside the edges, resists past them, and a file pulled back up stays | Tried | `zoom.test` |
| A thrown picture sets off the way it was thrown, never without end | Tried | `flight-store.test` |
| A vibration is as strong as chosen, one that weighs more never weaker, and none comes while haptics are off | Tried | `haptics.test` |
| The app's start never waits longer than it said, and never fails | Tried | `phone.property` |
| A connection that died makes no PC look away while it answers, and a PC that is away is asked once | Tried | `reach-pc.property`, `PcConnectionsTest.kt` (Gradle) |
| Sharing with phones comes up by itself however often its port was taken, and stays off once turned off | Tried | `service.property` |
| An update started on the phone runs where Settings says, and on Automatic here only while the PC is away | Tried | `update-with.property` |
| After any sequence of touches, 3-finger screenshot cancels, and late animation frames, the gallery grid always returns visible (`listShown = 1`) | Tried | `viewer-and-gestures` |
| Portal layers never flatten across sibling portals, viewer overlays never use `zIndex`, and floating chrome over the full-bleed stage catches Android RNGH touches | Code checks | `viewer-and-gestures` |
| Concurrent settings saves or media cache invalidations never allow an in-flight read to repopulate the cache with stale data | Tried | `cache-invalidation.property` |
| Marks on a tile or a cover never touch or leave it, and a favorite always has its star. One in a round corner lies close to it, and a count on an icon is never cut short | Tried | `badges.property` |
| A post seen on the phone or the PC never comes back as new, and one nobody saw is never lost, whatever goes wrong between | Tried | `new-posts.property` (the phone) |
| A day, month or year finds exactly the posts made in it, without the PC | Tried | `post-search.property` |
| A grid that leaves the screen in the middle of a pinch gives up every frame and picture it waited for | Code check | `viewer-and-gestures` |

### The screen

| Rule | How sure | Where |
| --- | --- | --- |
| Every length and curve of motion in both apps comes from one table | Code check | `motion-table` |
| **Show new posts** counts only posts added after everything on the screen, each once | Tried | `new-posts.property` (the PC) |
| A day always has its year, and a moment has it when it is another one | Tried | `time.property` |
| Glass is drawn 58 to 116 times a second on any screen, or on each refresh of a slower one | Proved | `arithmetic.py`, `lib.property` |
| Glass never holds a page up where no graphics card draws it: the kit's plain look is used. With one, both types compile and are drawn | Examples of real drivers, and the real page | `software-gl.test`, `look.spec` |
| The glass over a photo or video on the phone can see it: the file is in the backdrop, and the glass is not | The code is read | `glass-place` |
| Only what floats, lies over photos and video or is held is glass. Controls on a page or in a dialog are painted, in Hybrid and in Liquid | Examples on the real pages; on the phone, the list of files that draw glass | `look.spec`, `glass-place` |
| A word in a toolbar's capsule of glass on the phone is no taller than the capsule, so it stands in its middle; a gallery's own tools are glass | The code is read | `glass-place` |
| Glass follows Windows' Transparency effects only when told to, and then is nearly solid while they are off. A saved "on" from before it started off counts as never chosen | Tried, and the real page | `look.property`, `look.spec` |
| No toolbar has a ground under it, and a page's top buttons are glass in every type | Examples on the real pages | `look.spec` |
| No box round a tile is without height, so the glass above the grid can picture it | Example on the real page | `look.spec` |
| What removes has its own piece of glass in the selection bar | Example on the real page | `look.spec` |
| The PC's viewer covers the whole window, sidebar too; its delete question is dark in a light app, and the glass is told so | Example on the real page, in every look | `look.spec` |
| A menu opened from a button has one of its sides in line with the button's, and Search (Ctrl+K) has no motion | Example on the real page, in every look | `look.spec` |
| A tile reached with the keys is never under what floats at the top | Example on the real page | `look.spec` |
| Material 3 Expressive: no corner is rounder than its control allows, what is chosen in a group has a shape of its own, and no colour's spring passes its end | Tried | `expressive.test` |
| Its loading shape never leaves its place, is never empty and never jumps to the next shape | Tried for 12 s of it | `ExpressiveShapesTest.kt` (Gradle) |
| Every screen waits with `Loading` and shows progress with `ProgressRail` | Code checks | `material-expressive` |
| Bars, and what opens or arrives over the page, are glass in every type | Examples on the real pages | `look.spec` |
| A list opens at once, painted, while the glass of the kit's own list is still being compiled | Examples on the real pages, with a program that never gets ready | `look.spec` |
| A list or a tip that opens in a dialog lies over it, in every look | Examples on the real page | `look.spec` |
| The chosen tab of a glass bar has a solid colour: the kit's moving lens takes it without its alpha | Examples on the real pages | `look.spec` |
| Every control of a glass toolbar takes the mouse, and so does every choice of a list or menu opened from it | Examples on the real pages | `look.spec` |
| On a dark page no Liquid button with a list in it is darker than the glass beside it | Tried | `look.property` |
| Every Glass setting reaches every piece, of Hybrid, Frosted and Liquid glass: solid at 0, clear at 100. The standard settings leave each as the kit made it, but for the shading of light Liquid glass | Tried | `look.property` |
| `npm run glass` draws the phone's glass with the app's own numbers: every value the shaders take is there and is a number, for any glass and setting | Tried | `glass-render` |
| Every setting of Hybrid glass reaches the phone's too, and those of Liquid alone don't. It is solid at 0 and clear at 100 | Tried | `glass-render` |
| A menu of Hybrid glass begins as the very glass of its button | Tried | `glass-render` |
| Light Liquid glass has none of the kit's grey shading at any setting, with the same numbers on both apps. Dark glass, the other types and what lies in a lens keep it | Tried | `look.property`, `glass-render` |
| A floating glass track's selected pill contrasts with both a pure white light page and a pure black dark page in every glass type, and `LensLayers.kt` never chains a pre-blur gamma shader | Tried | `glass-render` |
| A phone's menu begins hidden in its control, ends exactly in its place, and closes in the PC's time, slowing down as it comes home | Tried | `menu-motion.property` |
| While a menu swells, what is blurred behind it isn't painted again | Tried | `glass-render` |
| A glass button let go rests as under a pointer, swings past its rest and back, and is still before its last frame | Tried | `glass-render` |
| A phone held still draws the glass as if it had no tilt light. Leaned, the higher side is lit; a finger's light goes first; a field's face and the knob of a switch or slider never get any | Tried | `glass-render` |
| The viewer's controls always go once nobody is there, at once when the mouse leaves the window, and never while the mouse is on one | Tried, and the real page | `idle-chrome.property`, `viewer.spec` |
| Glass settings saved before the frame limit had its own name don't hold the glass back | Tried | `look.property` |
| A lens that lands is lit in its own middle, as brightly on every option of its track and as on the PC (it was lit from the middle of the track, twice as brightly) | Tried | `glass-render` |
| The phone's glass asks for every layer it is made of again when Android has emptied one | The Kotlin is read | `glass-layers` |
| Taking pictures of the phone app never runs for `main`, a tag or a pull request, and no release waits for it | The workflow files are read | `phone-screens` |
| Each full row of tiles fills the width, and the tile under a finger is the tile drawn there | Tried | `grid.property` |
| Every page draws without a crash and never scrolls sideways, in every look | In a real browser | `pages.spec` |
| Ctrl+K finds every name with what was typed in it and no other, and first those that begin with it | Tried | `lib.property` |
| New folder, and the copy it makes, stays while accounts come and go, the first and the last too | Tried | `page.property` |
| A page moves nothing unless the user moved it | In a real browser | `shift.spec`, `drive.spec`, `storage.spec` |

## What the rules found

Counterexamples from writing them, all fixed. None was reported by a user. All are in released versions up to 1.2.15. Each rule was seen to fail with
its bug put back (`sabotage.mjs` in `.agents/skills/mutation-hunt`).

| # | What could happen | Rule | Post-mortem |
| --- | --- | --- | --- |
| 1 | **Updates skipped posts for good** after certain orders of events | `update-model.property` | [updates-skipped-posts](postmortems/2026-12-23-updates-skipped-posts.md) |
| 2 | **A kept file joined from two copies** on the phone | `keep-engine.property` | [half-of-another-copy](postmortems/2026-12-23-half-of-another-copy.md) |
| 3 | A download could start in a folder while the one before it still closed. Moving a single file to Singles, not released yet, would have made it a fault that hurts | `run-queue.property`, `queue.py` | [queue-out-of-turn](postmortems/2026-12-23-queue-out-of-turn.md) |
| 4 | A waiting download could be passed by a later one for the same folder | `run-queue.property`, `queue.py` | [queue-out-of-turn](postmortems/2026-12-23-queue-out-of-turn.md) |
| 5 | A page's question to the user could bring a run back that was being stopped | `run-queue.property` | [queue-out-of-turn](postmortems/2026-12-23-queue-out-of-turn.md) |
| 6 | Scheduled updates stopped until a far date after the PC's clock had been ahead once; so did requests to a site | `time.property`, `state.property` | [clock-once-ahead](postmortems/2026-12-23-clock-once-ahead.md) |
| 7 | An account last checked "in the future", or with posts from it, was asked never or always | `lib.property` | [clock-once-ahead](postmortems/2026-12-23-clock-once-ahead.md) |
| 8 | Renaming a folder forgot that it is kept on this PC, and with Drive off also that it is synced | `state.property` | [choices-lost](postmortems/2026-12-23-choices-lost.md) |
| 9 | Two processed-video settings saved at once: one was lost | `state.property` | [choices-lost](postmortems/2026-12-23-choices-lost.md) |
| 10 | After an account was let go of, the phone still downloaded up to 512 of its files | `keep-engine.property` | [kept-files-bookkeeping](postmortems/2026-12-23-kept-files-bookkeeping.md) |
| 11 | A file that arrived after it left the list was cleared with the wrong kind | `keep-engine.property` | [kept-files-bookkeeping](postmortems/2026-12-23-kept-files-bookkeeping.md) |
| 12 | A kept file could lose its week of grace when the app closed just after it was back in the list | `keep-engine.property` | [kept-files-bookkeeping](postmortems/2026-12-23-kept-files-bookkeeping.md) |
| 13 | The half of a file that is here already stayed on the phone | `keep-engine.property` | [kept-files-bookkeeping](postmortems/2026-12-23-kept-files-bookkeeping.md) |
| 14 | A phone decoded a caption twice, so `&amp;lt;` became `<` | `look.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 15 | "Most viewed" could go in a circle: A before B, B before C, C before A | `time.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 16 | The command shown broke in PowerShell on curly quotes | `command.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 17 | A handle of dots only, or the name of one of the site's own pages, was taken for an account | `links.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 18 | The smallest size a limit shows was refused when it was typed | `look.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 19 | Other spellings of this PC's own address passed for public ones | `safety.property` | [own-address-spelling](postmortems/2026-12-23-own-address-spelling.md) |
| 20 | A minute after too many wrong pairing codes, a phone was told to wait 0 seconds and refused again | `phones.property` | [rare-inputs](postmortems/2026-12-23-rare-inputs.md) |
| 21 | On a very busy PC the last write of a download's record was given up, and a finished download stayed "running" | `replace.property` | [record-lost-while-replaced](postmortems/2026-12-23-record-lost-while-replaced.md) |
| 22 | While a state file was replaced it could look as if there was none: settings read as the defaults, a record as not found | `replace.property` | [record-lost-while-replaced](postmortems/2026-12-23-record-lost-while-replaced.md) |
| 23 | **One X post downloaded on the phone changed what the account's updates take**: photos only became everything, or the other way round | `update-model.property` | [choices-lost](postmortems/2026-12-23-choices-lost.md) |

## Known limits

True today, and accepted:

- Names that differ only in leading zeros (`a_1`, `a_01`) count as equal when sorted, so their order is the order they came in.
- A post whose file the phone was refused ten times, or that the site said on three days it doesn't have, is not asked for any more. A new download of the whole account asks for it once again.
- Rows are justified for windows of 200 px and more, and shapes from 1:5 to 5:1.
- A TikTok post that was refused ten times, over about six weeks, is asked for once a month from then on.
- Where TikTok ends a list too soon without an error on three different days, and never lets it get further down in between, that end is believed.
- Posts below an end that isn't believed yet come with the next look at it, up to 20 hours later, or at once with a new download without "stop when caught up".
- An account whose post to stop at was deleted, with all older ones, or that took everything down, has updates that fail for two days, until the new end of its list is believed.
- An account's folder deleted in Explorer and downloaded again halfway counts as whole, and so do two accounts in one folder whose history was cleared.
- When the history was cleared while Stories in updates was Always, the stories it saved count as the account's own choice.
- When the history was cleared, an update goes by the default settings from the newest saved post on. What an earlier download left out by choice (a size limit,
  photos only) stays out.
- Deleting an account while Drive is off leaves its copies in Drive's list.
- With the phone's clock set back, a kept file that left the list gets its week again from then on.
- After a restart, a kept file is known as "opened" only once the list says so. Clearing the other kept files before that takes it too.

## The ledger of fixed bugs

Every bug fixed in a `fix` commit or named as a fix in another one, and what would fail if it came back. **Rule** is a property; **example** a
test of one case; **browser** a Playwright spec. **None** says why nothing here can catch it.

### Downloads, updates and the queue

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| 51a350e2, cb24d399 | Stop slipped through between steps, or before the start | Rule: `run-queue.property`, `queue.py` |
| 51a350e2 | A run was registered before it was saved; History pruned active runs | Rule: `run-queue.property`, `state.property` (tidying keeps every run that isn't over) |
| 51a350e2 | History's order; the end of a long log | Rule: `lib.property` (one order), `files.property` (whole lines) |
| 65887d19 | An update trusted "stop when caught up" after a limited or unfinished run | Rule: `update-model.property` |
| 65887d19 | Run ids with Windows device names; the year 9999; a drive root lost its slash | Rule: `files.property`, `run.property`, `command.property` |
| ccd7ad2f | A site's page pasted as a link lost its request limit; a `--range` that can't be split; folders made by a preview | Rule: `command.property`, `links.property` |
| 41dc6d54, cc87308e, ed44613e | An Instagram account turned into the X account of its name | Rule: `state.property` (whose folder it is) |
| 55a96dcc | The cookie check asked another browser than the run | None: it depends on the browsers of a PC. `pages.spec` checks that it answers |
| 68cdac41 | A queued run's place never went down on screen | Browser: `download.spec` |
| 68cdac41, aa48dbdc | "1024 KB" instead of "1 MB" | Rule: `time.property` (a size never reads 1024) |
| 34f4402b | History showed 0 while a run was active | Browser: `download.spec` (live progress) |
| cb6fe9ac | A phone's request was never answered when its handler failed | Example: `gateway` |
| b07dc09 | An album called `claude_instagram` updated an account of that name | Example: `folder-site`; rule: `set-account.property` |
| 18aba0f | A post's link took the whole account on the PC | Example: `typed-link`; rule: `account-input.property`; browser: `shortcuts.spec` |
| 18aba0f | Instagram stories always said "1 failed" | Example: `parse-line` |
| after 1.2.34 | A TikTok post that couldn't be read, or came under a list that broke off, was never tried again | Proof: `tiktok.py`; examples: `tiktok-updates.test`, `missed-videos`, `phone-sync` |
| after 1.2.34 | Every TikTok update read the account's whole list | Proof: `tiktok.py`; example: `tiktok-updates.test` |
| after 1.2.26 | Updates on the PC left out an X account's new videos | Rule: `update-model.property`, `seed-gallery-dl.property`; example: `missed-videos` |
| after 1.2.34 | The phone's updates read whole accounts again: with few videos, after one that was cut off, and as long as one file failed | Rule: `phone-model.property`; examples: `phone-downloads.test`, `phone-walk.test` (the phone) |
| after 1.2.34 | On the phone, an account of photos that was to have videos too never got its older videos | Example: `phone-downloads.test` |
| after 1.2.34 | On the PC, files of a phone's download that went on late stood for posts nobody had | Rule: `phone-model.property`; examples: `update-spec.test`, `phone-sync.test` |
| after 1.4.2 | A TikTok post without a day made the noted end of an account's list 0 | Example: `tiktok-updates.test` |
| after 1.4.2 | The page reader could be sent to this PC or its network by an address written in another way | Example with the real gallery-dl: `page-reader.test` |
| after 1.4.2 | A closed page left its stream of a run's events open on the PC | Example: `events/route.test` |

### Library, files and state

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| 6c2f0121 | A file already gone counted as a failed delete | Rule: `files.property` (deleting from a phone) |
| 0d66f616 | A large selection couldn't be deleted | Rule: `run.property` (a full delete request fits), `phone.property` (split into requests) |
| ed7e7b15 | A copies folder chosen by the user lost their own files | Rule: `files.property` (only what grabberX made) |
| ed7e7b15, 9d792968 | A setting saved while another was written was lost, or turned Drive on again | Rule: `state.property` (settings) |
| 6354a93a, a5db9168 | One cache setting put another back | Rule: `look.property`; example: `smooth/cache` |
| ed44613e | A replaced file kept its old size for up to 10 minutes | Example: `media-tree` |
| after 1.2.18 | Clearing History left runs behind: records only the disk called active, busy ones, unreadable ones, and a phone's that kept arriving | Rule: `history.property` |
| e653c9d5 | Copies made by an older version stayed for good | Example: `offline/settings` |
| 36d872d3, 9d792968, 053fa544 | Full reviews: library, run and Drive data lost on failures | Rule: `state.property`, `files.property`, `phone.property`; examples beside the code |
| 20f7279a | Files left half written by an app that was closed stayed for good | Rule: `stale-temps.property` |
| dbfb6c66 | A caption was noted under a name whose extension gallery-dl then corrected (never released) | Example with the real gallery-dl: `captions.property` |
| after dbfb6c66 | More like this always said it was still looking (never released) | Example: `similar.test`; browser: `similar.spec` |
| after 1.4.2 | An account list or gallery state read before a change was kept after it | Rule: `cache-invalidation.property` |
| after 1.4.2 | A caption search read every caption, and took `%` and `_` for any text | Rule: `captions.property` |
| after 1.4.2 | More like this lost a renamed account's pictures, or was closed while it still read | Example: `similar/races.test` |
| after 1.4.2 | A zip or an added file could fill the memory before it was refused | Example: `zip/route.test`, `files/route.test` |
| after 1.4.2 | A file that came twice was added twice when another copy of the server's code answered | Example: `own-files.property` |
| after 1.4.2 | Smoothed copies were lost with a rename, and a copy that was gone still counted as the one watched last | Rule: `state.property`; example: `smooth/cache.test` |
| after 1.4.2 | An open Library didn't show a change of its albums or seen posts | Rule: `page-version.property` |

### Google Drive

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| e7b2ef25, bd0fe8da | Uploads started over, one bad file ended the pass, a full Drive had no name | Rule: `uploads.property`; example: `drive` |
| ed7e7b15 | The catalog was overwritten while it loaded; sign-out was undone by a late answer; a paused upload read the whole list again | Example: `drive`, `state-files` |
| cbebba98, 72e016f1 | Drive stayed empty on a phone after its first access | Example: `state/drive` |
| 4981dc03, c612ec4d, 025f8998 | The account picker flipped twice, scrolled sideways, squeezed its rows | Browser: `drive.spec` |
| after 1.4.2 | A thumbnail's address could take the Google sign-in to another host | Rule: `thumbnail-host.property` |

### The phone

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| 59e4ac1b | After a zoom a file opened from the wrong place | Rule: `phone.property` (the grid), `arithmetic.py` |
| 6b91c711 | Drag to select went past the end; a list already on its way undid a star | Rule: `phone.property` (dragging, favorites) |
| bc133777, e01ac747 | A video started over when its copy arrived | Rule: `phone.property` (changes its source only when it must) |
| e01ac747 | Clearing kept files deleted what was to stay, to fetch it again | Rule: `keep-engine.property` |
| 0fd689c8 | A favorite was kept a second time by hand | Rule: `phone.property` (kept anyway, never by hand on top) |
| ea80dd2d | A split album lost what was kept of it | Rule: `phone.property` (a split album takes along what is kept) |
| 9a3dad77 | The app waited for Drive or the keystore and opened empty | Rule: `phone.property` (the start of the app) |
| c4ea4e24 | Storage took seconds for each thousand favorites | Example: `storage` (favorites are read once at most) |
| 969579a4, b6e8b31f | Smaller copies of files that are kept whole | None: copies are no longer made by themselves (ADR-40) |
| 3374778b | A phone showed no picture for a video until the PC had opened it | Example: `mobile/hooks` (a thumbnail of any file a phone asks for) |
| 84c10aab | An album's cover faded instead of flying | Example: `use-album-flight` |
| 45540e62, 82453d03 | Settings half typed were lost; a notice couldn't be closed | None: screens. `AGENTS.md` has the rule |
| after 1.2.18 | The phone's own runs were back after History was cleared | Rule: `phone.property` (clearing History, the runs of the phone and the PC) |
| after 1.2.18 | Leaving Settings on the phone always ended in the Library, never where it was opened | Rule: `way-back.property` |
| f7821dec, a6b5cbec | The release build left code out | Build: `check-apk.mjs`, `phone-python.test.mjs`, `native-names.test.mjs` |
| e28511db, dcc70782, b07f7e6f, 3f9c3a49, 5e1ac64e, 80554889, a144903c | Seek bar, slider, lens, glass after coming back, pinch zoom, menus, titles | None: drawn by the phone. `glass-layers.test.mjs`, `layout-motion.test.mjs`, `npm run frames` and a look at a phone |
| after 1.2.25 | Smooth motion on the phone stopped after some seeks while its button stayed on | None needed: what stopped it is gone (ADR-23) |
| after 1.2.26 | The phone lost the PC until grabberX was opened again | Rule: `reach-pc.property`, `service.property`, `PcConnectionsTest.kt` (Gradle); example: `gateway` |
| after 1.2.25 | A processed video in Settings couldn't be zoomed | None: drawn by the phone. It uses the viewer's own gestures |
| f3aa77d8, a6885d74, ae7efb36, 597f97f0 | Crashes and starts of smooth motion | None: native code on a phone's graphics card |
| 13de1cb6, after 1.2.33 | On-phone smooth motion crashes (released `VideoPlayer`, PBO readback, cross-player handles) and 1-second start/loop burst lag | Code checks: `viewer-and-gestures`; Kotlin: `LiveCaptureAndCacheTest.kt` |
| 13de1cb6, after 1.2.33 | Viewer menus under video controls, filmstrip over Details, and Media Info closing itself ~250 ms after opening | Code checks: `viewer-and-gestures` |
| 13de1cb6 | 3-finger screenshot blanked the gallery; Android haptic strength levels felt identical | Rule: `viewer-and-gestures` (pinch lifecycle + native haptic check) |
| 13de1cb6 | Liquid mode selected tab and `[Grid \| List]` pill vanished on white pages; Hybrid Clear menus lost blur | Rule: `glass-render` (floating pill contrast + `overGlass` + no chained gamma shader) |
| 13de1cb6 | In-flight settings/media reads could re-populate caches after save/invalidation | Rule: `cache-invalidation.property` |
| 0243e9c3 | Smoothed video stood still while the sound went on, when the video's measured rate changed | Rule: `FrameClockTest.kt` |
| 1e1e8bd5 | Badges ran into each other, sat off centre and crossed rounded corners | Rule: `badges.property`; their look: none |
| after 1.2.41 | Away from the PC an account stayed busy with a run nobody could ask about, a run named a missing permission, and a shared link lost its form offline | Rule: `detached.property`; example: `connectivity` |
| after 1.2.41 | A change made away from the PC was not possible. Now none is lost, done twice, or done over a newer one of the PC's | Rule: `pc-queue.property`; example: `queued` |
| after 1.2.41 | A delete made away from the PC takes no file that came or changed on the PC since, and a rename brings no folder back under its old name | Example: `queued` |
| after 1.4.2 | A refused file left an empty account on the PC | Rule: `phone-sync.property` |
| after 1.4.2 | A damaged root file made a new root, and every phone had to pair again | Rule: `tls.property` |
| after 1.4.2 | A refused request cut its connection before the phone read the answer | Example: `mobile/body.test` |
| after 1.4.2 | Frames of a pinch went on after the grid was gone | Code check: `viewer-and-gestures` |
| after 1.4.2 | A failure in the phone's smooth motion libraries ended the app | None: native code on a phone |

### The desktop's screens

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| 79abe307 | The Library crashed in the browser and not on the server | Browser: `pages.spec` |
| e34d5f48, 17bf1abf, b8a7b32b | Pages scrolled sideways, segmented controls took two rows, Download didn't fit | Browser: `pages.spec` |
| after 1.2.17 | Drive's counts were written in the language of the PC, and could differ between the server and the page | Lint: `no-restricted-syntax` in `eslint.config.mjs` |
| after 1.2.17 | The account header was too wide in a narrow window in shadcn | Browser: `pages.spec` |
| e848580b, 9ea205a2 | Things moved by themselves | Browser: `shift.spec`, `drive.spec`, `storage.spec` |
| e28bb1b9, c60c3475 | A double click beside a video's middle lost the zoom | Rule: `grid.property` (a skip stays inside the video); browser: `player.spec` |
| 4d659d07, e7bc7efe, f449a4c8 | Fullscreen kept the header or had no way out; keys and focus of the viewer | Browser: `player.spec` |
| d09dbe95, c91fd892, 2d4b71dd | Menus over video or a busy page couldn't be read | Browser: `smooth.spec`, `look.spec` |
| b886728a | Uneven frames of glass on 75 to 165 Hz screens | Rule: `lib.property` (frame cap), `arithmetic.py` |
| after 1.2.29 | A picker on a page and a dialog jumped on the last frame of their motion; glass moved at half the rate of a 144 Hz screen | Browser: `look.spec` (whole pixels, no glass in a page's picker). The jump itself: seen in recordings only |
| after 1.2.29 | The viewer's controls stayed for good after an action, on a paused video or under a resting mouse | Rule: `idle-chrome.property`. Browser: `viewer.spec` |
| after 1.2.29 | A grey ring round light Liquid glass on a white page | Rule: `look.property`, `glass-render` |
| after 1.2.37 | Glass over the grid looked solid white: Windows' Transparency effects were followed unasked, and the glass never saw the tiles, in sections of no height | Rule: `look.property`; browser: `look.spec` |
| after 1.2.37 | A haze under the toolbars hid what their glass should show; top buttons of New, albums and other pages were flat | Browser: `look.spec` |
| after 1.2.37 | No choice in a list of a glass toolbar could be clicked: the list inherited `pointer-events: none` | Browser: `look.spec` |
| after 1.3.0 | The box round the account on the phone kept a second line that was almost always empty | Rule: `download-form.property` (an answer that comes late fits one line) |
| after 1.2.29 | On the phone a menu was thrown past its place out of a control that vanished, and a button came down in one hurried step | Rule: `menu-motion.property`, `glass-render`. Seen in `npm run glass -- menu`, not on a phone |
| 2bfe93bc | Storage's errors couldn't be closed | Browser: `storage.spec` |
| (after 1.2.15) | "Show in Library" was a Classic button in every look | The compiler: `buttonClass` can't be used outside `button.tsx`, and `LinkButton` has all three looks |
| after 1.2.18 | In an empty library New folder closed while its files were copied, as the page became another one | Rule: `page.property` |
| 2f06c3a6, d6fa0a5f | An emptied path was saved; the check's answer went away | None: small forms, not worth a browser test each |
| 0956d034, d92317bf, b0531c13, 9853cef8 | Colours, wrapping and sizes | None: looks |

### The shell, builds and helpers

| Fixed in | What was wrong | Guarded by |
| --- | --- | --- |
| ff1215fa, 5b774ce8 | The packaged server missed modules; types failed only in the build | Build: `smoke-packaged.mjs`, `npm run typecheck` |
| 6de775bd, ccd7ad2f, f8c97d71 | Updates of the app waited for a quit, or came during a download | None: needs an installer and Windows. `docs/PACKAGING.md` has the steps |
| 9aab574f | Saved choices were lost with a new port at each start | None: the shell's start |
| 0be0449c, cdc279c3, 16fae964 | The dev server reloaded in a loop; a closed stream was closed again; polls piled up | None: seen only over time |
| 9a533814 | Scene cuts in RIFE and EMA-VFI | None: both are gone (ADR-24) |
| d356e96f, 7ea7b995, e2cbc8c0 | Tests, and the guards of the change before | — |
| after 1.4.2 | Two pages of one site in the hidden browser took each other's listeners and cookies; a title was put into a window's page as it came | Example: `browse-window.test`, `browse-message.test` |
