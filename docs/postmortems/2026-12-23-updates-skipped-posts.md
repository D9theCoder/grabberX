# Updates could skip posts for good

- **Releases:** all up to 1.2.15. Found by a model of the updates, not by a report: the history of the PC it was found on
  holds no account this happened to.
- **Effect:** posts between two points in time were never downloaded, and no later update looked for them. Nothing said so.

## Cause

A download saves the newest posts first, and an update stops at the newest post the archive holds. That is safe only when
nothing is missing under that post. A run that is cut off after its first files breaks it: the newest post is here, those under it are not.

The rule for this looked at the last run only. It asked whether that run had finished, and so it was fooled by whatever
came after the run that was cut off:

- The app or the PC was turned off during an update, so the run's record never said what it had saved.
- **Retry failed** or **Run again** repeated the run with the stop it had been given, or with one from newer files.
- A download from the form with **stop when caught up**, or one post from a link, ended well above the missing posts.
- The run that was cut off left the history: it was pruned, cleared, or deleted by hand.
- An account's folder was deleted, and the account was downloaded again with the old runs still on record.
- Two accounts of one site shared a folder, and one stood for both.

## Why nothing caught it

- Every case needs three or more events in a certain order. Each test had one or two.
- The last run of each case ends well, so the history looks healthy.

## Fix

- `stopPoint` (`apps/desktop/src/lib/stop-point.ts`) reads all of a folder's runs in order and keeps account of the **gap**: a run
  that saved posts and did not get to the end opens it, and only a run that reads down to the point below it closes it.
- What a run that leaves the history still says of a gap is kept in `gallery.json` (`HistoryGap`, `gapToKeep`), as its account is.
- **Run again** and **Retry failed** get their stop from the same rule (`runAgainSpec`). The phone's own downloads follow it.

## Prevention

- `update-model.property.test.ts` plays an account, a site and a history of any events, and asks one thing: after an update
  that ends well, is anything missing? It also tries **every** history of up to three events, or of five with `PROVE=5` (759,375
  for each of three sites). A new kind of run or a new button that starts one is a new event there.
- "It ended well" says what a run did, not what the account has. Ask `stopPoint`.
