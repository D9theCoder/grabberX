# An Instagram account turned into the X account of its name

- **Releases:** 0.1.0 to 1.2.11, by the history of the line at fault. Fixed in the release after 1.2.11. It needs an account that
  exists on both sites and a folder whose runs have left the history, so it came up only once libraries had grown.
- **Effect:** an update asked X for the account. X files of someone else went into the Instagram folder, the folder was
  shown as X from then on, and every later update kept asking X. When X had no such account, its updates could end up paused.
  The phone was told the same. It could not split such a folder, so only the PC could put it right.

## Cause

Whose account a folder is was read only from its runs. The history keeps the newest 200 by default, and a finished run of any account pushes
the oldest out, so an account updated rarely has none left. `buildUpdateSpec` then guessed: X, with the folder's name as the account. Its
comment says the site was assumed, but nobody is there to read that in a scheduled update. The guess was then saved as
the folder's newest run, and the newest run decided, so one guess became the truth.

The folder said otherwise all along: `archive.sqlite3` names the site of every file, and `gallery.json` had the site
recorded for reading file names. Updates asked neither.

## Why nothing caught it

- The test for a folder without runs expected the guess.
- The tests for folders of two sites covered naming a new download's folder, not updating one that is there.
- Nothing fails: the wrong account is a real one, and its files arrive.

## Fix

- `settleFolderSources` (`server/folder-site.ts`) answers whose account a folder is, for updates, checks, the schedule, the
  phone and every label. It goes by the runs, what is recorded, and the archive, and the folder's first site wins.
- The answer is written to `gallery.json` before a run is pruned, cleared or deleted (`rememberAccountsOf`).
- X is never guessed. An update takes the account from the folder's name only where the archive names the site; a folder nothing
  is known of asks for one download from the Download page.
- A run that looks like the old guess (it met no file the account had) no longer counts against the archive, so changed accounts go back by themselves. X files
  saved meanwhile stay until the folder is split, which the phone can now ask for too.

## Prevention

- The run history is a log that gets pruned. Anything still needed after a run is over is recorded elsewhere.
- Never enqueue a guess about whose account a folder is, and never let a run made from a guess
  become evidence for it. Pass `from` to `buildUpdateSpec`.
- `folder-site.test.ts` updates an Instagram folder after its runs are pruned, cleared and deleted, and one that had
  already changed. It fails on the old code.
